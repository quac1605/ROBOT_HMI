/** Read-only acceptance against the robot's actual ROS 2 topics. No publishers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { RobotStateSchema } from '@robot-hmi/contracts/robotState';
import { createBackendRobotState } from '../src/runtime.js';
import { createRosbridgeClient } from '../src/ros/rosbridgeClient.js';
import { createRosRobotAdapter } from '../src/ros/rosRobotAdapter.js';
import { createRosStatusService } from '../src/services/rosStatusService.js';
import { createRosMapService } from '../src/ros/rosMapService.js';
import { loadRosStatusSpec } from '../src/ros/rosStatusSpec.js';

const envPath = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);
const timeoutMs = Number(process.env.ROS_LIVE_TIMEOUT_MS ?? 30000);
assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 120000,
    'ROS_LIVE_TIMEOUT_MS must be between 1000 and 120000');

async function waitFor(read, label) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
        const value = read();
        if (value) return value;
        await delay(50);
    }
    throw new Error(`Không nhận được ${label} từ robot sau ${timeoutMs} ms. Không dùng dữ liệu thay thế.`);
}

function pngPalette(image) {
    assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    for (let offset = 8; offset + 12 <= image.length;) {
        const size = image.readUInt32BE(offset);
        assert.ok(offset + size + 12 <= image.length);
        if (image.toString('ascii', offset + 4, offset + 8) === 'PLTE') {
            return image.subarray(offset + 8, offset + 8 + size);
        }
        offset += size + 12;
    }
    assert.fail('PNG từ /map thiếu palette');
}

test('ROS 2 robot: /odom đo thực và /map -> trạng thái, motion observation, PNG',
    { timeout: timeoutMs * 3 + 5000 }, async t => {
        assert.match(process.env.ROSBRIDGE_URL ?? '', /^wss?:\/\//,
            'Cần ROSBRIDGE_URL của robot; thiếu cấu hình là lỗi, không skip.');
        const spec = loadRosStatusSpec();
        const sharedRobotState = createBackendRobotState();
        const bridge = createRosbridgeClient({
            url: process.env.ROSBRIDGE_URL, reconnectMs: spec.bridge.reconnect_ms,
        });
        const maps = createRosMapService({
            enabled: true, setupPath: process.env.ROS_MAP_SETUP ?? '/opt/ros/jazzy/setup.bash',
        });
        const status = createRosStatusService({
            sharedRobotState, spec, client: bridge, ownsClient: false,
            mapFrameId: () => maps.getMetadata().geometry?.frameId ?? null,
        });
        // This test only reads the adapter. No command gateway or runtime is started.
        const adapter = createRosRobotAdapter({ rosStatusService: status, isConnected: bridge.isConnected });
        t.after(() => { adapter.dispose(); status.dispose(); maps.dispose(); bridge.dispose(); });
        bridge.start();
        status.start();
        maps.start();

        await t.test('chỉ nhận mẫu vận tốc đo mới từ /odom, không lấy vận tốc lệnh', async () => {
            await waitFor(() => bridge.isConnected(), 'kết nối rosbridge tại ROSBRIDGE_URL');
            const measured = await waitFor(() => adapter.latest(), '/odom.twist.twist có timestamp mới');
            status.publish();
            const state = RobotStateSchema.parse(sharedRobotState.getSnapshot());
            assert.equal(state.rosConnected, true);
            assert.ok(state.pose);
            assert.deepEqual(state.velocity, measured.velocity);
            assert.equal(measured.sourceId, `${spec.status.pose.topic}/twist`);
            assert.equal(measured.clockDomain, 'system-time');
            assert.ok(measured.sourceSequence > 0);
            assert.ok(performance.now() - measured.observedMono < 200);
            const newer = await waitFor(() => {
                const sample = adapter.latest();
                return sample?.sourceSequence > measured.sourceSequence ? sample : null;
            }, '/odom tiếp theo');
            assert.ok(newer.observedMono > measured.observedMono);
            t.diagnostic(`Đã nhận /odom: frame=${state.pose.frameId}, sequence=${newer.sourceSequence}`);
        });

        await t.test('/map từ robot tạo PNG với vùng trống #FFFFCC', async () => {
            const metadata = await waitFor(() => {
                const value = maps.getMetadata();
                return value.status === 'ready' ? value : null;
            }, '/map qua worker rclpy');
            assert.ok(metadata.geometry.width > 0 && metadata.geometry.height > 0);
            const image = maps.getImage(metadata.revision);
            assert.ok(image);
            const palette = pngPalette(image);
            assert.deepEqual([...palette.subarray(0, 3)], [176, 190, 197]);
            assert.deepEqual([...palette.subarray(3, 6)], [255, 255, 204]);
            assert.deepEqual([...palette.subarray(303, 306)], [0, 0, 0]);
            t.diagnostic(`Đã nhận /map: ${metadata.geometry.width}×${metadata.geometry.height}, free=${metadata.counts.free}`);
        });
    });
