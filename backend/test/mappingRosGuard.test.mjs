import test from 'node:test';
import assert from 'node:assert/strict';
import { createMotionAdmissionGate } from '@robot-hmi/control-domain/motionAdmissionGate';
import { createMappingDriveGate } from '@robot-hmi/control-domain/mappingDriveGate';
import { createBackendRobotState } from '../src/runtime.js';
import { createMappingService } from '../src/services/mappingService.js';
import { createRosStatusService } from '../src/services/rosStatusService.js';
import { createCmdInService } from '../src/services/cmdInService.js';
import { createRosbridgeCommandGateway, MAP_NAME_ROS_TYPE, MAP_NAME_TOPIC } from '../src/ros/rosbridgeGateway.js';
import { loadRosStatusSpec } from '../src/ros/rosStatusSpec.js';
import { odometry } from './helpers/rosStatusFixtures.mjs';

// This transaction stub records only committed writes. A rejected start must
// roll back its pending idempotency row along with any session or job.
function createStartPool() {
    const committed = { requests: [], sessions: [], jobs: [] };
    let pending = null;
    let failNextCommit = false;
    let failNextInsertMapping = false;
    const client = {
        async query(sql, params = []) {
            if (sql === 'BEGIN') { pending = structuredClone(committed); return { rowCount: 0, rows: [] }; }
            if (sql === 'COMMIT') {
                Object.assign(committed, pending);
                pending = null;
                if (failNextCommit) {
                    failNextCommit = false;
                    throw new Error('COMMIT_REPLY_LOST');
                }
                return { rowCount: 0, rows: [] };
            }
            if (sql === 'ROLLBACK') { pending = null; return { rowCount: 0, rows: [] }; }
            if (sql.startsWith('SELECT pg_advisory_xact_lock')) return { rowCount: 1, rows: [{}] };
            if (sql.startsWith('SELECT operation,fingerprint,state')) {
                const request = pending.requests.find(row => row.principal === params[0] &&
                    row.requestId === params[1]);
                return { rowCount: request ? 1 : 0, rows: request ? [request] : [] };
            }
            if (sql.startsWith('SELECT count(*)::integer AS total FROM idempotency_requests')) {
                return { rowCount: 1, rows: [{ total: pending.requests.length }] };
            }
            if (sql.startsWith('INSERT INTO idempotency_requests')) {
                pending.requests.push({ principal: params[0], requestId: params[1],
                    operation: params[2], fingerprint: params[3], state: 'pending',
                    expires_at: params[4] });
                return { rowCount: 1, rows: [] };
            }
            if (sql.startsWith('SELECT id,status FROM mapping_sessions')) {
                const sessions = pending.sessions.filter(session => session.active);
                return { rowCount: sessions.length,
                    rows: sessions.map(({ id, status }) => ({ id, status })) };
            }
            if (sql.startsWith('SELECT active FROM mapping_sessions')) {
                const session = committed.sessions.find(row => row.id === params[0]);
                return { rowCount: session ? 1 : 0,
                    rows: session ? [{ active: session.active }] : [] };
            }
            if (sql.startsWith('SELECT id FROM mapping_sessions')) {
                const sessions = pending.sessions.filter(session => session.active);
                return { rowCount: sessions.length, rows: sessions.map(({ id }) => ({ id })) };
            }
            if (sql.startsWith('SELECT id, name, status, started_at FROM mapping_sessions')) {
                const sessions = committed.sessions.filter(session => session.active);
                return { rowCount: sessions.length,
                    rows: sessions.map(({ id, name, status }) => ({
                        id, name, status, started_at: new Date(),
                    })) };
            }
            if (sql.startsWith('INSERT INTO mapping_sessions')) {
                if (failNextInsertMapping) {
                    failNextInsertMapping = false;
                    throw new Error('INSERT_MAPPING_FAILED');
                }
                pending.sessions.push({ id: params[0], name: params[1], active: true, status: 'mapping' });
                return { rowCount: 1, rows: [] };
            }
            if (sql.startsWith("UPDATE mapping_sessions SET status='stopped'")) {
                const session = pending.sessions.find(row => row.id === params[0] && row.active);
                if (!session) return { rowCount: 0, rows: [] };
                session.active = false;
                session.status = 'stopped';
                session.recoveryContext = params[1];
                return { rowCount: 1, rows: [] };
            }
            if (sql.startsWith('INSERT INTO jobs')) {
                pending.jobs.push({ id: params[0], principal: params[1] });
                return { rowCount: 1, rows: [] };
            }
            if (sql.startsWith('UPDATE idempotency_requests SET state=')) {
                const request = pending.requests.find(row => row.principal === params[0] &&
                    row.requestId === params[1]);
                Object.assign(request, { state: 'completed', response_status: params[2],
                    response_payload: params[3], resource_ref: params[4] });
                return { rowCount: 1, rows: [] };
            }
            throw new Error(`Unexpected mapping start query: ${sql}`);
        },
        release() {},
    };
    return { connect: async () => client, query: (...args) => client.query(...args), committed,
        failNextCommit() { failNextCommit = true; },
        failNextInsertMapping() { failNextInsertMapping = true; } };
}

function createHarness({ connected = false, mapNameAccepted = true, onUpdateJob = null } = {}) {
    const pool = createStartPool();
    const sharedRobotState = createBackendRobotState();
    const mappingDriveGate = createMappingDriveGate();
    const motionGate = createMotionAdmissionGate();
    const sent = [];
    const advertised = [];
    let transportConnected = connected;
    let acceptsMapName = mapNameAccepted;
    let connectionEpoch = 1;
    let mapSequence = 0;
    let mapRevision = null;
    const mapNamePublisher = createRosbridgeCommandGateway({ client: {
        advertise(topic, options) { advertised.push({ topic, ...options }); },
        publish(topic, msg) {
            sent.push({ topic, msg: structuredClone(msg) });
            return transportConnected && (topic !== MAP_NAME_TOPIC || acceptsMapName);
        },
    } });
    const cmdInService = createCmdInService({
        publishers: [{ publish(message) {
            sent.push({ topic: '/cmd_in', msg: structuredClone(message) });
            return transportConnected;
        } }],
    });
    const unsubscribe = sharedRobotState.subscribe(state => cmdInService.onRobotState(state));
    const handlers = new Map();
    const statusClient = {
        subscribe(topic, _options, callback) { handlers.set(topic, callback); },
        isConnected: () => transportConnected,
        getConnectionEpoch: () => connectionEpoch,
        emit(topic, message) { handlers.get(topic)?.(message); },
    };
    const spec = loadRosStatusSpec();
    let now = 0;
    const rosStatus = createRosStatusService({
        sharedRobotState, spec, client: statusClient, now: () => now,
        setEvery: () => null, clearEvery: () => {}, ownsClient: false,
    });
    const slamCommand = {
        isReady: () => transportConnected,
        publishStart(name) {
            if (!transportConnected || !mapNamePublisher.publishMapName(name)) return false;
            return cmdInService.setMode('SLAM');
        },
        stop: () => cmdInService.emergencyStop(),
    };
    const mappingService = createMappingService({
        pool, mapPersistence: null,
        motionGate, mappingDriveGate,
        assertMappingFinishSafe: () => {}, sharedRobotState,
        jobService: { updateJob: async (_pool, _id, { status }) => {
            await onUpdateJob?.(status);
            return { status };
        } },
        slamCommand,
        requestControlStop: async () => { motionGate.beginStop(); },
        getStartObservation: () => ({ connected: transportConnected, connectionEpoch,
            odomSequence: rosStatus.getPoseObservationSequence(), mapSequence, mapRevision }),
    });
    rosStatus.start();
    return {
        pool, sharedRobotState, mappingDriveGate, motionGate, sent, advertised,
        mappingService, rosStatus, spec, statusClient,
        setConnected(value) { transportConnected = value; rosStatus.publish(); },
        setMapNameAccepted(value) { acceptsMapName = value; },
        setConnectionEpoch(value) { connectionEpoch = value; rosStatus.publish(); },
        observeMap(revision) { mapSequence++; mapRevision = revision; },
        loseMap() { mapRevision = null; },
        setNow(value) { now = value; rosStatus.publish(); },
        dispose() { rosStatus.dispose(); unsubscribe(); cmdInService.dispose(); },
    };
}

test('mapping Start rejects disconnected command transport before reserving work', async () => {
    const h = createHarness();
    try {
        assert.equal(h.sharedRobotState.getSnapshot().rosConnected, false);
        await assert.rejects(
            h.mappingService.startMapping({ name: 'Map 1', requestId: 'start-disconnected' }, 'admin'),
            error => error.code === 'ROS_UNAVAILABLE' && error.status === 409,
        );
        assert.deepEqual(h.pool.committed, { requests: [], sessions: [], jobs: [] });
        assert.deepEqual(h.sent, []);
        assert.equal(h.sharedRobotState.getSnapshot().mode, 'idle');
        assert.equal(h.mappingDriveGate.getState(), null);
    } finally { h.dispose(); }
});

test('Start admits zero-velocity SLAM after an unconfirmed prior STOP', async () => {
    const h = createHarness({ connected: true });
    try {
        h.motionGate.beginStop();
        assert.throws(() => h.motionGate.enter(), error => error.code === 'MOTION_ADMISSION_BLOCKED');
        const accepted = await h.mappingService.startMapping(
            { name: 'After stop', requestId: 'start-stop-pending' }, 'admin',
        );
        assert.equal(accepted.status, 'accepted');
        assert.equal(h.mappingDriveGate.getState().mappingSessionId, accepted.mappingSessionId);
        assert.deepEqual(h.sent.map(({ topic }) => topic), ['/map_name', '/cmd_in']);
        assert.deepEqual(h.sent[1].msg.joystick, { v_m: 0, v_rad: 0 });
        assert.throws(() => h.motionGate.enter(), error => error.code === 'MOTION_ADMISSION_BLOCKED');
    } finally { h.dispose(); }
});

test('mapping Start with no /odom sends /map_name before one zero-velocity SLAM command', async () => {
    const h = createHarness({ connected: true });
    try {
        assert.equal(h.sharedRobotState.getSnapshot().rosConnected, false);
        const accepted = await h.mappingService.startMapping(
            { name: 'Tang 1', requestId: 'start-no-odom' }, 'admin',
        );
        assert.equal(accepted.status, 'accepted');
        assert.equal(h.pool.committed.requests.length, 1);
        assert.deepEqual(h.pool.committed.sessions.map(session => session.name), ['Tang 1']);
        assert.equal(h.pool.committed.jobs.length, 1);
        assert.equal(h.sharedRobotState.getSnapshot().rosConnected, false);
        assert.equal(h.mappingDriveGate.getState().mappingSessionId, accepted.mappingSessionId);
        assert.deepEqual(h.advertised.map(({ topic, type }) => ({ topic, type })), [
            { topic: '/cmd_in', type: 'robot_hmi_msgs/msg/CmdIn' },
            { topic: MAP_NAME_TOPIC, type: MAP_NAME_ROS_TYPE },
            { topic: '/selected_map', type: 'std_msgs/msg/String' },
        ]);
        assert.deepEqual(h.sent.map(({ topic }) => topic), ['/map_name', '/cmd_in']);
        assert.deepEqual(h.sent[0].msg, { data: 'Tang 1' });
        assert.equal(h.sent[1].msg.mode, 'SLAM');
        assert.deepEqual(h.sent[1].msg.joystick, { v_m: 0, v_rad: 0 });
        assert.deepEqual(h.sent[1].msg.target, []);
    } finally { h.dispose(); }
});

test('stale /odom does not block SLAM Start while the command transport remains connected', async () => {
    const h = createHarness({ connected: true });
    try {
        h.statusClient.emit(h.spec.status.pose.topic, odometry({ x: 1, y: 2, yaw: 0 }));
        h.rosStatus.publish();
        assert.equal(h.sharedRobotState.getSnapshot().rosConnected, true);
        h.setNow(h.spec.status.pose.timeout_ms + 1);
        assert.equal(h.sharedRobotState.getSnapshot().rosConnected, false);
        const accepted = await h.mappingService.startMapping(
            { name: 'Map after stale odom', requestId: 'start-stale-odom' }, 'admin',
        );
        assert.equal(accepted.status, 'accepted');
        assert.deepEqual(h.sent.map(({ topic }) => topic), ['/map_name', '/cmd_in']);
        assert.equal(h.sent[1].msg.mode, 'SLAM');
    } finally { h.dispose(); }
});

test('failed /map_name send leaves Start uncertain and does not send SLAM', async () => {
    const h = createHarness({ connected: true, mapNameAccepted: false });
    try {
        await assert.rejects(
            h.mappingService.startMapping({ name: 'Lost name', requestId: 'start-map-name-fails' }, 'admin'),
            error => error.code === 'MAPPING_START_UNCERTAIN',
        );
        assert.deepEqual(h.sent.map(({ topic }) => topic), ['/map_name', '/cmd_in']);
        assert.equal(h.sent[1].msg.mode, 'STOP');
        assert.equal(h.sent.some(({ msg }) => msg?.mode === 'SLAM'), false);
        assert.equal(h.sharedRobotState.getSnapshot().mode, 'fault');
        assert.equal(h.mappingDriveGate.getState().phase, 'starting');
        const id = h.pool.committed.sessions[0].id;
        const stopped = await h.mappingService.stopMapping(
            { mappingSessionId: id, requestId: 'stop-after-map-name-failure' }, 'admin',
        );
        assert.equal(stopped.status, 'stopped');
        assert.equal(h.sharedRobotState.getSnapshot().mode, 'idle');
        assert.equal(h.sharedRobotState.getSnapshot().motionInhibited, true);
        h.setMapNameAccepted(true);
        const next = await h.mappingService.startMapping(
            { name: 'Recovered name', requestId: 'start-after-map-name-failure' }, 'admin',
        );
        assert.equal(next.status, 'accepted');
    } finally { h.dispose(); }
});

test('Start rollback before dispatch releases reservation only after transaction reconciliation', async () => {
    const h = createHarness({ connected: true });
    try {
        h.pool.failNextInsertMapping();
        await assert.rejects(h.mappingService.startMapping(
            { name: 'Rolled back', requestId: 'start-insert-fails' }, 'admin',
        ), error => error.message === 'INSERT_MAPPING_FAILED');
        assert.deepEqual(h.pool.committed, { requests: [], sessions: [], jobs: [] });
        assert.equal(h.mappingDriveGate.getState(), null);
        assert.equal(h.sharedRobotState.getSnapshot().activeMappingSessionId, null);
        assert.equal(h.sharedRobotState.getSnapshot().mode, 'idle');
        const next = await h.mappingService.startMapping(
            { name: 'After rollback', requestId: 'start-after-rollback' }, 'admin',
        );
        assert.equal(next.status, 'accepted');
    } finally { h.dispose(); }
});

test('Start evidence requires new /odom and changed /map after the command', async () => {
    const h = createHarness({ connected: true });
    try {
        const oldRevision = 'a'.repeat(32);
        const newRevision = 'b'.repeat(32);
        h.observeMap(oldRevision);
        h.statusClient.emit(h.spec.status.pose.topic, odometry({ x: 1, y: 2, yaw: 0 }));
        const accepted = await h.mappingService.startMapping(
            { name: 'Evidence map', requestId: 'start-evidence' }, 'admin',
        );
        const getEvidence = async () => (await h.mappingService.getActiveMappingSession()).startEvidence;
        assert.deepEqual(await getEvidence(), { status: 'pending', odomSeen: false,
            mapSeen: false, mapRevision: null });
        h.statusClient.emit(h.spec.status.pose.topic, odometry({ x: 2, y: 3, yaw: 0 }));
        assert.deepEqual(await getEvidence(), { status: 'pending', odomSeen: true,
            mapSeen: false, mapRevision: null });
        h.observeMap(oldRevision);
        assert.deepEqual(await getEvidence(), { status: 'pending', odomSeen: true,
            mapSeen: false, mapRevision: null });
        h.loseMap();
        assert.deepEqual(await getEvidence(), { status: 'pending', odomSeen: true,
            mapSeen: false, mapRevision: null });
        h.observeMap(newRevision);
        assert.deepEqual(await getEvidence(), { status: 'observed', odomSeen: true,
            mapSeen: true, mapRevision: newRevision });
        h.setConnectionEpoch(2);
        assert.deepEqual(await getEvidence(), { status: 'interrupted', odomSeen: true,
            mapSeen: true, mapRevision: newRevision });
        assert.equal(h.mappingDriveGate.getState()?.mappingSessionId, accepted.mappingSessionId);
    } finally { h.dispose(); }
});

test('Stop closes UI session without /odom and admits a new named SLAM while motion stays locked', async () => {
    const h = createHarness({ connected: true });
    try {
        const first = await h.mappingService.startMapping(
            { name: 'Ban do cu', requestId: 'start-old' }, 'admin',
        );
        assert.equal(h.sharedRobotState.getSnapshot().rosConnected, false);
        const stopped = await h.mappingService.stopMapping(
            { mappingSessionId: first.mappingSessionId, requestId: 'stop-old' }, 'admin',
        );
        assert.deepEqual(stopped, {
            mappingSessionId: first.mappingSessionId, status: 'stopped', stopDelivery: 'sent',
        });
        assert.equal((await h.mappingService.getActiveMappingSession()).session, null);
        assert.equal(h.pool.committed.sessions[0].active, false);
        assert.equal(h.pool.committed.sessions[0].status, 'stopped');
        assert.equal(h.mappingDriveGate.getState(), null);
        assert.equal(h.sharedRobotState.getSnapshot().mode, 'idle');
        assert.throws(() => h.motionGate.enter(), error => error.code === 'MOTION_ADMISSION_BLOCKED');
        assert.equal(h.sent.findLast(item => item.msg?.mode === 'STOP')?.msg.mode, 'STOP');

        const second = await h.mappingService.startMapping(
            { name: 'Ban do moi', requestId: 'start-new' }, 'admin',
        );
        assert.notEqual(second.mappingSessionId, first.mappingSessionId);
        assert.deepEqual(h.sent.filter(item => item.topic === '/map_name').map(item => item.msg.data),
            ['Ban do cu', 'Ban do moi']);
        assert.equal(h.sharedRobotState.getSnapshot().activeMappingSessionId,
            second.mappingSessionId);
        assert.throws(() => h.motionGate.enter(), error => error.code === 'MOTION_ADMISSION_BLOCKED');

        const beforeReplay = h.sent.length;
        assert.deepEqual(await h.mappingService.stopMapping(
            { mappingSessionId: first.mappingSessionId, requestId: 'stop-old' }, 'admin',
        ), stopped);
        assert.equal(h.sent.length, beforeReplay);
        assert.equal(h.sharedRobotState.getSnapshot().activeMappingSessionId,
            second.mappingSessionId);
        await assert.rejects(h.mappingService.stopMapping(
            { mappingSessionId: first.mappingSessionId, requestId: 'stale-stop-new-id' }, 'admin',
        ), error => error.code === 'MAPPING_CONTEXT_MISMATCH');
        assert.equal(h.sent.length, beforeReplay);
    } finally { h.dispose(); }
});

test('Stop closes session when bridge is unavailable; next Start waits for transport recovery', async () => {
    const h = createHarness({ connected: true });
    try {
        const first = await h.mappingService.startMapping(
            { name: 'Map before outage', requestId: 'start-before-outage' }, 'admin',
        );
        h.setConnected(false);
        const result = await h.mappingService.stopMapping(
            { mappingSessionId: first.mappingSessionId, requestId: 'stop-during-outage' }, 'admin',
        );
        assert.equal(result.stopDelivery, 'unavailable');
        assert.equal((await h.mappingService.getActiveMappingSession()).session, null);
        await assert.rejects(h.mappingService.startMapping(
            { name: 'Map while offline', requestId: 'start-while-offline' }, 'admin',
        ), error => error.code === 'ROS_UNAVAILABLE');
        h.setConnected(true);
        const next = await h.mappingService.startMapping(
            { name: 'Map after recovery', requestId: 'start-after-recovery' }, 'admin',
        );
        assert.equal(h.sharedRobotState.getSnapshot().activeMappingSessionId,
            next.mappingSessionId);
    } finally { h.dispose(); }
});

test('Stop fences an in-flight Start before it can publish SLAM', async () => {
    let releaseRunning;
    let enteredRunning;
    const running = new Promise(resolve => { enteredRunning = resolve; });
    const holdRunning = new Promise(resolve => { releaseRunning = resolve; });
    let holdOnce = true;
    const h = createHarness({ connected: true, onUpdateJob: async status => {
        if (status === 'running' && holdOnce) {
            holdOnce = false;
            enteredRunning();
            await holdRunning;
        }
    } });
    try {
        const start = h.mappingService.startMapping(
            { name: 'Aborted map', requestId: 'start-racing-stop' }, 'admin',
        );
        await running;
        const id = h.pool.committed.sessions[0].id;
        const stopped = await h.mappingService.stopMapping(
            { mappingSessionId: id, requestId: 'stop-racing-start' }, 'admin',
        );
        assert.equal(stopped.status, 'stopped');
        releaseRunning();
        await assert.rejects(start, error =>
            ['MOTION_ADMISSION_BLOCKED', 'MAPPING_START_SUPERSEDED'].includes(error.code));
        assert.equal(h.sent.some(item => item.msg?.mode === 'SLAM'), false);
        assert.equal(h.sharedRobotState.getSnapshot().mode, 'idle');
        const next = await h.mappingService.startMapping(
            { name: 'Fresh map', requestId: 'start-after-race' }, 'admin',
        );
        assert.equal(next.status, 'accepted');
    } finally { releaseRunning(); h.dispose(); }
});

test('Stop closes a durable mapping session recovered after backend restart', async () => {
    const h = createHarness({ connected: true });
    try {
        h.pool.committed.sessions.push({ id: 'persisted-session', name: 'Recovered map',
            status: 'mapping', active: true });
        assert.equal(h.mappingDriveGate.getState(), null);
        const result = await h.mappingService.stopMapping(
            { mappingSessionId: 'persisted-session', requestId: 'stop-recovered' }, 'admin',
        );
        assert.equal(result.status, 'stopped');
        assert.equal(h.pool.committed.sessions[0].active, false);
        const next = await h.mappingService.startMapping(
            { name: 'New after restart', requestId: 'start-after-restart' }, 'admin',
        );
        assert.equal(next.status, 'accepted');
    } finally { h.dispose(); }
});

test('Stop reconciles a committed DB close when the COMMIT reply is lost', async () => {
    const h = createHarness({ connected: true });
    try {
        const first = await h.mappingService.startMapping(
            { name: 'Before uncertain commit', requestId: 'start-before-uncertain' }, 'admin',
        );
        h.pool.failNextCommit();
        const stopped = await h.mappingService.stopMapping(
            { mappingSessionId: first.mappingSessionId, requestId: 'stop-uncertain-commit' }, 'admin',
        );
        assert.equal(stopped.status, 'stopped');
        assert.equal(h.pool.committed.sessions[0].active, false);
        assert.equal(h.mappingDriveGate.getState(), null);
        assert.equal(h.sharedRobotState.getSnapshot().mode, 'idle');
        const next = await h.mappingService.startMapping(
            { name: 'After uncertain commit', requestId: 'start-after-uncertain' }, 'admin',
        );
        assert.equal(next.status, 'accepted');
    } finally { h.dispose(); }
});
