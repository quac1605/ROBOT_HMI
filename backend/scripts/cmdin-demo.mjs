/**
 * backend/scripts/cmdin-demo.mjs
 *
 * PHÁT THỬ MỘT CHUỖI GÓI /cmd_in LÊN rosbridge, KHÔNG CẦN BACKEND, DATABASE HAY FRONTEND.
 *
 * Chỉ chạy trong ROS domain thử nghiệm cô lập:
 * HMI_CMDIN_DEMO_ACK=isolated-test-robot node scripts/cmdin-demo.mjs [ws://127.0.0.1:9090]
 * Script gọi thẳng cmdInService nên không đi qua kiểm tra quyền lái.
 */
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { MANUAL_DRIVE_SPEED } from '@robot-hmi/control-domain/controlPolicy';
import { createCmdInService } from '../src/services/cmdInService.js';
import { createRosbridgeCommandGateway } from '../src/ros/rosbridgeGateway.js';
import { createRosbridgeClient } from '../src/ros/rosbridgeClient.js';

if (process.env.HMI_CMDIN_DEMO_ACK !== 'isolated-test-robot') {
    console.error('Chỉ chạy trong ROS domain thử nghiệm cô lập. Đặt HMI_CMDIN_DEMO_ACK=isolated-test-robot để xác nhận.');
    process.exit(2);
}

const url = process.argv[2] ?? 'ws://127.0.0.1:9090';
const v = MANUAL_DRIVE_SPEED.linearX;
const w = MANUAL_DRIVE_SPEED.angularZ;

const client = createRosbridgeClient({ url, reconnectMs: 1000 });
const publisher = createRosbridgeCommandGateway({ client });
// Chỉ chạy trên ROS domain thử nghiệm cô lập: script bỏ qua trạng thái an toàn robot thật.
const service = createCmdInService({
    publishers: [{ publish: message => publisher.publishCmdIn(message) }], logger: console,
    getSafetyState: () => ({ physicalEstopActive: false, motionInhibited: false, rosConnected: true }),
});
client.start();

const ZERO = { linearX: 0, angularZ: 0 };
const GOALS = [
    { frameId: 'map', x: 2, y: 1, yaw: Math.PI / 2 },
    { frameId: 'map', x: 3.5, y: -0.5, yaw: 0 },
];

const steps = [
    ['vào trang tạo bản đồ', () => service.onRobotState({ mode: 'mapping' })],
    ['joystick tiến khi tạo bản đồ', () => service.onMotionCommand({ origin: 'teleop', velocity: { linearX: v, angularZ: 0 } })],
    ['nhả joystick khi tạo bản đồ', () => service.onMotionCommand({ origin: 'teleop', velocity: ZERO })],
    ['kết thúc tạo bản đồ', () => service.onRobotState({ mode: 'idle' })],
    ['bật manual', () => service.setMode('MANUAL')],
    ['joystick tiến', () => service.onMotionCommand({ origin: 'teleop', velocity: { linearX: v, angularZ: 0 } })],
    ['joystick trái', () => service.onMotionCommand({ origin: 'teleop', velocity: { linearX: 0, angularZ: w } })],
    ['joystick phải', () => service.onMotionCommand({ origin: 'teleop', velocity: { linearX: 0, angularZ: -w } })],
    ['joystick lùi', () => service.onMotionCommand({ origin: 'teleop', velocity: { linearX: -v, angularZ: 0 } })],
    ['nhả joystick', () => service.onMotionCommand({ origin: 'teleop', velocity: ZERO })],
    ['trả quyền lái', () => service.setMode('AUTO')],
    ['yêu cầu dừng', () => service.emergencyStop()],
    ['nhập vị trí ban đầu, bắt đầu đi đến 2 đích', () => {
        service.setOriginalPosition({ x: 0, y: 0, theta: 0 });
        service.onMotionCommand({ origin: 'mission', velocity: ZERO, poses: GOALS });
    }],
    ['hủy nhiệm vụ', () => service.onMotionCommand({ origin: 'cancel', velocity: ZERO })],
];

// Chờ kết nối tối đa 5 giây trước khi phát.
for (let i = 0; i < 50 && !client.isConnected(); i++) await delay(100);
if (!client.isConnected()) {
    console.error(`Không nối được rosbridge tại ${url}`);
    service.dispose();
    client.dispose();
    process.exit(1);
}

for (const [label, run] of steps) {
    run();
    console.log(`${label}: mode=${service.getMode()}`);
    await delay(1000);
}
service.dispose();
publisher.dispose();
client.dispose();
