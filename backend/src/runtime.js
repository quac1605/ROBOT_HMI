/**
 * backend/src/runtime.js
 * 
 * ROBOT RUNTIME & SINGLE AUTHORITY COMPOSITION (M8 / F8.1 - F8.6).
 */
import { createMotionAdmissionGate } from '@robot-hmi/control-domain/motionAdmissionGate';
import { createMappingDriveGate } from '@robot-hmi/control-domain/mappingDriveGate';
import { createControlAuthority } from '@robot-hmi/control-domain/controlAuthority';
import { RobotStateSchema } from '@robot-hmi/contracts/robotState';
import { createRosRobotAdapter } from './ros/rosRobotAdapter.js';
import { createControlSubjectRegistry } from './control/controlSubjectRegistry.js';
import { createRobotStateService } from './services/robotStateService.js';
import { createMapGridService } from './services/mapGridService.js';
import { createJobService } from './services/jobService.js';
import { createMappingService } from './services/mappingService.js';
import { createMapActivationService } from './services/mapActivationService.js';
import { createMissionsRepository } from './repositories/missions.js';
import { createRouteService } from './services/routeService.js';
import { createMissionService } from './services/missionService.js';
import { createCameraService } from './services/cameraService.js';
import { createRosbridgeGateway } from './ros/rosbridgeGateway.js';
import { createRosMapService } from './ros/rosMapService.js';
import { createFilesystemMapCatalog } from './services/filesystemMapCatalog.js';
import { createSelectedMapService } from './services/selectedMapService.js';
import { createLiftService } from './services/liftService.js';
import { createPickupService } from './services/pickupService.js';

function createInitialRobotState() {
    return {
        robotId: 'robot-01',
        mode: 'idle',
        rosConnected: false,
        localization: { status: 'unknown', reason: 'STARTUP_UNINITIALIZED' },
        activeMap: null,
        activeMappingSessionId: null,
        activeMissionId: null,
        motionInhibited: false,
        motionInhibitReason: null,
        pose: null,
        mapPose: null,
        poseSourceUpdateAgeMs: null,
        velocity: null,
        batteryPercent: null,
        physicalEstopActive: null,
        gesture: null,
        receivedAt: new Date().toISOString(),
    };
}

export function createBackendRobotState() {
    let current = createInitialRobotState();
    const listeners = new Set();

    return {
        getSnapshot: () => structuredClone(current),
        update(patch) {
            const next = typeof patch === 'function' ? patch(structuredClone(current)) : patch;
            const candidate = {
                ...current,
                ...next,
                receivedAt: new Date().toISOString(),
            };
            const validated = RobotStateSchema.parse(candidate);
            current = structuredClone(validated);
            for (const l of listeners) {
                try { l(structuredClone(current)); } catch { /* ignore */ }
            }
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

export function createRobotRuntime({
    pool,
    config,
    logger,
    lifecycle,
    connectionRegistry,
    rosStatusSpecPath,
}) {
    const sharedRobotState = createBackendRobotState();
    const motionGate = createMotionAdmissionGate();
    const mappingDriveGate = createMappingDriveGate();

    // Gateway owns the one rosbridge socket and every topic registration.
    let rosMapService = null;
    const gateway = createRosbridgeGateway({
        url: config?.ROSBRIDGE_URL, rosStatusSpecPath, sharedRobotState, logger,
        mapFrameId: () => {
            const metadata = rosMapService?.getMetadata();
            return metadata?.status === 'ready' ? metadata.geometry.frameId : null;
        },
    });
    const { cmdInService, slamCommand, rosStatusService } = gateway;
    const liftService = createLiftService({ publishLift: gateway.publishLift, lifecycle });

    const adapter = createRosRobotAdapter({
        rosStatusService, cmdInService, isConnected: gateway.isConnected,
    });

    const telemetry = {
        getControlState: () => ({
            snapshot: sharedRobotState.getSnapshot(),
            transportStale: !gateway.isConnected(),
        }),
    };

    let missionServiceInstance = null;
    let mapActivationServiceInstance = null;

    const controlAuthority = createControlAuthority({
        sharedRobotState,
        telemetry,
        missionService: {
            stopForControl: () => missionServiceInstance?.stopForControl?.(),
        },
        mapActivationService: {
            stopForControl: () => mapActivationServiceInstance?.stopForControl?.(),
        },
        motionGate,
        motionSource: adapter,
        mappingDriveGate,
        // Chỉ dừng do người dùng chọn mới đổi /cmd_in sang stop; nhả joystick giữ nguyên mode.
        onStopRequested: request => { if (!request?.keepMode) cmdInService.emergencyStop(); },
        // Bật quyền lái là người dùng chọn mode: trang tạo bản đồ là slam, trang điều hướng là manual.
        onControlClaimed: context => cmdInService.setMode(context.kind === 'mapping' ? 'SLAM' : 'MANUAL'),
        onControlReleased: context => { if (context.kind === 'manual') cmdInService.setMode('AUTO'); },
    });
    const mappingStopSubject = controlAuthority.createSession('internal:mapping-stop', {
        stopOnly: true,
    });

    const controlSubjectRegistry = createControlSubjectRegistry(controlAuthority);

    const robotStateService = createRobotStateService({
        sharedRobotState,
        registry: connectionRegistry,
        lifecycle,
    });

    const mapGridService = createMapGridService({ registry: connectionRegistry });
    rosMapService = createRosMapService({
        enabled: config.ROS_MAP_ENABLED === 'true',
        setupPath: config.ROS_MAP_SETUP,
        logger,
    });
    const mapCatalog = createFilesystemMapCatalog({
        catalogRoot: config.MAP_CATALOG_ROOT ?? '/home/vistar/ket_qua_g3/ban_do',
    });
    const selectedMapService = createSelectedMapService({
        catalog: mapCatalog,
        prepare: () => cmdInService.prepareMapSelection(),
        publish: name => gateway.publishSelectedMap(name),
        getObservation: () => ({
            connected: gateway.isConnected(),
            connectionEpoch: gateway.getConnectionEpoch(),
            mapSequence: rosMapService.getObservationSequence(),
            mapContentHash: rosMapService.getContentHash(),
            revision: rosMapService.getMetadata().revision,
            odomSequence: rosStatusService?.getPoseObservationSequence() ?? 0,
        }),
    });

    const pickupService = createPickupService({
        pool, selectedMapService, rosMapService, rosStatusService, sharedRobotState, cmdInService, motionGate,
    });

    const jobService = createJobService({
        pool,
        registry: connectionRegistry,
        lifecycle,
    });

    const mappingService = createMappingService({
        pool,
        motionGate,
        mappingDriveGate,
        sharedRobotState,
        jobService,
        slamCommand,
        requestControlStop: requestId => controlAuthority.requestStop({
            requestId, keepMode: true,
        }, mappingStopSubject),
        getStartObservation: () => ({
            connected: gateway.isConnected(),
            connectionEpoch: gateway.getConnectionEpoch(),
            odomSequence: rosStatusService?.getPoseObservationSequence() ?? 0,
            mapSequence: rosMapService.getObservationSequence(),
            mapRevision: rosMapService.getMetadata().revision ?? null,
        }),
    });

    mapActivationServiceInstance = createMapActivationService();

    const missionsRepo = createMissionsRepository(pool);
    const routeService = createRouteService();

    missionServiceInstance = createMissionService({ missionsRepo });

    const cameraService = createCameraService({
        mode: config.CAMERA_MEDIA_MODE,
        whepBaseUrl: config.CAMERA_WHEP_BASE_URL,
        lifecycle,
    });

    // Gateway đăng ký mọi topic trước khi mở duy nhất một kết nối rosbridge.
    gateway.start();
    rosMapService.start();

    return {
        sharedRobotState,
        motionGate,
        mappingDriveGate,
        adapter,
        controlAuthority,
        controlSubjectRegistry,
        robotStateService,
        mapGridService,
        rosMapService,
        selectedMapService,
        pickupService,
        jobService,
        mappingService,
        mapActivationService: mapActivationServiceInstance,
        missionsRepo,
        routeService,
        missionService: missionServiceInstance,
        cameraService,
        cmdInService,
        liftService,
        rosStatusService,
        dispose() {
            liftService.dispose();
            cameraService.dispose();
            mapGridService.dispose();
            rosMapService.dispose();
            missionServiceInstance.dispose();
            robotStateService.dispose();
            controlSubjectRegistry.dispose();
            controlAuthority.dispose();
            adapter.dispose();
            gateway.dispose();
        },
    };
}
