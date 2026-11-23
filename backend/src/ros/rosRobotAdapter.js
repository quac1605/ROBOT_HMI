import { randomUUID } from 'node:crypto';
import { isZero } from '@robot-hmi/control-domain/controlPolicy';

/** Commands go to /cmd_in; observations come only from /odom.twist.twist. */
export function createRosRobotAdapter({ rosStatusService, cmdInService, isConnected }) {
    const instanceId = randomUUID();
    let commandRevision = 0;
    let desired = { linearX: 0, angularZ: 0 };
    let sample = null;
    const listeners = new Set();
    const epoch = observation => `${instanceId}:${observation.connectionEpoch}`;
    const unsubscribe = rosStatusService.subscribeMotion(observation => {
        sample = {
            ...observation,
            sourceEpoch: epoch(observation),
            // Local receive ordering only. This is NOT an ACK from the robot.
            commandRevisionAtReceipt: commandRevision,
        };
        for (const listener of listeners) {
            try { listener(structuredClone(sample)); } catch { /* Isolate subscribers. */ }
        }
    });

    function latest() {
        const current = rosStatusService.getMotionObservation();
        if (!isConnected() || !current || !sample ||
            sample.sourceEpoch !== epoch(current) ||
            sample.sourceSequence !== current.sourceSequence) return null;
        return structuredClone(sample);
    }

    function writeCommand(velocity) {
        if (!Number.isFinite(velocity?.linearX) || !Number.isFinite(velocity?.angularZ)) {
            throw Object.assign(new Error('INVALID_VELOCITY'), { code: 'INVALID_VELOCITY' });
        }
        const delivered = cmdInService.onMotionCommand({ origin: 'teleop', velocity });
        desired = { ...velocity };
        commandRevision++;
        // A zero command may remain unconfirmed while disconnected. Never
        // report a moving command as accepted if it did not reach the bridge.
        if (!delivered && !isZero(velocity)) {
            throw Object.assign(new Error('ROS_UNAVAILABLE'), { code: 'ROS_UNAVAILABLE' });
        }
        return commandRevision;
    }

    return {
        latest,
        cursor() {
            const current = rosStatusService.getMotionCursor();
            return { sourceEpoch: epoch(current), sourceSequence: current.sourceSequence };
        },
        getCommand() {
            return { sourceEpoch: epoch(rosStatusService.getMotionCursor()),
                commandRevision, velocity: { ...desired } };
        },
        writeCommand,
        ensureStopped: () => writeCommand({ linearX: 0, angularZ: 0 }),
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        dispose() { unsubscribe(); listeners.clear(); sample = null; },
    };
}
