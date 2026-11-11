import { test, expect } from '@playwright/test';

async function openMapping(page) {
  await page.goto('/mapping');
  await page.locator('#login-username').fill('admin');
  await page.locator('#login-password').fill('demo-only');
  await page.locator('#login-submit-btn').click();
  await expect(page).toHaveURL(/\/mapping$/);
}

async function startMapping(page, name) {
  await page.getByLabel('Tên bản đồ').fill(name);
  await page.getByTestId('mapping-start-button').click();
  await expect(page.getByTestId('mapping-stop-button')).toBeEnabled();
}

test('Dừng closes UI mapping without motion feedback and permits a new named Start', async ({ page }) => {
  await openMapping(page);
  await startMapping(page, 'Map phiên đầu');
  const oldSessionId = await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    const { session } = await robotClient.getActiveMappingSession();
    robotClient._motionSource.setFrozen(true);
    return session.mappingSessionId;
  });

  await page.getByTestId('mapping-stop-button').click();
  await expect(page.getByTestId('mapping-start-button')).toBeVisible();
  await expect(page.getByLabel('Tên bản đồ')).toHaveValue('');
  await expect(page.getByTestId('map2d-raster')).toHaveCount(0);
  const afterStop = await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    return {
      active: (await robotClient.getActiveMappingSession()).session,
      maps: await robotClient.listMaps(),
    };
  });
  expect(afterStop.active).toBeNull();
  expect(afterStop.maps.some(map => map.name === 'Map phiên đầu')).toBe(false);

  await startMapping(page, 'Map phiên mới');
  const newSession = await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    return (await robotClient.getActiveMappingSession()).session;
  });
  expect(newSession.name).toBe('Map phiên mới');
  expect(newSession.mappingSessionId).not.toBe(oldSessionId);
});

test('lost Stop reply reconciles closed session and permits another Start', async ({ page }) => {
  await openMapping(page);
  await startMapping(page, 'Map mất phản hồi Dừng');
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    const original = robotClient.stopMapping.bind(robotClient);
    robotClient.stopMapping = async request => {
      await original(request);
      throw Object.assign(new Error('reply lost after Stop'), { code: 'INVALID_HTTP_JSON' });
    };
  });

  await page.getByTestId('mapping-stop-button').click();
  await expect(page.getByTestId('mapping-start-button')).toBeVisible();
  await expect(page.getByLabel('Tên bản đồ')).toHaveValue('');
  await expect(page.getByTestId('mapping-stop-retry-button')).toHaveCount(0);
  await startMapping(page, 'Map sau khi mất phản hồi');
});

test('uncertain Stop replays the original request ID', async ({ page }) => {
  await openMapping(page);
  await startMapping(page, 'Map cần gửi lại Stop');
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    const original = robotClient.stopMapping.bind(robotClient);
    window.stopCalls = [];
    robotClient.stopMapping = async request => {
      window.stopCalls.push({ ...request });
      if (window.stopCalls.length === 1) throw new Error('network failed before Stop');
      return original(request);
    };
  });

  await page.getByTestId('mapping-stop-button').click();
  await expect(page.getByTestId('mapping-stop-retry-button')).toBeVisible();
  await expect(page.getByTestId('mapping-stop-button')).toBeDisabled();
  await page.getByTestId('mapping-stop-retry-button').click();
  await expect(page.getByTestId('mapping-start-button')).toBeVisible();
  const calls = await page.evaluate(() => window.stopCalls);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
});

test('remote session poll clears uncertain Stop after backend closes the session', async ({ page }) => {
  await openMapping(page);
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    robotClient.kind = 'remote';
  });
  await startMapping(page, 'Map Stop phản hồi muộn');
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    const originalGet = robotClient.getActiveMappingSession.bind(robotClient);
    const originalStop = robotClient.stopMapping.bind(robotClient);
    const oldSession = (await originalGet()).session;
    let returnStaleSession = true;
    window.stopCalls = [];
    window.allowFreshSessionRead = () => { returnStaleSession = false; };
    robotClient.getActiveMappingSession = async () =>
      returnStaleSession && window.stopCalls.length > 0
        ? { session: oldSession }
        : originalGet();
    robotClient.stopMapping = async request => {
      window.stopCalls.push({ ...request });
      await originalStop(request);
      throw Object.assign(new Error('reply lost after Stop'), { code: 'NETWORK_ERROR' });
    };
  });

  await page.getByTestId('mapping-stop-button').click();
  await expect(page.getByTestId('mapping-stop-retry-button')).toBeVisible();
  await page.evaluate(() => window.allowFreshSessionRead());
  await expect(page.getByTestId('mapping-start-button')).toBeVisible();
  await expect(page.getByTestId('mapping-stop-retry-button')).toHaveCount(0);
  await expect(page.getByLabel('Tên bản đồ')).toHaveValue('');
  expect(await page.evaluate(() => window.stopCalls)).toHaveLength(1);
});
