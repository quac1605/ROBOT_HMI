import { test, expect } from '@playwright/test';

test('Navigation stops motion on route switch without waiting for Mapping code', async ({ page }) => {
  await page.goto('/login');
  await page.locator('#login-username').fill('admin');
  await page.locator('#login-password').fill('demo-only');
  await page.locator('#login-submit-btn').click();
  await expect(page).toHaveURL(/\/navigation$/);
  await expect(page.getByTestId('navigation-camera-health')).toContainText('Đang phát');

  await page.getByTestId('manual-mode-toggle').click();
  await expect(page.getByTestId('navigation-joystick')).toHaveAttribute('aria-disabled', 'false');
  await page.keyboard.down('ArrowUp');
  await expect.poll(() => page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    return robotClient._sharedRobotState.getSnapshot().velocity.linearX;
  })).toBeGreaterThan(0);

  let requested = false;
  await page.route('**/src/pages/MappingPage.jsx*', async route => {
    requested = true;
    await new Promise(resolve => setTimeout(resolve, 2500));
    await route.continue();
  });
  await page.getByRole('tab', { name: 'Tạo bản đồ', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    return robotClient._sharedRobotState.getSnapshot().velocity;
  }), { timeout: 1200 }).toEqual({ linearX: 0, angularZ: 0 });
  await expect(page.getByTestId('navigation-joystick')).toHaveCount(0);
  await expect(page.getByTestId('mapping-start-button')).toBeVisible();
  expect(requested).toBe(false);
  await page.keyboard.up('ArrowUp');
});

test('Mapping unmounts when a first Navigation route load is delayed', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mock_robot_client_user',
    JSON.stringify({ id: 'demo-admin', username: 'admin' })));
  await page.goto('/mapping');
  await page.getByLabel('Tên bản đồ').fill('Delayed Navigation route');
  await page.getByTestId('mapping-start-button').click();
  await expect(page.getByTestId('mapping-finish-button')).toBeEnabled();

  let requestedAt = null;
  await page.route('**/src/pages/NavigationPage.jsx*', async route => {
    requestedAt = Date.now();
    await new Promise(resolve => setTimeout(resolve, 2500));
    await route.continue();
  });
  await page.getByRole('tab', { name: 'Đi đến đích & trạng thái', exact: true })
    .evaluate(element => element.click());
  await expect.poll(() => requestedAt).not.toBeNull();
  expect(Date.now() - requestedAt).toBeLessThan(1200);
  await expect(page.getByTestId('mapping-finish-button')).toHaveCount(0, { timeout: 1200 });
  await expect(page.getByTestId('manual-mode-toggle')).toBeVisible();
});
