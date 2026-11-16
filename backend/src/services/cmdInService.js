/** Build and publish accepted /cmd_in commands. Each rosbridge connection begins with STOP. */
import {
    CmdInModeSchema, PlanarPoseSchema, PoseStampedSchema, SetTargetRequestSchema,
    buildCmdInMessage, poseToPoseStamped,
} from '@robot-hmi/contracts/cmdIn';
import { ZERO } from '@robot-hmi/control-domain/controlPolicy';

const conflict = code => Object.assign(new Error(code), { code, status: 409 });

export function createCmdInService({
    publishers = [], logger = null, now = () => Date.now(), getSafetyState = () => null,
} = {}) {
    let mode = 'STOP';
    let target = [];
    let originalPlanar = null;
    let originalPosition = null;
    let mappingActive = false;
    let navigationActive = false;
    // AUTO can start localization before /odom exists. Only a deliberate pose
    // selection may send its follow-up original_poss through that gap.
    let autoPoseSelectionPending = false;
    let disposed = false;

    function publish(velocity = ZERO) {
        if (disposed) return false;
        const message = buildCmdInMessage({ mode, velocity, target, originalPosition });
        let delivered = false;
        for (const publisher of publishers) {
            try { if (publisher.publish(message) !== false) delivered = true; }
            catch (error) { logger?.warn?.({ err: error }, 'cmd_in publish failed'); }
        }
        return delivered;
    }

    function setMode(nextMode) {
        CmdInModeSchema.parse(nextMode);
        const previous = { mode, target, autoPoseSelectionPending };
        mode = nextMode;
        autoPoseSelectionPending = false;
        if (nextMode !== 'AUTO') target = [];
        const delivered = publish(ZERO);
        // A failed SLAM bootstrap must not leave an unsent drive mode selected.
        if (!delivered && nextMode === 'SLAM') {
            mode = previous.mode;
            target = previous.target;
            autoPoseSelectionPending = previous.autoPoseSelectionPending;
        }
        return delivered;
    }

    function assertAutoReady({ allowPoseSelectionWithoutOdom = false } = {}) {
        const state = getSafetyState();
        if (state?.activeMappingSessionId) throw conflict('MAPPING_ACTIVE_OR_UNKNOWN');
        if (state?.activeMissionId) throw conflict('MISSION_ACTIVE_OR_UNKNOWN');
        if (allowPoseSelectionWithoutOdom) {
            if (state?.bridgeConnected !== true) throw conflict('ROS_UNAVAILABLE');
        } else if (state?.rosConnected !== true) throw conflict('ROS_UNAVAILABLE');
        if (state.mode !== 'idle') throw conflict('MODE_NOT_ALLOWED');
    }

    function beginAutoPoseSelection() {
        if (disposed) throw conflict('SERVICE_DISPOSED');
        if (navigationActive || mappingActive) throw conflict('ORIGINAL_POSITION_DURING_MISSION');
        assertAutoReady({ allowPoseSelectionWithoutOdom: true });
        const previous = { mode, target, originalPosition, originalPlanar, autoPoseSelectionPending };
        // An earlier target or pose belongs to the previous navigation intent.
        // The robot receives AUTO with zero velocity and an empty pose marker.
        mode = 'AUTO';
        target = [];
        originalPosition = null;
        originalPlanar = null;
        autoPoseSelectionPending = true;
        if (!publish(ZERO)) {
            ({ mode, target, originalPosition, originalPlanar, autoPoseSelectionPending } = previous);
            throw conflict('ROS_UNAVAILABLE');
        }
        return null;
    }

    function prepareMapSelection() {
        if (disposed) throw conflict('SERVICE_DISPOSED');
        if (navigationActive || mappingActive) throw conflict('MODE_NOT_ALLOWED');
        const previous = { mode, target, originalPosition, originalPlanar, autoPoseSelectionPending };
        // A target or initial pose from the previous map must never be carried
        // into the next AUTO request. Stop the previous intent first.
        mode = 'STOP';
        target = [];
        originalPosition = null;
        originalPlanar = null;
        autoPoseSelectionPending = false;
        if (!publish(ZERO)) {
            ({ mode, target, originalPosition, originalPlanar, autoPoseSelectionPending } = previous);
            return false;
        }
        return true;
    }

    function setTarget(raw) {
        if (disposed) throw conflict('SERVICE_DISPOSED');
        if (navigationActive || mappingActive) throw conflict('TARGET_DURING_MISSION');
        assertAutoReady();
        const stamp = now();
        const nextTarget = Array.isArray(raw) && raw.length > 0 && raw.every(pose => pose?.header)
            ? raw.map(pose => PoseStampedSchema.parse(pose))
            : SetTargetRequestSchema.parse({ target: raw }).target.map(pose => poseToPoseStamped(pose, { stamp }));
        const previous = { mode, target };
        target = nextTarget;
        mode = 'AUTO';
        if (!publish(ZERO)) {
            mode = previous.mode;
            target = previous.target;
            throw conflict('ROS_UNAVAILABLE');
        }
        autoPoseSelectionPending = false;
        return structuredClone(target);
    }

    function setOriginalPose(raw) {
        if (disposed) throw conflict('SERVICE_DISPOSED');
        if (navigationActive || mappingActive) throw conflict('ORIGINAL_POSITION_DURING_MISSION');
        assertAutoReady({ allowPoseSelectionWithoutOdom: autoPoseSelectionPending });
        let nextPosition, nextPlanar;
        if (raw?.header) {
            nextPosition = PoseStampedSchema.parse(raw);
            const q = nextPosition.pose.orientation;
            nextPlanar = { x: nextPosition.pose.position.x, y: nextPosition.pose.position.y,
                theta: 2 * Math.atan2(q.z, q.w) };
        } else {
            nextPlanar = PlanarPoseSchema.parse(raw);
            nextPosition = poseToPoseStamped(nextPlanar, { stamp: now() });
        }
        const previous = { mode, originalPosition, originalPlanar };
        originalPlanar = nextPlanar;
        originalPosition = nextPosition;
        mode = 'AUTO';
        if (!publish(ZERO)) {
            mode = previous.mode;
            originalPosition = previous.originalPosition;
            originalPlanar = previous.originalPlanar;
            throw conflict('ROS_UNAVAILABLE');
        }
        autoPoseSelectionPending = false;
        return { ...originalPlanar };
    }

    return {
        setMode,
        beginAutoPoseSelection,
        prepareMapSelection,
        setTarget,
        getTarget: () => structuredClone(target),
        setOriginalPose,
        setOriginalPosition: setOriginalPose,
        getOriginalPosition: () => (originalPlanar ? { ...originalPlanar } : null),
        getMode: () => mode,
        // Kết nối ROS mới không được kế thừa AUTO target hoặc vận tốc cũ.
        // originalPosition giữ lại cho UI; người dùng phải gửi lại target/mode.
        resetForConnection() {
            mode = 'STOP';
            target = [];
            autoPoseSelectionPending = false;
        },
        onMotionCommand({ origin, velocity = ZERO, poses }) {
            if (origin === 'mission') {
                if (Array.isArray(poses) && poses.length) {
                    const stamp = now();
                    target = poses.map(pose => poseToPoseStamped(
                        { x: pose.x, y: pose.y, theta: pose.yaw }, { stamp }));
                    mode = 'AUTO';
                    autoPoseSelectionPending = false;
                    publish(ZERO);
                }
            } else if (origin === 'teleop') {
                // Only an accepted lease or mapping session may have selected a drive mode.
                if (mode === 'MANUAL' || mode === 'SLAM') publish(velocity);
                else publish(ZERO);
            } else if (origin === 'cancel') {
                setMode('STOP');
            } else if (origin === 'stop') {
                // Kết thúc mission mô phỏng không phải phản hồi hoàn thành từ robot.
                // Không phát lại AUTO target cũ hay STOP ngoài ý định người dùng.
                if (mode === 'MANUAL' || mode === 'SLAM') publish(ZERO);
            }
        },
        onRobotState(state) {
            navigationActive = Boolean(state?.activeMissionId) || state?.mode === 'navigating';
            const active = state?.mode === 'mapping';
            if (active && !mappingActive) {
                mappingActive = true;
                if (mode !== 'SLAM') setMode('SLAM');
            } else if (!active && mappingActive) {
                mappingActive = false;
                setMode('STOP');
            }
        },
        emergencyStop: () => setMode('STOP'),
        // Compatibility for the control authority hook.
        selectMode: setMode,
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const publisher of publishers) {
                try { publisher.dispose?.(); } catch { /* isolate publisher */ }
            }
        },
    };
}
