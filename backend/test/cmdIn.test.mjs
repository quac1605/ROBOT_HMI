import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { WebSocketServer } from 'ws';
import express from 'express';
import {
    CmdInMessageSchema, buildCmdInMessage, poseToPoseStamped, yawToQuaternion,
    toRosCmdIn, EMPTY_ORIGINAL_POSE,
} from '@robot-hmi/contracts/cmdIn';
import { createMotionAdmissionGate } from '@robot-hmi/control-domain/motionAdmissionGate';
import { createControlAuthority } from '@robot-hmi/control-domain/controlAuthority';
import { createCmdInService } from '../src/services/cmdInService.js';
import { createMockRosAdapter } from '../src/ros/mockRosAdapter.js';
import { createRosbridgeCommandGateway } from '../src/ros/rosbridgeGateway.js';
import { createRosbridgeClient } from '../src/ros/rosbridgeClient.js';
import { createRobotRuntime } from '../src/runtime.js';
import { createNavigationRouter } from '../src/routes/navigationRouter.js';
import { createFakeRegistry, waitFor } from './helpers/rosStatusFixtures.mjs';

const ZERO = { linearX: 0, angularZ: 0 };
const NOW = 1_761_000_000_123;
const packet = (mode, v_m = 0, v_rad = 0, target = [], original_poss = EMPTY_ORIGINAL_POSE) => ({
    target, mode, joystick: { v_m, v_rad }, original_poss,
});
const poses = [{ frameId: 'map', x: 1, y: 2, yaw: Math.PI / 2 }, { frameId: 'map', x: -0.5, y: 3, yaw: 0 }];
const stamped = points => points.map(p => poseToPoseStamped({ x: p.x, y: p.y, theta: p.yaw }, { stamp: NOW }));
function fixture() {
    const sent = [];
    const service = createCmdInService({
        publishers: [{ publish: message => sent.push(structuredClone(message)) }], now: () => NOW,
        getSafetyState: () => ({ mode: 'idle', rosConnected: true, bridgeConnected: true }),
    });
    return { service, sent };
}

test('ROS contract: four uppercase modes, exact fields and quaternion', () => {
    for (const mode of ['MANUAL', 'AUTO', 'STOP', 'SLAM']) {
        assert.deepEqual(toRosCmdIn(buildCmdInMessage({ mode, velocity: ZERO })), packet(mode));
    }
    assert.throws(() => buildCmdInMessage({ mode: 'manual', velocity: ZERO }));
    assert.throws(() => toRosCmdIn({ ...packet('STOP'), has_original_position: false }));
    assert.throws(() => buildCmdInMessage({ mode: 'STOP', velocity: { linearX: 0.1, angularZ: 0 } }));
    assert.throws(() => buildCmdInMessage({ mode: 'MANUAL', velocity: ZERO, target: stamped(poses) }));
    const pose = poseToPoseStamped({ x: 1.5, y: -2, theta: Math.PI / 2 }, { stamp: NOW });
    assert.equal(pose.header.frame_id, 'map');
    assert.deepEqual(pose.header.stamp, { sec: 1_761_000_000, nanosec: 123_000_000 });
    assert.deepEqual(pose.pose.position, { x: 1.5, y: -2, z: 0 });
    assert.deepEqual(pose.pose.orientation, yawToQuaternion(Math.PI / 2));
    assert.deepEqual(EMPTY_ORIGINAL_POSE.header.stamp, { sec: 0, nanosec: 0 });
});

test('SLAM begins with zero, carries joystick velocity, then STOP', () => {
    const { service, sent } = fixture();
    assert.deepEqual(sent, []);
    service.onRobotState({ mode: 'mapping' });
    service.onMotionCommand({ origin: 'teleop', velocity: { linearX: 0.3, angularZ: -0.2 } });
    service.onMotionCommand({ origin: 'teleop', velocity: ZERO });
    service.onRobotState({ mode: 'idle' });
    assert.deepEqual(sent, [packet('SLAM'), packet('SLAM', 0.3, -0.2), packet('SLAM'), packet('STOP')]);
});

test('MANUAL switch drives, release is zero, explicit release returns AUTO', () => {
    const { service, sent } = fixture();
    service.setMode('MANUAL');
    service.onMotionCommand({ origin: 'teleop', velocity: { linearX: 0.2, angularZ: 0.1 } });
    service.onMotionCommand({ origin: 'teleop', velocity: ZERO });
    service.setMode('AUTO');
    service.onMotionCommand({ origin: 'teleop', velocity: { linearX: 0.2, angularZ: 0 } });
    assert.deepEqual(sent, [packet('MANUAL'), packet('MANUAL', 0.2, 0.1), packet('MANUAL'), packet('AUTO'), packet('AUTO')]);
});

test('AUTO immediately publishes original_poss and target; STOP clears targets and velocity', () => {
    const { service, sent } = fixture();
    assert.equal(service.getOriginalPosition(), null);
    assert.throws(() => service.setOriginalPose({ x: 1, y: 2 }));
    const original = { x: 0.5, y: -1, theta: 0.25 };
    assert.deepEqual(service.setOriginalPose(original), original);
    const originalStamped = poseToPoseStamped(original, { stamp: NOW });
    assert.deepEqual(sent.at(-1), packet('AUTO', 0, 0, [], originalStamped));
    assert.deepEqual(service.setTarget([{ x: 1, y: 2, theta: Math.PI / 2 }]), stamped(poses.slice(0, 1)));
    assert.deepEqual(sent.at(-1), packet('AUTO', 0, 0, stamped(poses.slice(0, 1)), originalStamped));
    assert.deepEqual(service.setTarget(stamped(poses)), stamped(poses));
    assert.deepEqual(sent.at(-1).target, stamped(poses));
    service.onMotionCommand({ origin: 'mission', poses });
    assert.deepEqual(sent.at(-1), packet('AUTO', 0, 0, stamped(poses), originalStamped));
    service.emergencyStop();
    assert.deepEqual(sent.at(-1), packet('STOP', 0, 0, [], originalStamped));
    service.onMotionCommand({ origin: 'teleop', velocity: { linearX: 1, angularZ: 1 } });
    assert.deepEqual(sent.at(-1), packet('STOP', 0, 0, [], originalStamped));
    for (const message of sent) CmdInMessageSchema.parse(message);
});

test('choosing a new map stops and clears the previous target and initial pose', () => {
    const { service, sent } = fixture();
    service.setOriginalPose({ x: 1, y: 2, theta: 0.5 });
    service.setTarget([{ x: 8, y: 9, theta: 0 }]);
    assert.equal(service.prepareMapSelection(), true);
    assert.deepEqual(sent.at(-1), packet('STOP'));
    assert.deepEqual(service.getTarget(), []);
    assert.equal(service.getOriginalPosition(), null);
    assert.equal(service.getMode(), 'STOP');
});

test('target and original pose cannot change during mission', () => {
    const { service } = fixture();
    service.onRobotState({ mode: 'navigating', activeMissionId: 'mission-1' });
    assert.throws(() => service.setTarget([{ x: 1, y: 2, theta: 0 }]), error => error.code === 'TARGET_DURING_MISSION');
    assert.throws(() => service.setOriginalPose({ x: 1, y: 2, theta: 0 }), error => error.code === 'ORIGINAL_POSITION_DURING_MISSION');
});

test('AUTO requires ROS but does not depend on HMI E-stop or inhibit flags', () => {
    const sent = [];
    let state = { mode: 'idle', rosConnected: false };
    const service = createCmdInService({ publishers: [{ publish: message => sent.push(message) }],
        getSafetyState: () => state });
    assert.throws(() => service.setTarget([{ x: 1, y: 2, theta: 0 }]),
        error => error.code === 'ROS_UNAVAILABLE');
    assert.throws(() => service.setOriginalPose({ x: 0, y: 0, theta: 0 }),
        error => error.code === 'ROS_UNAVAILABLE');
    assert.deepEqual(sent, []);
    assert.equal(service.getMode(), 'STOP');
    state = { mode: 'idle', rosConnected: true, physicalEstopActive: null, motionInhibited: true };
    service.setTarget([{ x: 1, y: 2, theta: 0 }]);
    assert.equal(sent.at(-1).mode, 'AUTO');
    state = { mode: 'teleop', rosConnected: true };
    assert.throws(() => service.setTarget([{ x: 3, y: 4, theta: 0 }]),
        error => error.code === 'MODE_NOT_ALLOWED');
});

test('AUTO API rejects disconnected rosbridge without retaining an unsent target or pose', () => {
    const service = createCmdInService({
        publishers: [{ publish: () => false }],
        getSafetyState: () => ({ mode: 'idle', rosConnected: true }),
    });
    assert.throws(() => service.setTarget([{ x: 1, y: 2, theta: 0 }]),
        error => error.code === 'ROS_UNAVAILABLE');
    assert.deepEqual(service.getTarget(), []);
    assert.equal(service.getMode(), 'STOP');
    assert.throws(() => service.setOriginalPose({ x: 0, y: 0, theta: 0 }),
        error => error.code === 'ROS_UNAVAILABLE');
    assert.equal(service.getOriginalPosition(), null);
});

test('prepare AUTO publishes empty selection before /odom; selected pose follows, but target still waits for /odom', () => {
    const sent = [];
    let state = { mode: 'idle', rosConnected: true, bridgeConnected: true };
    const service = createCmdInService({
        publishers: [{ publish: message => { sent.push(structuredClone(message)); return true; } }],
        now: () => NOW, getSafetyState: () => state,
    });
    service.setOriginalPose({ x: 5, y: 6, theta: 0.5 });
    service.setTarget([{ x: 8, y: 9, theta: 0 }]);
    state = { ...state, rosConnected: false };
    assert.equal(service.beginAutoPoseSelection(), null);
    assert.deepEqual(sent.at(-1), packet('AUTO'));
    assert.deepEqual(service.getTarget(), []);
    assert.equal(service.getOriginalPosition(), null);
    const selected = { x: 1.25, y: -2, theta: 0.75 };
    assert.deepEqual(service.setOriginalPose(selected), selected);
    assert.deepEqual(sent.at(-1), packet('AUTO', 0, 0, [], poseToPoseStamped(selected, { stamp: NOW })));
    assert.throws(() => service.setTarget([{ x: 2, y: 3, theta: 0 }]),
        error => error.code === 'ROS_UNAVAILABLE');
    state = { ...state, rosConnected: true };
    service.setTarget([{ x: 2, y: 3, theta: 0 }]);
    state = { ...state, rosConnected: false };
    assert.throws(() => service.setOriginalPose(selected), error => error.code === 'ROS_UNAVAILABLE');
    service.emergencyStop();
    assert.throws(() => service.setOriginalPose(selected), error => error.code === 'ROS_UNAVAILABLE');
    service.dispose();
});

test('prepare AUTO rejects active jobs and rolls back cached command if rosbridge send fails', () => {
    const sent = [];
    let state = { mode: 'idle', rosConnected: true, bridgeConnected: true };
    let delivery = true;
    const service = createCmdInService({
        publishers: [{ publish: message => { if (delivery) sent.push(structuredClone(message)); return delivery; } }],
        now: () => NOW, getSafetyState: () => state,
    });
    const oldPose = { x: 4, y: 5, theta: 0.1 };
    service.setOriginalPose(oldPose);
    service.setTarget([{ x: 6, y: 7, theta: 0 }]);
    service.onRobotState({ mode: 'navigating', activeMissionId: 'mission-1' });
    assert.throws(() => service.beginAutoPoseSelection(), error => error.code === 'ORIGINAL_POSITION_DURING_MISSION');
    service.onRobotState({ mode: 'idle', activeMissionId: null });
    service.onRobotState({ mode: 'mapping' });
    assert.throws(() => service.beginAutoPoseSelection(), error => error.code === 'ORIGINAL_POSITION_DURING_MISSION');
    service.onRobotState({ mode: 'idle' });
    service.setTarget([{ x: 6, y: 7, theta: 0 }]);
    const oldTarget = service.getTarget();
    state = { ...state, activeMappingSessionId: 'reserved-map' };
    assert.throws(() => service.beginAutoPoseSelection(), error => error.code === 'MAPPING_ACTIVE_OR_UNKNOWN');
    state = { ...state, activeMappingSessionId: null, activeMissionId: 'reserved-mission' };
    assert.throws(() => service.beginAutoPoseSelection(), error => error.code === 'MISSION_ACTIVE_OR_UNKNOWN');
    state = { ...state, activeMissionId: null };
    state = { ...state, bridgeConnected: false, rosConnected: false };
    assert.throws(() => service.beginAutoPoseSelection(), error => error.code === 'ROS_UNAVAILABLE');
    state = { ...state, bridgeConnected: true };
    delivery = false;
    assert.throws(() => service.beginAutoPoseSelection(), error => error.code === 'ROS_UNAVAILABLE');
    assert.deepEqual(service.getTarget(), oldTarget);
    assert.deepEqual(service.getOriginalPosition(), oldPose);
    assert.equal(service.getMode(), 'AUTO');
    service.dispose();
});

test('mission cancellation sends STOP', () => {
    const { service, sent } = fixture();
    service.onMotionCommand({ origin: 'mission', poses });
    service.onMotionCommand({ origin: 'cancel' });
    assert.deepEqual(sent, [packet('AUTO', 0, 0, stamped(poses)), packet('STOP')]);
});

test('mock mission progress/completion do not replay target or stop the real robot', () => {
    const { service, sent } = fixture();
    service.onMotionCommand({ origin: 'mission', poses });
    service.onMotionCommand({ origin: 'mission', velocity: { linearX: 0.2, angularZ: 0 } });
    service.onMotionCommand({ origin: 'stop' });
    assert.deepEqual(sent, [packet('AUTO', 0, 0, stamped(poses))]);
});

test('rosbridge reconnection clears active mode and target', () => {
    const { service, sent } = fixture();
    service.onMotionCommand({ origin: 'mission', poses });
    service.resetForConnection();
    assert.equal(service.getMode(), 'STOP');
    assert.deepEqual(service.getTarget(), []);
    service.setMode('AUTO');
    assert.deepEqual(sent.at(-1), packet('AUTO'));
});

test('rosbridge reconnect cancels the odom-free AUTO pose selection window', () => {
    const service = createCmdInService({
        publishers: [{ publish: () => true }],
        getSafetyState: () => ({ mode: 'idle', bridgeConnected: true, rosConnected: false }),
    });
    service.beginAutoPoseSelection();
    service.resetForConnection();
    assert.equal(service.getMode(), 'STOP');
    assert.throws(() => service.setOriginalPose({ x: 1, y: 1, theta: 0 }),
        error => error.code === 'ROS_UNAVAILABLE');
    service.dispose();
});

test('failed SLAM publish restores the pending AUTO pose selection', () => {
    let delivery = true;
    const service = createCmdInService({
        publishers: [{ publish: () => delivery }],
        getSafetyState: () => ({ mode: 'idle', bridgeConnected: true, rosConnected: false }),
    });
    service.beginAutoPoseSelection();
    delivery = false;
    assert.equal(service.setMode('SLAM'), false);
    assert.equal(service.getMode(), 'AUTO');
    delivery = true;
    assert.deepEqual(service.setOriginalPose({ x: 1, y: 2, theta: 0 }), { x: 1, y: 2, theta: 0 });
    service.dispose();
});

test('navigation API publishes selected target and original pose immediately', async t => {
    const { service, sent } = fixture();
    const app = express();
    app.use(express.json());
    app.use('/api', createNavigationRouter({
        lifecycle: { requireAuth: (_req, _res, next) => next(), requireCsrf: (_req, _res, next) => next(),
            assertRequestSessionCurrent: () => {} },
        cmdInService: service,
    }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(async () => { service.dispose(); await new Promise(resolve => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const put = (path, body) => fetch(base + path, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const prepare = await fetch(base + '/api/navigation/original-position/prepare', { method: 'POST' });
    assert.equal(prepare.status, 200);
    assert.deepEqual(await prepare.json(), { originalPosition: null });
    assert.deepEqual(sent.at(-1), packet('AUTO'));
    const pose = await put('/api/navigation/original-position', { original_poss: { x: 0.5, y: -1, theta: 0.25 } });
    assert.equal(pose.status, 200);
    assert.equal((await pose.json()).originalPosition.x, 0.5);
    assert.equal(sent.at(-1).mode, 'AUTO');
    assert.equal(sent.at(-1).original_poss.header.frame_id, 'map');
    const target = await put('/api/navigation/target', { target: [{ x: 1, y: 2, theta: Math.PI / 2 }] });
    assert.equal(target.status, 200);
    assert.equal((await target.json()).target.length, 1);
    assert.equal(sent.at(-1).target.length, 1);
    assert.deepEqual(sent.at(-1).target[0].pose.orientation, yawToQuaternion(Math.PI / 2));
});

test('navigation prepare checks persisted mapping and mission state before publishing', async t => {
    const { service, sent } = fixture();
    let mapping = { session: { mappingSessionId: 'map-1' } };
    let mission = { mission: null };
    const app = express();
    app.use(express.json());
    app.use('/api', createNavigationRouter({
        lifecycle: { requireAuth: (_req, _res, next) => next(), requireCsrf: (_req, _res, next) => next(),
            assertRequestSessionCurrent: () => {} },
        mappingService: { getActiveMappingSession: async () => mapping },
        missionService: { getActiveMission: async () => mission },
        cmdInService: service,
    }));
    app.use((error, _req, res, _next) => res.status(error.status ?? 500).json({ code: error.code }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(async () => { service.dispose(); await new Promise(resolve => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const prepare = () => fetch(base + '/api/navigation/original-position/prepare', { method: 'POST' });
    const mapped = await prepare();
    assert.equal(mapped.status, 409);
    assert.equal((await mapped.json()).code, 'MAPPING_ACTIVE_OR_UNKNOWN');
    assert.deepEqual(sent, []);
    mapping = { session: null };
    mission = { mission: { missionId: 'mission-1' } };
    const missioned = await prepare();
    assert.equal(missioned.status, 409);
    assert.equal((await missioned.json()).code, 'MISSION_ACTIVE_OR_UNKNOWN');
    assert.deepEqual(sent, []);
    mission = { mission: null };
    const allowed = await prepare();
    assert.equal(allowed.status, 200);
    assert.deepEqual(sent.at(-1), packet('AUTO'));
});

test('control authority claim/release switches MANUAL to AUTO after zero command', async t => {
    const { service, sent } = fixture();
    let state = { mode: 'idle', rosConnected: true,
        activeMissionId: null, activeMappingSessionId: null, velocity: ZERO };
    const sharedRobotState = { getSnapshot: () => structuredClone(state),
        update(patch) { state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }; } };
    const adapter = createMockRosAdapter({ setEvery: () => null, clearEvery: () => {},
        onMotionCommand: command => service.onMotionCommand(command) });
    const authority = createControlAuthority({ sharedRobotState,
        telemetry: { getControlState: () => ({ snapshot: sharedRobotState.getSnapshot(), transportStale: false }) },
        motionGate: createMotionAdmissionGate(), motionSource: adapter,
        onStopRequested: request => { if (!request?.keepMode) service.emergencyStop(); },
        onControlClaimed: () => service.setMode('MANUAL'),
        onControlReleased: () => service.setMode('AUTO') });
    t.after(() => { authority.dispose(); adapter.dispose(); service.dispose(); });
    const sessionId = authority.createSession('s1');
    adapter.sample();
    const lease = await authority.acquireControl({ requestId: 'claim' }, sessionId);
    assert.deepEqual(sent[0], packet('MANUAL'));
    await authority.releaseControl({ requestId: 'release', leaseId: lease.leaseId }, sessionId);
    assert.deepEqual(sent.at(-1), packet('AUTO'));
    assert.ok(sent.some(message => message.mode === 'MANUAL' && message.joystick.v_m === 0));
});

test('mapping Stop without feedback opens only zero-velocity SLAM admission', async t => {
    const motionGate = createMotionAdmissionGate();
    let state = { mode: 'mapping', rosConnected: false,
        activeMissionId: null, activeMappingSessionId: 'map-1', velocity: ZERO,
        motionInhibited: false, motionInhibitReason: null };
    const sharedRobotState = {
        getSnapshot: () => structuredClone(state),
        update(patch) { state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }; },
    };
    const adapter = createMockRosAdapter({ sourceHealthy: () => false,
        setEvery: () => null, clearEvery: () => {} });
    const authority = createControlAuthority({ sharedRobotState,
        telemetry: { getControlState: () => ({ snapshot: sharedRobotState.getSnapshot(), transportStale: false }) },
        motionGate, motionSource: adapter });
    t.after(() => { authority.dispose(); adapter.dispose(); });
    const subject = authority.createSession('mapping-stop', { stopOnly: true });
    const accepted = await authority.requestStop({ requestId: 'stop-map-1', keepMode: true }, subject);
    assert.equal(accepted.status, 'accepted');
    assert.equal(sharedRobotState.getSnapshot().motionInhibited, true);
    assert.throws(() => motionGate.enter(), error => error.code === 'MOTION_ADMISSION_BLOCKED');
    assert.equal(authority.allowMappingRestartAfterStop('stop-map-1'), true);
    assert.equal(motionGate.enterMappingStart(), 1);
    assert.throws(() => motionGate.enter(), error => error.code === 'MOTION_ADMISSION_BLOCKED');
    const stopState = (await authority.getControlState(subject)).payload.stop;
    assert.equal(stopState.status, 'accepted');
    assert.equal(stopState.confirmation, null);
});

test('rosbridge publisher starts each connection with STOP and never replays the target', () => {
    const sockets = [];
    const reconnectTimers = [];
    class FakeSocket extends EventEmitter {
        constructor() { super(); this.frames = []; sockets.push(this); }
        send(data) { this.frames.push(JSON.parse(data)); }
        terminate() { this.emit('close'); }
    }
    const client = createRosbridgeClient({ url: 'ws://127.0.0.1:9090', reconnectMs: 1000,
        WebSocketImpl: FakeSocket, setTimer: fn => { reconnectTimers.push(fn); return null; }, clearTimer: () => {} });
    let resets = 0;
    const publisher = createRosbridgeCommandGateway({ client, onReconnect: () => { resets++; } });
    client.start();
    sockets[0].emit('open');
    assert.deepEqual(sockets[0].frames[1].msg, packet('STOP'));
    publisher.publishCmdIn(packet('AUTO', 0, 0, stamped(poses)));
    sockets[0].emit('close');
    reconnectTimers.shift()();
    sockets[1].emit('open');
    assert.deepEqual(sockets[1].frames[1].msg, packet('STOP'));
    assert.equal(resets, 2);
    publisher.dispose();
    client.dispose();
});

test('one rosbridge socket publishes map names on both topics and preserves selected-map text', () => {
    const sockets = [];
    class FakeSocket extends EventEmitter {
        constructor() { super(); this.frames = []; sockets.push(this); }
        send(data) { this.frames.push(JSON.parse(data)); }
        terminate() { this.emit('close'); }
    }
    const client = createRosbridgeClient({ url: 'ws://127.0.0.1:9090',
        WebSocketImpl: FakeSocket, setTimer: () => null, clearTimer: () => {} });
    const gateway = createRosbridgeCommandGateway({ client });
    client.start();
    sockets[0].emit('open');
    assert.deepEqual(sockets[0].frames.find(frame => frame.op === 'advertise' &&
        frame.topic === '/selected_map'), {
        op: 'advertise', id: 'hmi:/selected_map', topic: '/selected_map', type: 'std_msgs/msg/String',
    });
    assert.equal(gateway.publishMapName('Tầng 1'), true);
    assert.equal(gateway.publishCmdIn(buildCmdInMessage({ mode: 'SLAM' })), true);
    assert.equal(gateway.publishSelectedMap('Phòng_B2'), true);
    assert.deepEqual(sockets[0].frames.filter(frame => frame.op === 'publish').map(frame => ({
        topic: frame.topic, msg: frame.msg,
    })), [
        { topic: '/cmd_in', msg: packet('STOP') },
        { topic: '/map_name', msg: { data: 'Tầng 1' } },
        { topic: '/cmd_in', msg: packet('SLAM') },
        { topic: '/selected_map', msg: { data: 'Phòng_B2' } },
    ]);
    gateway.dispose();
    client.dispose();
});

test('runtime uses one rosbridge connection for /map_name, /cmd_in and robot telemetry', async t => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise(resolve => wss.once('listening', resolve));
    const connections = [];
    wss.on('connection', ws => {
        const ops = [];
        connections.push(ops);
        ws.on('message', data => ops.push(JSON.parse(String(data))));
    });
    const runtime = createRobotRuntime({
        pool: { query: async () => { throw new Error('not used'); } },
        config: { ROSBRIDGE_URL: `ws://127.0.0.1:${wss.address().port}` },
        lifecycle: { authBootEpoch: 'test', onRevoke: () => () => {} },
        connectionRegistry: createFakeRegistry(), mapPersistence: { getReadyMap: async () => null }, assetStore: {},
    });
    t.after(async () => { runtime.dispose(); for (const ws of wss.clients) ws.terminate(); await new Promise(resolve => wss.close(resolve)); });
    await waitFor(() => connections[0]?.length >= 8, { label: 'rosbridge subscriptions, advertisements and STOP' });
    assert.deepEqual(connections[0].slice(0, 6).map(op => [op.op, op.topic]).sort(), [
        ['advertise', '/cmd_in'], ['subscribe', '/cmd_vel'], ['subscribe', '/gesture'], ['subscribe', '/odom'],
        ['subscribe', '/tf'], ['subscribe', '/tf_static'],
    ]);
    assert.throws(() => runtime.cmdInService.setTarget([{ x: 1, y: 2, theta: 0 }]),
        error => error.code === 'ROS_UNAVAILABLE');
    assert.deepEqual(connections[0][6].msg, packet('STOP'));
    assert.deepEqual(connections[0].find(op => op.op === 'advertise' && op.topic === '/map_name'), {
        op: 'advertise', id: 'hmi:/map_name', topic: '/map_name', type: 'std_msgs/msg/String',
    });
    assert.equal(runtime.cmdInService.beginAutoPoseSelection(), null);
    const prepared = await waitFor(() => connections[0].find(op => op.op === 'publish' &&
        op.msg.mode === 'AUTO' && op.msg.target.length === 0), { label: 'odom-free AUTO prepare' });
    assert.deepEqual(prepared.msg, packet('AUTO'));
    runtime.cmdInService.setOriginalPose({ x: 0.5, y: -1, theta: 0.25 });
    runtime.sharedRobotState.update({ rosConnected: true });
    runtime.cmdInService.setTarget([{ x: 1, y: 2, theta: 0 }]);
    const published = await waitFor(() => connections[0].find(op => op.op === 'publish' && op.msg.mode === 'AUTO' &&
        op.msg.target.length === 1),
        { label: '/cmd_in AUTO publish' });
    assert.equal(published.msg.target.length, 1);
});
