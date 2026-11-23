import { unsupportedRosOperation } from '../ros/unsupportedRosOperation.js';

// Robot map selection is handled by selectedMapService (/selected_map + /map evidence).
export function createMapActivationService() {
    return { activateMap: unsupportedRosOperation, stopForControl() {} };
}
