/**
 * backend/src/services/mappingService.js
 * 
 * DỊCH VỤ QUẢN LÝ QUÉT BẢN ĐỒ VÀ TIẾN TRÌNH FINISH/SAVE (M8 / F8.3).
 */
import { randomUUID } from 'node:crypto';
import {
    StartMappingResponseSchema,
    StopMappingResponseSchema,
    FinishMappingResponseSchema,
    MappingSessionSchema,
} from '@robot-hmi/contracts/mapping';
import { reserveBusinessOperation } from '../db/businessLedger.js';
import { withTransaction } from '../db/transaction.js';

const FIXTURE_YAML = `image: grid.json\nresolution: 0.05\norigin: [0.0, 0.0, 0.0]\nnegate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n`;

export function createMappingService({
    pool,
    mapPersistence,
    adapter,
    motionGate,
    mappingDriveGate,
    assertMappingFinishSafe,
    sharedRobotState,
    jobService,
    slamCommand,
    requestControlStop = null,
    allowMappingRestartAfterStop = null,
    getStartObservation = null,
    lifecycle,
}) {
    if (!mappingDriveGate || typeof assertMappingFinishSafe !== 'function' ||
        typeof slamCommand?.isReady !== 'function' ||
        typeof slamCommand?.publishStart !== 'function' ||
        typeof slamCommand?.stop !== 'function') {
        throw new Error('MAPPING_DRIVE_DEPENDENCIES_REQUIRED');
    }
    let startEvidence = null;

    function readStartEvidence(sessionId) {
        if (typeof getStartObservation !== 'function') return undefined;
        if (startEvidence?.sessionId !== sessionId) {
            return { status: 'unknown', odomSeen: false, mapSeen: false,
                mapRevision: null };
        }
        const current = getStartObservation();
        const baseline = startEvidence.baseline;
        const interrupted = startEvidence.interrupted ||
            !current.connected || current.connectionEpoch !== baseline.connectionEpoch;
        const odomSeen = current.odomSequence > baseline.odomSequence;
        const mapSeen = current.mapSequence > baseline.mapSequence &&
            current.mapRevision !== null && current.mapRevision !== baseline.mapRevision;
        const status = interrupted ? 'interrupted' : odomSeen && mapSeen ? 'observed' :
            Date.now() - startEvidence.sentAt >= 30_000 ? 'unconfirmed' : 'pending';
        return { status, odomSeen, mapSeen,
            mapRevision: mapSeen ? current.mapRevision : null };
    }

    async function getActiveMappingSession() {
        const res = await pool.query(
            "SELECT id, name, status, started_at FROM mapping_sessions WHERE robot_id = 'robot-01' AND active = true"
        );
        if (!res.rowCount) {
            return { session: null, ...(getStartObservation && { startEvidence: null }) };
        }
        const row = res.rows[0];
        const session = MappingSessionSchema.parse({
            mappingSessionId: row.id,
            name: row.name,
            status: row.status,
            startedAt: new Date(row.started_at).toISOString(),
        });
        const evidence = readStartEvidence(session.mappingSessionId);
        return { session, ...(evidence && { startEvidence: evidence }) };
    }

    async function startMapping(dto, principal, assertCurrent) {
        assertCurrent?.();
        let ticket;
        let reservedId = null;
        let accepted = null;
        let adapterAttempted = false;
        let commandAttempted = false;
        const conflict = code => Object.assign(new Error(code), { code, status: 409 });

        function assertReserved() {
            assertCurrent?.();
            motionGate.assertMappingStart(ticket);
            const state = sharedRobotState.getSnapshot();
            const gate = mappingDriveGate.getState();
            if (gate?.mappingSessionId !== reservedId || gate.phase !== 'starting' ||
                state.activeMappingSessionId !== reservedId || state.activeMissionId !== null ||
                state.mode !== 'idle' || !slamCommand.isReady()) {
                throw conflict('MAPPING_START_SUPERSEDED');
            }
        }

        function assertReadyToActivate() {
            // Sau await cập nhật job, Stop/fault có thể đã đổi epoch hoặc
            // trạng thái. Job completed ở đây chỉ xác nhận đã gửi tới bridge.
            assertCurrent?.();
            motionGate.assertMappingStart(ticket);
            const state = sharedRobotState.getSnapshot();
            const gate = mappingDriveGate.getState();
            if (gate?.mappingSessionId !== reservedId || gate.phase !== 'starting' ||
                state.activeMappingSessionId !== reservedId || state.activeMissionId !== null ||
                state.mode !== 'mapping' || !slamCommand.isReady()) {
                throw conflict('MAPPING_START_SUPERSEDED');
            }
        }

        try {
            accepted = await reserveBusinessOperation({
                pool, principalScope: principal, requestId: dto.requestId,
                operation: 'start_mapping', payload: { name: dto.name },
                create: async client => {
                    // Replay không đi vào đây. Kiểm trạng thái mới nhất sau ledger await.
                    assertCurrent?.();
                    const state = sharedRobotState.getSnapshot();
                    if (state.mode !== 'idle' || state.activeMappingSessionId !== null ||
                        state.activeMissionId !== null) throw conflict('MODE_NOT_ALLOWED');
                    // /odom is produced only after the robot receives SLAM.
                    // The command channel itself must already be connected.
                    if (!slamCommand.isReady()) throw conflict('ROS_UNAVAILABLE');
                    ticket = motionGate.enterMappingStart();
                    const id = randomUUID();
                    mappingDriveGate.beginSession(id);
                    reservedId = id;
                    // Đồng bộ với beginSession, trước await đầu tiên trong create.
                    // Mission/activation/acquire đều thấy robot đã được giữ cho mapping.
                    sharedRobotState.update({ activeMappingSessionId: id });
                    const active = await client.query(
                        "SELECT id FROM mapping_sessions WHERE robot_id='robot-01' AND active=true FOR UPDATE",
                    );
                    assertReserved();
                    if (active.rowCount) throw conflict('MAPPING_ACTIVE_OR_UNKNOWN');
                    const jobId = randomUUID();
                    await client.query(
                        "INSERT INTO mapping_sessions(id, robot_id, name, status, active) VALUES($1, 'robot-01', $2, 'mapping', true)",
                        [id, dto.name],
                    );
                    assertReserved();
                    await client.query(
                        "INSERT INTO jobs(id, kind, status, result, error, principal, dispatch_state) VALUES($1, 'start_mapping', 'accepted', NULL, NULL, $2, 'pending')",
                        [jobId, principal],
                    );
                    assertReserved();
                    return { status: 200,
                        body: { mappingSessionId: id, jobId, status: 'accepted' },
                        resourceRef: { mappingSessionId: id, jobId } };
                },
            });
            if (accepted.replayed) {
                assertCurrent?.();
                return StartMappingResponseSchema.parse(accepted.body);
            }
            assertReserved();
            const running = await jobService.updateJob(pool, accepted.body.jobId, {
                status: 'running', allowedStatuses: ['accepted'],
            });
            assertReserved();
            if (!running) throw conflict('MAPPING_START_UNCERTAIN');
            adapterAttempted = true;
            adapter.startMapping(reservedId);
            assertReserved();
            if (typeof getStartObservation === 'function') {
                startEvidence = {
                    sessionId: reservedId,
                    baseline: getStartObservation(),
                    sentAt: Date.now(),
                    interrupted: false,
                };
            }
            // Both messages use the same rosbridge connection. Sending them is
            // transport evidence, not an acknowledgement from the robot.
            commandAttempted = true;
            if (!slamCommand.publishStart(dto.name)) throw conflict('MAPPING_START_UNCERTAIN');
            // Chưa có mẫu nguồn mapping mới thì pose phải null; observer ở mục 6 cấp pose.
            sharedRobotState.update({ mode: 'mapping', activeMap: null,
                pose: null, poseSourceUpdateAgeMs: null,
                localization: { status: 'unknown', reason: 'MAPPING_STARTING' } });
            const completed = await jobService.updateJob(pool, accepted.body.jobId, {
                status: 'completed', result: { mappingSessionId: reservedId },
                allowedStatuses: ['running'],
            });
            if (!completed) throw conflict('MAPPING_START_UNCERTAIN');
            // Mở lifecycle gate sau khi job ghi nhận dispatch. Quyền lái thực tế
            // vẫn đòi ROS /odom mới qua control authority; /map là bằng chứng riêng.
            assertReadyToActivate();
            mappingDriveGate.activateSession(reservedId);
            return StartMappingResponseSchema.parse(accepted.body);
        } catch (error) {
            const gate = mappingDriveGate.getState();
            if (reservedId && gate?.mappingSessionId === reservedId) {
                let explicitStop = gate.phase === 'stopping';
                if (!explicitStop && !adapterAttempted && !commandAttempted) {
                    // The reservation can precede a transaction rollback. Wait
                    // on the same principal lock as the ledger, then inspect the
                    // committed active row; a plain read could race an uncertain
                    // COMMIT. Only a proven rollback releases this reservation.
                    const absent = await withTransaction(pool, async client => {
                        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [principal]);
                        const active = await client.query(
                            "SELECT id FROM mapping_sessions WHERE robot_id='robot-01' AND active=true FOR UPDATE",
                        );
                        return active.rowCount === 0;
                    }).catch(() => false);
                    const latestGate = mappingDriveGate.getState();
                    const state = sharedRobotState.getSnapshot();
                    if (absent && latestGate?.mappingSessionId === reservedId &&
                        latestGate.phase === 'starting' &&
                        state.activeMappingSessionId === reservedId) {
                        mappingDriveGate.clearSession(reservedId);
                        sharedRobotState.update({ activeMappingSessionId: null });
                        throw error;
                    }
                    // Stop may have superseded Start during the reconciliation.
                    if (latestGate?.mappingSessionId !== reservedId) throw error;
                    explicitStop = latestGate.phase === 'stopping';
                }
                if (commandAttempted) {
                    try { slamCommand.stop(); } catch { /* Reconnect also sends STOP. */ }
                    if (startEvidence?.sessionId === reservedId) startEvidence.interrupted = true;
                }
                if (adapterAttempted && !explicitStop) {
                    try { adapter.finishMapping(reservedId); } catch { /* Giữ fault bên dưới. */ }
                }
                // DB/network lỗi có thể có kết quả commit chưa biết. Giữ reservation + fault;
                // không mở robot cho lease mới khi session thật còn chưa xác định.
                if (!explicitStop) {
                    const state = sharedRobotState.getSnapshot();
                    sharedRobotState.update({ mode: 'fault', motionInhibited: true,
                        motionInhibitReason: state.motionInhibited === true
                            ? state.motionInhibitReason : 'MAPPING_START_UNCERTAIN' });
                }
                if (accepted && !accepted.replayed) {
                    await jobService.updateJob(pool, accepted.body.jobId, {
                        status: 'failed', allowedStatuses: ['accepted', 'running'],
                        error: { code: 'MAPPING_START_UNCERTAIN', message: 'Cần recovery phiên mapping.' },
                    }).catch(() => {});
                }
                // Recovery phải reconcile ledger/job/session và đóng producer trước khi
                // clearSession(reservedId). Không tự mở lại gate trong catch tổng quát này.
            }
            throw error;
        }
    }

    async function stopMapping(dto, principal, assertCurrent) {
        assertCurrent?.();
        if (typeof requestControlStop !== 'function' ||
            typeof allowMappingRestartAfterStop !== 'function') {
            throw Object.assign(new Error('MAPPING_STOP_UNAVAILABLE'), {
                code: 'MAPPING_STOP_UNAVAILABLE', status: 503,
            });
        }
        const conflict = code => Object.assign(new Error(code), { code, status: 409 });
        let controlStopRequestId = null;
        let attemptedDelivery = 'unavailable';
        function cleanupClosedSession(stopRequestId) {
            // A replay for an old session must never clear or STOP a newer one.
            if (mappingDriveGate.getState()?.mappingSessionId === dto.mappingSessionId) {
                try { adapter.finishMapping(dto.mappingSessionId); }
                catch { /* The live mock producer is best effort after durable close. */ }
                mappingDriveGate.clearSession(dto.mappingSessionId);
            }
            const state = sharedRobotState.getSnapshot();
            if (state.activeMappingSessionId === dto.mappingSessionId) {
                sharedRobotState.update({
                    // A failed Start can leave this same session in fault.
                    // Clear only that known fault; unrelated global faults
                    // still block Start. Motion inhibit and the stop gate stay.
                    mode: state.activeMissionId === null &&
                        (state.mode === 'mapping' || state.mode === 'idle' ||
                            (state.mode === 'fault' &&
                                state.motionInhibitReason === 'MAPPING_START_UNCERTAIN'))
                        ? 'idle' : state.mode,
                    activeMappingSessionId: null,
                    activeMap: null,
                    pose: null, poseSourceUpdateAgeMs: null,
                    velocity: { linearX: 0, angularZ: 0 },
                });
            }
            // The control stop remains unconfirmed; only zero-velocity SLAM
            // admission reopens. Teleop/mission admission stays locked.
            allowMappingRestartAfterStop(stopRequestId);
        }
        let accepted;
        try {
            accepted = await reserveBusinessOperation({
                pool, principalScope: principal, requestId: dto.requestId,
                operation: 'stop_mapping', payload: { mappingSessionId: dto.mappingSessionId },
                create: async client => {
                    assertCurrent?.();
                    const active = await client.query(
                        "SELECT id,status FROM mapping_sessions WHERE robot_id='robot-01' AND active=true FOR UPDATE",
                    );
                    if (active.rowCount !== 1 || active.rows[0].id !== dto.mappingSessionId) {
                        throw conflict('MAPPING_CONTEXT_MISMATCH');
                    }
                    if (active.rows[0].status === 'finishing') {
                        throw conflict('MAPPING_PHASE_BLOCKED');
                    }
                    const gate = mappingDriveGate.getState();
                    // After a backend restart the durable DB session can outlive
                    // its in-memory drive gate. STOP must still close that row.
                    if (gate) mappingDriveGate.beginStop(dto.mappingSessionId);
                    // STOP is an idempotent safety command. Send it while the DB row
                    // is locked so a new SLAM cannot overtake it. A rollback leaves
                    // the old session active and STOP can safely be retried.
                    controlStopRequestId = randomUUID();
                    await requestControlStop(controlStopRequestId);
                    let sent = false;
                    try { sent = slamCommand.stop() === true; } catch { /* status remains unverified */ }
                    const stopDelivery = sent ? 'sent' : 'unavailable';
                    attemptedDelivery = stopDelivery;
                    const closed = await client.query(
                        "UPDATE mapping_sessions SET status='stopped',active=false,ended_at=now()," +
                        'recovery_context=$2 WHERE id=$1 AND active=true',
                        [dto.mappingSessionId, { stopDelivery, requestId: dto.requestId,
                            controlStopRequestId }],
                    );
                    if (closed.rowCount !== 1) throw conflict('MAPPING_CONTEXT_MISMATCH');
                    return {
                        status: 200,
                        body: { mappingSessionId: dto.mappingSessionId, status: 'stopped', stopDelivery },
                        resourceRef: { mappingSessionId: dto.mappingSessionId, controlStopRequestId },
                    };
                },
            });
        } catch (error) {
            if (!controlStopRequestId) throw error;
            // COMMIT may have succeeded even when the driver lost its reply.
            // Close in-memory gates only if a fresh DB read proves the row ended.
            const found = await pool.query(
                'SELECT active FROM mapping_sessions WHERE id=$1',
                [dto.mappingSessionId],
            ).catch(() => null);
            if (found?.rowCount !== 1 || found.rows[0].active !== false) throw error;
            cleanupClosedSession(controlStopRequestId);
            return StopMappingResponseSchema.parse({
                mappingSessionId: dto.mappingSessionId,
                status: 'stopped', stopDelivery: attemptedDelivery,
            });
        }
        cleanupClosedSession(accepted.resourceRef.controlStopRequestId);
        return StopMappingResponseSchema.parse(accepted.body);
    }

    async function restoreAfterFailedFinish(mappingSessionId) {
        // Sau lỗi DB, không đoán transaction đã rollback hay commit thành công.
        // Chỉ cho retry lưu khi DB chứng minh session vẫn recoverable; vẫn khóa lái.
        try {
            const found = await pool.query(
                'SELECT active,status FROM mapping_sessions WHERE id=$1',
                [mappingSessionId],
            );
            if (found.rowCount === 1 && found.rows[0].active === true &&
                ['mapping', 'save_failed'].includes(found.rows[0].status)) {
                mappingDriveGate.finishFailed(mappingSessionId);
                return;
            }
        } catch {
            // Giữ gate finishing nếu chưa biết trạng thái; operator dùng recovery.
        }
    }

    async function finishMapping(dto, principal, assertCurrent) {
        assertCurrent?.();
        let ticket;
        let ownsFinishGate = false;
        let accepted;
        try {
            accepted = await mapPersistence.acceptFinish({
                principalScope: principal,
                requestId: dto.requestId,
                mappingSessionId: dto.mappingSessionId,
                name: dto.name,
                beforeAccept() {
                    assertCurrent?.();
                    ticket = assertMappingFinishSafe(dto.mappingSessionId);
                    mappingDriveGate.beginFinish(dto.mappingSessionId);
                    ownsFinishGate = true;
                },
            });
        } catch (error) {
            if (ownsFinishGate) await restoreAfterFailedFinish(dto.mappingSessionId);
            throw error;
        }

        if (accepted.replayed) {
            assertCurrent?.();
            return FinishMappingResponseSchema.parse(accepted.body);
        }

        const jobId = accepted.body.jobId;
        let snapshot;
        try {
            // Stop xảy ra khi transaction await làm ticket hết hiệu lực.
            motionGate.assert(ticket);
            assertCurrent?.();
            snapshot = adapter.getMappingGrid(dto.mappingSessionId);
        } catch (error) {
            await mapPersistence.failAcceptedFinish(jobId,
                error.code || 'MAPPING_GRID_UNAVAILABLE');
            await restoreAfterFailedFinish(dto.mappingSessionId);
            throw error;
        }

        jobService.broadcastJobUpdated({
            jobId, type: 'finish_mapping', status: 'accepted',
            result: null, error: null, createdAt: new Date().toISOString(),
        });

        void (async () => {
            try {
                await mapPersistence.runFinish({ jobId, snapshot, yaml: FIXTURE_YAML });
            } catch {
                // Grid sống và session vẫn tồn tại để retry requestId mới.
                await restoreAfterFailedFinish(dto.mappingSessionId);
                const failedJob = await jobService.getJob(jobId).catch(() => null);
                if (failedJob) jobService.broadcastJobUpdated(failedJob);
                return;
            }

            // Job đã durable completed. Cleanup lỗi không được đổi job thành failed.
            try {
                adapter.finishMapping(dto.mappingSessionId);
                mappingDriveGate.finishSucceeded(dto.mappingSessionId);
                const state = sharedRobotState.getSnapshot();
                if (state.activeMappingSessionId === dto.mappingSessionId) {
                    sharedRobotState.update({
                        mode: state.mode === 'mapping' ? 'idle' : state.mode,
                        activeMappingSessionId: null,
                        pose: null, poseSourceUpdateAgeMs: null,
                    });
                }
            } catch {
                mappingDriveGate.clearSession(dto.mappingSessionId);
                sharedRobotState.update({
                    mode: 'fault', activeMappingSessionId: null,
                    motionInhibited: true, motionInhibitReason: 'MAPPING_CLEANUP_UNCERTAIN',
                });
            }
            const finishedJob = await jobService.getJob(jobId);
            jobService.broadcastJobUpdated(finishedJob);
        })().catch(() => {
            // Notification lỗi không hồi sinh session hoặc sửa terminal job.
        });

        return FinishMappingResponseSchema.parse(accepted.body);
    }

    return {
        getActiveMappingSession,
        startMapping,
        stopMapping,
        finishMapping,
    };
}
