import { isInsideMap } from '@robot-hmi/contracts/mapCoordinates';
import { withTransaction } from '../db/transaction.js';

const fail = (code, status = 409) => { throw Object.assign(new Error(code), { code, status }); };
const fields = 'id::text AS id, x, y, theta, created_at AS "createdAt"';
const mapFilter = 'map_id = $1 AND content_hash = $2';
const dto = row => ({ ...row, createdAt: row.createdAt.toISOString() });

export function createPickupService({
    pool, selectedMapService, rosMapService, rosStatusService, sharedRobotState, cmdInService, motionGate,
}) {
    let sending = false;
    let lastSelectionId;
    const confirmations = new Set();

    function context(scope, requireOdom = false) {
        const contentHash = selectedMapService.currentMap(scope, requireOdom);
        const { geometry, revision } = rosMapService.getMetadata();
        if (revision !== scope.revision || geometry?.frameId !== 'map') fail('MAP_CONTEXT_MISMATCH');
        return { geometry, keys: [scope.mapId, contentHash] };
    }

    function checkCenter(pose, geometry) {
        if (!isInsideMap(pose, geometry)) fail('POSE_OUTSIDE_MAP', 400);
    }

    async function list(scope) {
        const { keys } = context(scope);
        const result = await pool.query(
            'SELECT ' + fields + ' FROM pickup_positions WHERE ' + mapFilter + ' ORDER BY pickup_positions.id', keys);
        context(scope);
        return { positions: result.rows.map(dto) };
    }

    function create(scope, assertCurrent) {
        return selectedMapService.withMapMutation(async () => {
            await selectedMapService.verifyCatalog(scope);
            const { pose } = scope;
            const { keys, geometry } = context(scope);
            checkCenter(pose, geometry);
            assertCurrent();
            const result = await pool.query(
                'INSERT INTO pickup_positions(map_id,content_hash,x,y,theta) VALUES($1,$2,$3,$4,$5) RETURNING ' + fields,
                [...keys, pose.x, pose.y, pose.theta]);
            return dto(result.rows[0]);
        });
    }

    function remove(scope, assertCurrent) {
        return selectedMapService.withMapMutation(async () => {
            await selectedMapService.verifyCatalog(scope);
            const { keys } = context(scope);
            assertCurrent();
            const result = await pool.query('DELETE FROM pickup_positions WHERE ' + mapFilter +
                ' AND id = $3 RETURNING id', [...keys, scope.id]);
            if (!result.rowCount) fail('PICKUP_NOT_FOUND', 404);
            return { id: scope.id, deleted: true };
        });
    }

    function assertReady(scope) {
        const { geometry } = context(scope, true);
        const state = sharedRobotState.getSnapshot();
        if (state.activeMappingSessionId || state.mode === 'mapping') fail('MAPPING_ACTIVE_OR_UNKNOWN');
        if (state.activeMissionId || state.mode === 'navigating') fail('MISSION_ACTIVE_OR_UNKNOWN');
        if (state.mode !== 'idle' || state.motionInhibited || state.physicalEstopActive ||
            ['MANUAL', 'SLAM'].includes(cmdInService.getMode())) fail('MODE_NOT_ALLOWED');
        if (!cmdInService.hasInitialPose(scope.selectionId)) fail('ORIGINAL_POSITION_REQUIRED');
        const live = rosStatusService?.getStatus();
        if (!live?.rosConnected) fail('ROS_UNAVAILABLE');
        // ROS-only runtime exposes no separate localization ACK. Require a fresh
        // observation in map, either directly or through the current TF chain.
        const pose = live.pose?.frameId === 'map' ? live.pose : live.mapPose;
        if (state.localization.status === 'lost' || pose?.frameId !== 'map' ||
            !isInsideMap(pose, geometry)) fail('LOCALIZATION_UNAVAILABLE');
        return geometry;
    }

    async function send({ pickup, target }, assertNoJob, assertCurrent) {
        if (sending) fail('CONTROL_BUSY');
        const ticket = motionGate.enter();
        const revision = cmdInService.getCommandRevision();
        const { keys } = context(pickup, true);
        if (lastSelectionId !== pickup.selectionId) {
            lastSelectionId = pickup.selectionId;
            confirmations.clear();
        }
        if (confirmations.has(pickup.confirmationId)) fail('PICKUP_ALREADY_SENT');
        assertReady(pickup);
        sending = true;
        try {
            await selectedMapService.verifyCatalog(pickup);
            await assertNoJob();
            return await withTransaction(pool, async client => {
                // Hold a row lock through dispatch so a concurrent delete cannot
                // commit between our final read and setTarget.
                const { rows: [pose] } = await client.query(
                    'SELECT x,y,theta FROM pickup_positions WHERE ' + mapFilter + ' AND id = $3 FOR SHARE',
                    [...keys, pickup.id]);
                if (!pose) fail('PICKUP_NOT_FOUND', 404);
                if (['x', 'y', 'theta'].some(k => pose[k] !== target[0][k])) fail('PICKUP_CHANGED');
                assertCurrent();
                motionGate.assert(ticket);
                if (revision !== cmdInService.getCommandRevision()) fail('CONTROL_BUSY');
                checkCenter(pose, assertReady(pickup));
                // No await or retries between the final checks and publish.
                confirmations.add(pickup.confirmationId);
                return cmdInService.setTarget([pose], { oneShot: true });
            });
        } finally {
            sending = false;
        }
    }

    function checkInitialPose(scope, pose) {
        const { geometry } = context(scope, true);
        checkCenter(pose, geometry);
    }

    return { list, create, remove, send, checkInitialPose };
}
