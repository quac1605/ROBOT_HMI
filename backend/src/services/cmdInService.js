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
        mode = nextMode;
        if (nextMode !== 'AUTO') target = [];
        publish(ZERO);
    }

    function assertAutoReady() {
        const state = getSafetyState();
        if (state?.rosConnected !== true) throw conflict('ROS_UNAVAILABLE');
        if (state.mode !== 'idle') throw conflict('MODE_NOT_ALLOWED');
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
        return structuredClone(target);
    }

    function setOriginalPose(raw) {
        if (disposed) throw conflict('SERVICE_DISPOSED');
        if (navigationActive || mappingActive) throw conflict('ORIGINAL_POSITION_DURING_MISSION');
        assertAutoReady();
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
        return { ...originalPlanar };
    }

    return {
        setMode,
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
        },
        onMotionCommand({ origin, velocity = ZERO, poses }) {
            if (origin === 'mission') {
                if (Array.isArray(poses) && poses.length) {
                    const stamp = now();
                    target = poses.map(pose => poseToPoseStamped(
                        { x: pose.x, y: pose.y, theta: pose.yaw }, { stamp }));
                    mode = 'AUTO';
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
                setMode('SLAM');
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
