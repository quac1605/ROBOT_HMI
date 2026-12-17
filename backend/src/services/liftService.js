import { SendLiftRequestSchema, SendLiftResponseSchema } from '@robot-hmi/contracts/control';
import { createControlRequestRegistry } from '@robot-hmi/control-domain/controlRequestRegistry';

// Module độc lập: không đọc lease, mode, camera, /odom hoặc stop của bộ lái.
export function createLiftService({ publishLift, lifecycle }) {
    const requests = createControlRequestRegistry();
    let disposed = false;
    const unsubscribe = lifecycle.onRevoke(sid => {
        if (sid === null) requests.clear();
        else requests.clearSession(sid);
    });

    return {
        send(raw, sessionId) {
            if (disposed) throw Object.assign(new Error('Lift service đã dừng.'),
                { code: 'SERVICE_DISPOSED', status: 503 });
            lifecycle.assertSidCurrent(sessionId);
            const dto = SendLiftRequestSchema.parse(raw);
            return requests.run({
                sessionId, operation: 'sendLift', requestId: dto.requestId, payload: dto,
            }, () => {
                if (publishLift(dto.status) !== true) {
                    throw Object.assign(new Error('Không gửi được lệnh nâng hạ qua rosbridge.'),
                        { code: 'ROS_UNAVAILABLE', status: 409 });
                }
                return SendLiftResponseSchema.parse({ ...dto, delivery: 'sent' });
            });
        },
        dispose() {
            disposed = true;
            unsubscribe();
            requests.clear();
        },
    };
}
