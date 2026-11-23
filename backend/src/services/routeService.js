import { unsupportedRosOperation } from '../ros/unsupportedRosOperation.js';

// No planner/action feedback has been connected. Never fabricate a path.
export function createRouteService() {
    return {
        previewRoute: unsupportedRosOperation,
        saveRoute: unsupportedRosOperation,
        listRoutes: unsupportedRosOperation,
    };
}
