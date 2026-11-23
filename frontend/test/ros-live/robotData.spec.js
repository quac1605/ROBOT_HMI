import { test, expect } from '@playwright/test';

// Use an existing authenticated session. No UI mutation or robot command.
test('HMI cung cấp trạng thái và ảnh /map thực từ robot', async ({ request }) => {
  const stateResponse = await request.get('/api/robot/state');
  expect(stateResponse.ok(), 'Cần phiên đăng nhập còn hiệu lực trên HMI thật').toBeTruthy();
  const state = await stateResponse.json();
  expect(state.rosConnected).toBe(true);
  expect(state.pose).not.toBeNull();
  expect(state.poseSourceUpdateAgeMs).toBeLessThanOrEqual(1500);
  expect(Number.isFinite(state.velocity?.linearX)).toBe(true);
  expect(Number.isFinite(state.velocity?.angularZ)).toBe(true);

  const mapResponse = await request.get('/api/ros-map');
  expect(mapResponse.ok()).toBeTruthy();
  const map = await mapResponse.json();
  expect(map.status).toBe('ready');
  expect(map.topic).toBe('/map');
  expect(map.geometry.width).toBeGreaterThan(0);
  const image = await request.get(`/api/ros-map/image?revision=${encodeURIComponent(map.revision)}`);
  expect(image.ok()).toBeTruthy();
  expect(image.headers()['content-type']).toContain('image/png');
  expect((await image.body()).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
});
