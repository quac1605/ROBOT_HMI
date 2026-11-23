import { unsupportedRosOperation } from '../ros/unsupportedRosOperation.js';

// AUTO targets are dispatched by cmdInService. A dispatch does not establish
// mission progress or success; those require a robot feedback contract.
export function createMissionService({ missionsRepo }) {
    return {
        createMission: unsupportedRosOperation,
        cancelMission: unsupportedRosOperation,
        getMission: unsupportedRosOperation,
        async getActiveMission() {
            // Keep durable, unresolved legacy operations visible to admission guards.
            return { mission: await missionsRepo.getActiveMission() };
        },
        stopForControl() {},
        dispose() {},
    };
}
