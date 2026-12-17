import { Router } from 'express';

export function createLiftRouter({ lifecycle, liftService }) {
    const router = Router();
    router.post('/', lifecycle.requireAuth, lifecycle.requireCsrf, async (req, res, next) => {
        try {
            lifecycle.assertRequestSessionCurrent(req);
            if (!liftService) throw Object.assign(new Error('Lift service chưa sẵn sàng.'),
                { code: 'ROBOT_RUNTIME_UNAVAILABLE', status: 503 });
            const result = await liftService.send(req.body, req.sessionID);
            res.status(200).json(result);
        } catch (error) {
            if (error.name === 'ZodError') {
                error.status = 400;
                error.code = 'VALIDATION_ERROR';
            } else if (error.code === 'IDEMPOTENCY_CONFLICT') error.status = 409;
            else if (error.code === 'CONTROL_REQUEST_CAPACITY') {
                error.status = 429;
                error.code = 'LIFT_REQUEST_CAPACITY';
            }
            next(error);
        }
    });
    return router;
}
