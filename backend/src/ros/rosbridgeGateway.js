/** One rosbridge connection for robot commands and status topics. */
import { StartMappingRequestSchema } from '@robot-hmi/contracts/mapping';
import { CMD_IN_TOPIC, CMD_IN_ROS_TYPE, buildCmdInMessage, toRosCmdIn } from '@robot-hmi/contracts/cmdIn';
import { LIFT_TOPIC, LIFT_ROS_TYPE, LiftStatusSchema } from '@robot-hmi/contracts/control';
import { createCmdInService } from '../services/cmdInService.js';
import { createRosStatusService } from '../services/rosStatusService.js';
import { createRosbridgeClient } from './rosbridgeClient.js';
import { loadRosStatusSpec } from './rosStatusSpec.js';

export const MAP_NAME_TOPIC = '/map_name';
export const MAP_NAME_ROS_TYPE = 'std_msgs/msg/String';
export const SELECTED_MAP_TOPIC = '/selected_map';
export const SELECTED_MAP_ROS_TYPE = 'std_msgs/msg/String';

export function createRosbridgeCommandGateway({ client, onReconnect = null }) {
    let disposed = false;
    client.advertise(CMD_IN_TOPIC, {
        type: CMD_IN_ROS_TYPE,
        onReconnect: () => {
            if (disposed) return null;
            onReconnect?.();
            return buildCmdInMessage({ mode: 'STOP' });
        },
    });
    client.advertise(MAP_NAME_TOPIC, { type: MAP_NAME_ROS_TYPE });
    client.advertise(SELECTED_MAP_TOPIC, { type: SELECTED_MAP_ROS_TYPE });
    // Không latch/replay: chỉ phát khi người vận hành bấm nút.
    client.advertise(LIFT_TOPIC, { type: LIFT_ROS_TYPE });
    return {
        publishLift(status) {
            if (disposed) return false;
            return client.publish(LIFT_TOPIC, { data: LiftStatusSchema.parse(status) });
        },
        publishCmdIn(message) {
            if (disposed) return false;
            return client.publish(CMD_IN_TOPIC, toRosCmdIn(message));
        },
        publishMapName(name) {
            if (disposed) return false;
            const checked = StartMappingRequestSchema.shape.name.parse(name);
            return client.publish(MAP_NAME_TOPIC, { data: checked });
        },
        publishSelectedMap(name) {
            if (disposed) return false;
            if (typeof name !== 'string' || !name.trim() || name.length > 1024 ||
                name.includes('\0') || name.startsWith('/') || name.includes('\\')) {
                throw new TypeError('INVALID_SELECTED_MAP_NAME');
            }
            return client.publish(SELECTED_MAP_TOPIC, { data: name });
        },
        dispose() { disposed = true; },
    };
}

export function createRosbridgeGateway({
    url, rosStatusSpecPath, sharedRobotState, logger, mapFrameId = () => null,
}) {
    const statusSpec = url ? loadRosStatusSpec(rosStatusSpecPath) : null;
    const client = statusSpec ? createRosbridgeClient({
        url, reconnectMs: statusSpec.bridge.reconnect_ms, logger,
    }) : null;
    let cmdInService = null;
    const commands = client ? createRosbridgeCommandGateway({
        client, onReconnect: () => cmdInService?.resetForConnection(),
    }) : null;
    cmdInService = createCmdInService({
        publishers: commands ? [{ publish: message => commands.publishCmdIn(message) }] : [],
        logger,
        getSafetyState: () => {
            const state = sharedRobotState.getSnapshot();
            const bridgeConnected = client?.isConnected() === true;
            return { ...state, bridgeConnected, rosConnected: state.rosConnected && bridgeConnected };
        },
    });
    const unsubscribe = sharedRobotState.subscribe(state => cmdInService.onRobotState(state));
    const rosStatusService = client ? createRosStatusService({
        sharedRobotState, spec: statusSpec, client, logger, mapFrameId, ownsClient: false,
    }) : null;
    const slamCommand = {
        isReady: () => client?.isConnected() === true,
        publishStart(name) {
            if (!client?.isConnected() || !commands) return false;
            const epoch = client.getConnectionEpoch();
            if (!commands.publishMapName(name) || !client.isConnected() ||
                client.getConnectionEpoch() !== epoch) return false;
            if (!cmdInService.setMode('SLAM')) return false;
            return client.isConnected() && client.getConnectionEpoch() === epoch;
        },
        stop: () => cmdInService.emergencyStop(),
    };
    return {
        cmdInService, rosStatusService, slamCommand,
        publishSelectedMap: name => commands?.publishSelectedMap(name) === true,
        publishLift: status => commands?.publishLift(status) === true,
        hasClient: Boolean(client),
        isConnected: () => client?.isConnected() === true,
        getConnectionEpoch: () => client?.getConnectionEpoch() ?? 0,
        start() {
            if (!client) return;
            client.start();
            rosStatusService.start();
        },
        dispose() {
            rosStatusService?.dispose();
            unsubscribe();
            cmdInService.dispose();
            commands?.dispose();
            client?.dispose();
        },
    };
}
