/**
 * backend/src/routes/navigationRouter.js
 * 
 * HTTP ROUTER CHO ROUTES & MISSIONS (M8 / F8.5).
 */
import express from 'express';
import { z } from 'zod';
import {
    PreviewRouteResponseSchema,
    SaveRouteResponseSchema,
    ListRoutesResponseSchema,
    CreateMissionResponseSchema,
    GetActiveMissionResponseSchema,
    GetMissionResponseSchema,
    CancelMissionResponseSchema,
} from '@robot-hmi/contracts/mission';
import {
    OriginalPositionResponseSchema, SetOriginalPositionRequestSchema,
    SetTargetRequestSchema, TargetResponseSchema,
    PickupScopeSchema, PickupListSchema, CreatePickupSchema, PickupPositionSchema,
    PickupReferenceSchema, DeletedPickupSchema,
} from '@robot-hmi/contracts/cmdIn';

export function createNavigationRouter({
    lifecycle,
    routeService,
    missionService,
    mappingService = null,
    cmdInService = null,
    selectedMapService = null,
    pickupService = null,
}) {
    const router = express.Router();

    async function assertNoActiveRobotJob(req) {
        // DB state survives backend restart, while cmdInService's in-memory
        // mapping/mission flags do not. Check both before publishing AUTO.
        const [mapping, mission] = await Promise.all([
            mappingService?.getActiveMappingSession?.(),
            missionService?.getActiveMission?.(),
        ]);
        lifecycle.assertRequestSessionCurrent(req);
        if (mapping?.session) throw Object.assign(new Error('MAPPING_ACTIVE_OR_UNKNOWN'),
            { code: 'MAPPING_ACTIVE_OR_UNKNOWN', status: 409 });
        if (mission?.mission) throw Object.assign(new Error('MISSION_ACTIVE_OR_UNKNOWN'),
            { code: 'MISSION_ACTIVE_OR_UNKNOWN', status: 409 });
    }

    if (selectedMapService) {
        router.get('/navigation/maps', lifecycle.requireAuth, async (req, res, next) => {
            try {
                lifecycle.assertRequestSessionCurrent(req);
                res.setHeader('Cache-Control', 'no-store');
                res.status(200).json(await selectedMapService.listMaps());
            } catch (err) { next(err); }
        });

        router.post('/navigation/maps/select', lifecycle.requireAuth, lifecycle.requireCsrf,
            async (req, res, next) => {
                try {
                    lifecycle.assertRequestSessionCurrent(req);
                    const { mapId } = z.object({ mapId: z.string().min(1).max(1024) }).strict().parse(req.body);
                    await assertNoActiveRobotJob(req);
                    const result = await selectedMapService.select(mapId,
                        () => lifecycle.assertRequestSessionCurrent(req));
                    lifecycle.assertRequestSessionCurrent(req);
                    res.status(200).json(result);
                } catch (err) {
                    if (err.name === 'ZodError') Object.assign(err, { status: 400, code: 'VALIDATION_ERROR' });
                    next(err);
                }
            });

        router.delete('/navigation/maps', lifecycle.requireAuth, lifecycle.requireCsrf,
            async (req, res, next) => {
                try {
                    lifecycle.assertRequestSessionCurrent(req);
                    const { mapId } = z.object({ mapId: z.string().min(1).max(1024) }).strict().parse(req.body);
                    await assertNoActiveRobotJob(req);
                    const result = await selectedMapService.deleteMap(mapId,
                        () => lifecycle.assertRequestSessionCurrent(req));
                    res.status(200).json(result);
                } catch (err) {
                    if (err.name === 'ZodError') Object.assign(err, { status: 400, code: 'VALIDATION_ERROR' });
                    next(err);
                }
            });

        router.get('/navigation/maps/selection/:selectionId', lifecycle.requireAuth, (req, res, next) => {
            try {
                lifecycle.assertRequestSessionCurrent(req);
                res.setHeader('Cache-Control', 'no-store');
                res.status(200).json(selectedMapService.getSelection(req.params.selectionId));
            } catch (err) { next(err); }
        });
    }

    if (pickupService) {
        function pickupHandler(operation, input, output, status = 200) {
            return async (req, res, next) => {
                try {
                    const assertCurrent = () => lifecycle.assertRequestSessionCurrent(req);
                    assertCurrent();
                    const dto = input.parse(req.method === 'GET' ? req.query : req.body);
                    const result = await operation(dto, assertCurrent);
                    assertCurrent();
                    res.setHeader('Cache-Control', 'no-store');
                    res.status(status).json(output.parse(result));
                } catch (err) {
                    if (err.name === 'ZodError') Object.assign(err, { status: 400, code: 'VALIDATION_ERROR' });
                    next(err);
                }
            };
        }
        router.get('/navigation/pickups', lifecycle.requireAuth,
            pickupHandler(pickupService.list, PickupScopeSchema, PickupListSchema));
        router.post('/navigation/pickups', lifecycle.requireAuth, lifecycle.requireCsrf,
            pickupHandler(pickupService.create, CreatePickupSchema, PickupPositionSchema, 201));
        router.delete('/navigation/pickups', lifecycle.requireAuth, lifecycle.requireCsrf,
            pickupHandler(pickupService.remove, PickupReferenceSchema, DeletedPickupSchema));
    }

    // 1. POST /api/routes/preview - Xem trước lộ trình
    router.post('/routes/preview', lifecycle.requireAuth, lifecycle.requireCsrf, async (req, res, next) => {
        try {
            lifecycle.assertRequestSessionCurrent(req);
            const result = await routeService.previewRoute(req.body, req.user?.username,
                () => lifecycle.assertRequestSessionCurrent(req));
            res.status(200).json(PreviewRouteResponseSchema.parse(result));
        } catch (err) {
            next(err);
        }
    });

    // 2. POST /api/routes - Lưu lộ trình
    router.post('/routes', lifecycle.requireAuth, lifecycle.requireCsrf, async (req, res, next) => {
        try {
            lifecycle.assertRequestSessionCurrent(req);
            const result = await routeService.saveRoute(req.body, req.user?.username,
                () => lifecycle.assertRequestSessionCurrent(req));
            res.status(200).json(SaveRouteResponseSchema.parse(result));
        } catch (err) {
            next(err);
        }
    });

    // 3. GET /api/routes - Lấy danh sách lộ trình theo mapId & mapRevision
    router.get('/routes', lifecycle.requireAuth, async (req, res, next) => {
        try {
            lifecycle.assertRequestSessionCurrent(req);
            const result = await routeService.listRoutes(req.query);
            res.status(200).json(ListRoutesResponseSchema.parse(result));
        } catch (err) {
            next(err);
        }
    });

    // 4. POST /api/missions - Khởi tạo nhiệm vụ điều hướng
    router.post('/missions', lifecycle.requireAuth, lifecycle.requireCsrf, async (req, res, next) => {
        try {
            lifecycle.assertRequestSessionCurrent(req);
            const result = await missionService.createMission(req.body, req.user?.username,
                () => lifecycle.assertRequestSessionCurrent(req));
            res.status(200).json(CreateMissionResponseSchema.parse(result));
        } catch (err) {
            next(err);
        }
    });

    // 5. GET /api/missions/active - Lấy nhiệm vụ đang thực thi (phải định nghĩa trước /:id)
    router.get('/missions/active', lifecycle.requireAuth, async (req, res, next) => {
        try {
            lifecycle.assertRequestSessionCurrent(req);
            const result = await missionService.getActiveMission();
            res.status(200).json(GetActiveMissionResponseSchema.parse(result));
        } catch (err) {
            next(err);
        }
    });

    // 6. GET /api/missions/:id - Chi tiết nhiệm vụ theo missionId
    router.get('/missions/:id', lifecycle.requireAuth, async (req, res, next) => {
        try {
            lifecycle.assertRequestSessionCurrent(req);
            const result = await missionService.getMission(req.params.id);
            res.status(200).json(GetMissionResponseSchema.parse(result));
        } catch (err) {
            next(err);
        }
    });

    // 7. POST /api/missions/:id/cancel - Hủy nhiệm vụ điều hướng
    router.post('/missions/:id/cancel', lifecycle.requireAuth, lifecycle.requireCsrf, async (req, res, next) => {
        try {
            lifecycle.assertRequestSessionCurrent(req);
            const result = await missionService.cancelMission(req.params.id, req.body);
            res.status(200).json(CancelMissionResponseSchema.parse(result));
        } catch (err) {
            next(err);
        }
    });

    // 8. Ước lượng vị trí robot trước nhiệm vụ AUTO (/cmd_in original_poss).
    if (cmdInService) {
        router.post('/navigation/original-position/prepare', lifecycle.requireAuth, lifecycle.requireCsrf,
            async (req, res, next) => {
                try {
                    lifecycle.assertRequestSessionCurrent(req);
                    await assertNoActiveRobotJob(req);
                    res.status(200).json(OriginalPositionResponseSchema.parse({
                        originalPosition: cmdInService.beginAutoPoseSelection(),
                    }));
                } catch (err) {
                    next(err);
                }
            });

        router.get('/navigation/original-position', lifecycle.requireAuth, (req, res, next) => {
            try {
                lifecycle.assertRequestSessionCurrent(req);
                res.status(200).json(OriginalPositionResponseSchema.parse({
                    originalPosition: cmdInService.getOriginalPosition(),
                }));
            } catch (err) {
                next(err);
            }
        });

        router.put('/navigation/original-position', lifecycle.requireAuth, lifecycle.requireCsrf, async (req, res, next) => {
            try {
                lifecycle.assertRequestSessionCurrent(req);
                const { original_poss, pickupScope } = SetOriginalPositionRequestSchema.parse(req.body);
                await assertNoActiveRobotJob(req);
                if (pickupScope) pickupService.checkInitialPose(pickupScope, original_poss);
                const originalPosition = cmdInService.setOriginalPose(original_poss, pickupScope?.selectionId);
                res.status(200).json(OriginalPositionResponseSchema.parse({ originalPosition }));
            } catch (err) {
                if (err.name === 'ZodError') Object.assign(err, { status: 400, code: 'VALIDATION_ERROR' });
                next(err);
            }
        });

        router.put('/navigation/target', lifecycle.requireAuth, lifecycle.requireCsrf, async (req, res, next) => {
            try {
                lifecycle.assertRequestSessionCurrent(req);
                const dto = SetTargetRequestSchema.parse(req.body);
                let target;
                if (dto.pickup) {
                    target = await pickupService.send(dto, () => assertNoActiveRobotJob(req), () => {
                        lifecycle.assertRequestSessionCurrent(req);
                        if (req.aborted || res.destroyed) throw Object.assign(new Error('CONTROL_BUSY'),
                            { code: 'CONTROL_BUSY', status: 409 });
                    });
                } else {
                    await assertNoActiveRobotJob(req);
                    target = cmdInService.setTarget(dto.target);
                }
                res.status(200).json(TargetResponseSchema.parse({ target }));
            } catch (err) {
                if (err.name === 'ZodError') Object.assign(err, { status: 400, code: 'VALIDATION_ERROR' });
                next(err);
            }
        });
    }

    return router;
}
