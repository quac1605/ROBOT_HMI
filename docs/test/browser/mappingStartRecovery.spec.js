import { test, expect } from '@playwright/test';

async function openMapping(page) {
  await page.goto('/mapping');
  await page.locator('#login-username').fill('admin');
  await page.locator('#login-password').fill('demo-only');
  await page.locator('#login-submit-btn').click();
  await expect(page).toHaveURL(/\/mapping$/);
  await expect(page.getByTestId('mapping-start-button')).toBeVisible();
}

test('lost Start reply is replayed with the original request ID', async ({ page }) => {
  await openMapping(page);
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    const original = robotClient.startMapping.bind(robotClient);
    window.startCalls = [];
    robotClient.startMapping = async request => {
      window.startCalls.push({ ...request });
      const accepted = await original(request);
      if (window.startCalls.length === 1) {
        throw Object.assign(new Error('reply corrupted after accept'), {
          code: 'INVALID_HTTP_JSON',
        });
      }
      return accepted;
    };
  });

  await page.getByLabel('Tên bản đồ').fill('Map mất phản hồi');
  await page.getByTestId('mapping-start-button').click();
  await expect(page.getByTestId('mapping-start-retry-button')).toBeVisible();
  await expect(page.getByTestId('mapping-start-button')).toBeDisabled();
  await page.evaluate(async () => {
    const { useMappingWorkflowStore } = await import('/src/state/mappingWorkflowStore.js');
    const { session } = await (await import('/src/clients/index.js')).robotClient
      .getActiveMappingSession();
    useMappingWorkflowStore.getState().setSession(session);
  });
  await expect(page.getByTestId('mapping-finish-button')).toBeDisabled();
  await page.getByTestId('mapping-start-retry-button').click();
  await expect(page.getByTestId('mapping-finish-button')).toBeEnabled();

  const calls = await page.evaluate(() => window.startCalls);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  const session = await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    return robotClient.getActiveMappingSession();
  });
  expect(session.session?.name).toBe('Map mất phản hồi');
});

test('late rejection from first Start cannot erase an in-flight replay', async ({ page }) => {
  await openMapping(page);
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    const original = robotClient.startMapping.bind(robotClient);
    window.startCalls = [];
    robotClient.startMapping = request => {
      window.startCalls.push({ ...request });
      if (window.startCalls.length === 1) {
        return new Promise((_resolve, reject) => {
          window.rejectFirstStart = () => reject(Object.assign(
            new Error('late rejection'), { code: 'ROS_UNAVAILABLE', status: 409 }
          ));
        });
      }
      return new Promise((resolve, reject) => {
        window.resolveReplayStart = () => original(request).then(resolve, reject);
      });
    };
  });

  await page.getByLabel('Tên bản đồ').fill('Map phản hồi muộn');
  await page.getByTestId('mapping-start-button').click();
  await page.getByRole('tab', { name: 'Đi đến đích & trạng thái' }).click();
  await page.getByRole('tab', { name: 'Tạo bản đồ' }).click();
  await expect(page.getByTestId('mapping-start-retry-button')).toBeVisible();
  await page.getByTestId('mapping-start-retry-button').click();
  await page.evaluate(() => window.rejectFirstStart());
  await expect(page.getByTestId('mapping-start-retry-button')).toHaveCount(0);
  await expect(page.getByTestId('mapping-finish-button')).toBeDisabled();
  await page.evaluate(() => window.resolveReplayStart());
  await expect(page.getByTestId('mapping-finish-button')).toBeEnabled();
  const calls = await page.evaluate(() => window.startCalls);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
});

test('definite Start rejection releases its request ID for a new attempt', async ({ page }) => {
  await openMapping(page);
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    const original = robotClient.startMapping.bind(robotClient);
    window.startCalls = [];
    robotClient.startMapping = async request => {
      window.startCalls.push({ ...request });
      if (window.startCalls.length === 1) {
        throw Object.assign(new Error('ROS_UNAVAILABLE'), { code: 'ROS_UNAVAILABLE', status: 409 });
      }
      return original(request);
    };
  });

  await page.getByLabel('Tên bản đồ').fill('Map thử lại');
  await page.getByTestId('mapping-start-button').click();
  await expect(page.getByText(/Kiểm tra ROSBRIDGE_URL và dịch vụ rosbridge/)).toBeVisible();
  await expect(page.getByTestId('mapping-start-retry-button')).toHaveCount(0);
  await expect(page.getByTestId('mapping-start-button')).toBeEnabled();
  await page.getByTestId('mapping-start-button').click();
  await expect(page.getByTestId('mapping-finish-button')).toBeEnabled();

  const calls = await page.evaluate(() => window.startCalls);
  expect(calls).toHaveLength(2);
  expect(calls[1].requestId).not.toBe(calls[0].requestId);
});

test('remote Start remains available before /odom and with stale telemetry', async ({ page }) => {
  await openMapping(page);
  await page.getByLabel('Tên bản đồ').fill('Map cần ROS');
  await expect.poll(() => page.evaluate(async () => {
    const { useRobotStore } = await import('/src/stores/robotStore.js');
    return Boolean(useRobotStore.getState().snapshot);
  })).toBe(true);

  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    robotClient.kind = 'remote';
    robotClient.setDemoScenario('offline');
  });
  await expect(page.getByTestId('mapping-start-button')).toBeEnabled();
  await expect(page.getByText(/Bạn vẫn có thể bấm Bắt đầu/)).toBeVisible();

  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    robotClient.setDemoScenario('online');
  });
  await expect(page.getByTestId('mapping-start-button')).toBeEnabled();

  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    const { useRobotStore } = await import('/src/stores/robotStore.js');
    robotClient.setDemoScenario('stale');
    useRobotStore.setState({ lastReceivedAt: performance.now() - 3000 });
  });
  await expect(page.getByTestId('mapping-start-button')).toBeEnabled();
});

test('remote UI separates command dispatch from /odom and /map evidence', async ({ page }) => {
  await openMapping(page);
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    const original = robotClient.getActiveMappingSession.bind(robotClient);
    robotClient.kind = 'remote';
    window.startEvidence = { status: 'pending', odomSeen: true, mapSeen: false };
    robotClient.getActiveMappingSession = async () => ({
      ...await original(), startEvidence: window.startEvidence,
    });
  });
  await page.getByLabel('Tên bản đồ').fill('Map kiểm tra topic');
  await page.getByTestId('mapping-start-button').click();
  await expect(page.getByText(/đang chờ dữ liệu mới sau lệnh: \/odom ✓, \/map …/i)).toBeVisible();
  await page.evaluate(() => {
    window.startEvidence = { status: 'observed', odomSeen: true, mapSeen: true };
  });
  await expect(page.getByText(/Đã nhận \/odom và \/map mới sau lệnh/)).toBeVisible();
});
