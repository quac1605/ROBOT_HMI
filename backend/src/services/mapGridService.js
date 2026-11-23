import { unsupportedRosOperation } from '../ros/unsupportedRosOperation.js';

// Live /map is served by rosMapService. The old JSON catalog cannot prove
// robot provenance and is not exposed by the ROS-only application.
export function createMapGridService({ registry }) {
    return {
        listMaps: unsupportedRosOperation,
        getMap: unsupportedRosOperation,
        getMapGrid: unsupportedRosOperation,
        subscribeClient(record) {
            registry.revoke(record.connectionId, 'Use /api/ros-map');
        },
        unsubscribeClient() {},
        dispose() {},
    };
}
