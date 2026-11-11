import { test, expect } from '@playwright/test';

test('Navigation: chọn pose hiện tại và đích bằng kéo chuột, chỉ khi manual tắt', async ({ page }) => {
  await page.goto('/login');
  await page.locator('#login-username').fill('admin');
  await page.locator('#login-password').fill('demo-only');
  await page.locator('#login-submit-btn').click();
  await expect(page.getByTestId('map2d-svg')).toBeVisible();
  await expect(page.getByTestId('navigation-camera-health')).toHaveText('Đang phát');

  const current = page.getByTestId('select-initial-pose');
  const goal = page.getByTestId('select-goal-pose');
  await expect(current).toBeEnabled();
  await expect(goal).toBeEnabled();
  await page.getByTestId('manual-mode-toggle').click();
  await expect(page.getByTestId('navigation-joystick')).toHaveAttribute('aria-disabled', 'false');
  await expect(current).toBeDisabled();
  await expect(goal).toBeDisabled();
  await page.getByTestId('manual-mode-toggle').click();
  await expect(current).toBeEnabled();

  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    const begin = robotClient.beginAutoPoseSelection.bind(robotClient);
    window.__posePrepareCalls = 0;
    robotClient.beginAutoPoseSelection = async (...args) => {
      window.__posePrepareCalls += 1;
      return begin(...args);
    };
  });

  const svg = page.getByTestId('map2d-svg');
  const box = await svg.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await current.click();
  await expect.poll(() => page.evaluate(() => window.__posePrepareCalls)).toBe(1);
  await expect(current).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('pose-selection-status')).toContainText('Đã gửi AUTO qua /cmd_in');
  await expect(page.getByTestId('original-position')).toContainText('Chưa nhập vị trí ban đầu');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 38, y - 18, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('map2d-initial-pose')).toBeVisible();
  await expect(current).toBeEnabled();
  await expect(page.getByTestId('original-position')).toContainText('Vị trí ban đầu:');

  await goal.click();
  await page.mouse.move(x + 30, y + 22);
  await page.mouse.down();
  await page.mouse.move(x + 5, y + 52, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('map2d-goal')).toBeVisible();
  const draft = await page.evaluate(async () =>
    (await import('/src/state/navigationWorkflowStore.js')).useNavigationWorkflowStore.getState().routeDraft);
  expect(draft.poses).toHaveLength(1);
  expect(Math.abs(draft.poses[0].yaw)).toBeGreaterThan(0.1);

  await expect(page.getByTestId('mission-submit')).toBeEnabled();
  await page.getByTestId('mission-submit').click();
  await expect(page.getByTestId('mission-feedback')).toContainText('executing');
  await expect(current).toBeDisabled();
  await page.getByTestId('mission-cancel').click();
  await expect(page.getByTestId('mission-feedback')).toContainText('canceled');
  await expect(current).toBeEnabled();
  const before = await page.evaluate(async () =>
    (await (await import('/src/clients/index.js')).robotClient.getOriginalPosition()).originalPosition);
  await current.click();
  await expect.poll(() => page.evaluate(() => window.__posePrepareCalls)).toBe(2);
  await expect(page.getByTestId('original-position')).toContainText('Chưa nhập vị trí ban đầu');
  await page.mouse.move(x - 30, y - 25);
  await page.mouse.down();
  await page.mouse.move(x - 8, y - 32, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => page.evaluate(async () =>
    (await (await import('/src/clients/index.js')).robotClient.getOriginalPosition()).originalPosition.x))
    .not.toBe(before.x);
});

test('Navigation: lỗi chuẩn bị AUTO không bật chọn vị trí', async ({ page }) => {
  await page.goto('/login');
  await page.locator('#login-username').fill('admin');
  await page.locator('#login-password').fill('demo-only');
  await page.locator('#login-submit-btn').click();
  await expect(page.getByTestId('map2d-svg')).toBeVisible();

  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    robotClient.beginAutoPoseSelection = async () => {
      throw new Error('ROS_UNAVAILABLE');
    };
  });
  const current = page.getByTestId('select-initial-pose');
  await expect(current).toBeEnabled();
  await current.click();
  await expect(current).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('pose-selection-status'))
    .toContainText('Không chuyển được sang AUTO: ROS_UNAVAILABLE');
});

test('Navigation: phiên SLAM đang chạy chặn chọn vị trí và hiện lý do', async ({ page }) => {
  await page.goto('/login');
  await page.locator('#login-username').fill('admin');
  await page.locator('#login-password').fill('demo-only');
  await page.locator('#login-submit-btn').click();
  await expect(page.getByTestId('map2d-svg')).toBeVisible();

  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    robotClient._sharedRobotState.update({ mode: 'mapping', activeMappingSessionId: 'mapping-1' });
  });
  await expect(page.getByTestId('select-initial-pose')).toBeDisabled();
  await expect(page.getByTestId('select-goal-pose')).toBeDisabled();
  await expect(page.getByTestId('initial-pose-blocker'))
    .toContainText('Dừng phiên mapping trước khi chuyển sang AUTO');
});
