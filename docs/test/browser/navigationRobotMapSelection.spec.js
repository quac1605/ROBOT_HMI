import { expect, test } from '@playwright/test';

async function openRemoteNavigation(page) {
  await page.goto('/login');
  await page.locator('#login-username').fill('admin');
  await page.locator('#login-password').fill('demo-only');
  await page.locator('#login-submit-btn').click();
  await expect(page.getByTestId('map2d-svg')).toBeVisible();
  await page.getByRole('tab', { name: 'Tạo bản đồ' }).click();
  // Wait for the previous Navigation instance to unmount before replacing the
  // test client. A fast return click can otherwise reuse its mock-mode render.
  await expect(page.getByTestId('mapping-name-input')).toBeVisible();
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    robotClient.kind = 'remote';
    window.robotMapFlow = {
      maps: [{ id: 'a/map.yaml', name: 'A' }, { id: 'b/map.yaml', name: 'B' }],
      listCalls: 0, publishes: [], checks: 0, rosReads: 0, deletes: [], deleteError: null,
      status: { status: 'sent', mapObserved: false, mapMatched: false,
        odomObserved: false, odomSequence: 0 },
      publishError: null,
    };
    robotClient.listRobotMaps = async () => {
      window.robotMapFlow.listCalls++;
      return { maps: window.robotMapFlow.maps, invalidCount: 0 };
    };
    robotClient.selectRobotMap = async ({ mapId }) => {
      window.robotMapFlow.publishes.push(mapId);
      if (window.robotMapFlow.publishError) {
        throw Object.assign(new Error(window.robotMapFlow.publishError),
          { code: window.robotMapFlow.publishError });
      }
      return { mapId, selectionId: `request-${window.robotMapFlow.publishes.length}`, status: 'sent' };
    };
    robotClient.deleteRobotMap = async ({ mapId }) => {
      window.robotMapFlow.deletes.push(mapId);
      if (window.robotMapFlow.deleteError) throw Object.assign(new Error(window.robotMapFlow.deleteError),
        { code: window.robotMapFlow.deleteError });
      if (window.robotMapFlow.deferDelete) {
        await new Promise(resolve => { window.finishMapDelete = resolve; });
      }
      window.robotMapFlow.maps = window.robotMapFlow.maps.filter(map => map.id !== mapId);
      return { mapId, deleted: true };
    };
    robotClient.getRobotMapSelection = async selectionId => {
      window.robotMapFlow.checks++;
      return { mapId: window.robotMapFlow.publishes.at(-1), selectionId,
        ...window.robotMapFlow.status };
    };
    robotClient.getRosMap = async () => {
      window.robotMapFlow.rosReads++;
      return {
        status: 'ready', revision: '0123456789abcdef0123456789abcdef',
        geometry: { frameId: 'map', width: 16, height: 16, resolution: 0.1,
          origin: { x: 0, y: 0, yaw: 0 } },
      };
    };
    const beginAuto = robotClient.beginAutoPoseSelection.bind(robotClient);
    window.robotMapFlow.autoCalls = 0;
    robotClient.beginAutoPoseSelection = async (...args) => {
      window.robotMapFlow.autoCalls++;
      return beginAuto(...args);
    };
  });
  await page.getByRole('tab', { name: 'Đi đến đích & trạng thái' }).click();
  await expect(page.getByTestId('refresh-robot-maps')).toBeVisible();
}

async function choose(page, name) {
  await page.locator('#map-selector-select').click();
  await page.getByRole('option', { name, exact: true }).click();
  await page.getByTestId('confirm-robot-map').click();
}

test('map delete confirmation cancels without a request and confirms once with white/red buttons', async ({ page }) => {
  await openRemoteNavigation(page);
  await page.locator('#map-selector-select').click();
  await page.getByRole('button', { name: 'Xóa map A', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xóa bản đồ' });
  await expect(dialog).toContainText('Bạn có chắc muốn xóa map A không?');
  const cancel = dialog.getByRole('button', { name: 'Hủy', exact: true });
  const confirm = dialog.getByRole('button', { name: 'Đồng ý', exact: true });
  await expect(cancel).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  const red = await confirm.evaluate(el => getComputedStyle(el).backgroundColor);
  const [r, g, b] = red.match(/\d+/g).map(Number);
  expect(r).toBeGreaterThan(g);
  expect(r).toBeGreaterThan(b);
  await cancel.click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.robotMapFlow.deletes)).toEqual([]);
  expect(await page.evaluate(() => window.robotMapFlow.publishes)).toEqual([]);
  await page.locator('#map-selector-select').click();
  await expect(page.getByRole('option', { name: 'A', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Xóa map A', exact: true }).click();
  await page.evaluate(() => { window.robotMapFlow.deferDelete = true; });
  await confirm.click();
  await expect(dialog.getByRole('button', { name: 'Đang xóa…' })).toBeDisabled();
  await expect(cancel).toBeDisabled();
  await page.evaluate(() => window.finishMapDelete());
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.robotMapFlow.deletes)).toEqual(['a/map.yaml']);
  await page.locator('#map-selector-select').click();
  await expect(page.getByRole('option', { name: 'A', exact: true })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'B', exact: true })).toBeVisible();
});

test('delete error keeps the map; deleting the displayed map clears its view and pose actions', async ({ page }) => {
  await openRemoteNavigation(page);
  await choose(page, 'A');
  await page.evaluate(() => {
    window.robotMapFlow.status = { status: 'observed', mapObserved: true, mapMatched: true,
      odomObserved: true, odomSequence: 1 };
    window.robotMapFlow.deleteError = 'MAP_DELETE_FORBIDDEN';
  });
  await expect(page.getByTestId('map2d-svg')).toBeVisible();
  await page.locator('#map-selector-select').click();
  await page.getByRole('button', { name: 'Xóa map A', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Đồng ý' }).click();
  await expect(dialog).toContainText('Backend không có quyền xóa file');
  expect(await page.evaluate(() => window.robotMapFlow.maps.length)).toBe(2);
  await page.evaluate(() => { window.robotMapFlow.deleteError = null; });
  await dialog.getByRole('button', { name: 'Đồng ý' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('map2d-svg')).toHaveCount(0);
  await expect(page.getByTestId('robot-map-selection-status')).toHaveCount(0);
  await expect(page.getByTestId('select-initial-pose')).toBeDisabled();
  await choose(page, 'B');
  await expect.poll(() => page.evaluate(() => window.robotMapFlow.publishes)).toEqual(['a/map.yaml', 'b/map.yaml']);
});

test('robot map selection sends only after confirm, waits for fresh ROS data and clears previous view', async ({ page }) => {
  await openRemoteNavigation(page);
  await expect.poll(() => page.evaluate(() => window.robotMapFlow.listCalls)).toBeGreaterThan(0);
  await page.locator('#map-selector-select').click();
  await page.getByRole('option', { name: 'A', exact: true }).click();
  expect(await page.evaluate(() => window.robotMapFlow.publishes)).toEqual([]);
  await page.getByTestId('confirm-robot-map').click();
  await expect.poll(() => page.evaluate(() => window.robotMapFlow.publishes)).toEqual(['a/map.yaml']);
  await expect(page.getByTestId('robot-map-selection-status')).toContainText('Đang chờ dữ liệu ROS mới');
  await expect(page.getByTestId('map2d-svg')).toHaveCount(0);
  await expect(page.getByText('Đang chờ /odom mới sau khi chọn bản đồ.')).toBeVisible();
  expect(await page.evaluate(() => window.robotMapFlow.rosReads)).toBe(0);
  await expect(page.getByTestId('select-initial-pose')).toBeEnabled();
  await page.getByTestId('select-initial-pose').click();
  await expect.poll(() => page.evaluate(() => window.robotMapFlow.autoCalls)).toBe(1);

  await page.evaluate(() => {
    window.robotMapFlow.status = { status: 'observed', mapObserved: true, mapMatched: true,
      odomObserved: true, odomSequence: 1 };
  });
  await expect(page.getByTestId('robot-map-selection-status'))
    .toContainText('Robot chưa có ACK xác nhận đã tải đúng bản đồ');
  await expect.poll(() => page.evaluate(() => window.robotMapFlow.rosReads)).toBeGreaterThan(0);
  await expect(page.getByTestId('map2d-svg')).toBeVisible();
  await expect(page.getByText('Đang chờ /odom mới sau khi chọn bản đồ.')).toBeVisible();

  await page.evaluate(() => {
    window.robotMapFlow.status = { status: 'sent', mapObserved: false, mapMatched: false,
      odomObserved: false, odomSequence: 0 };
  });
  await choose(page, 'B');
  await expect(page.getByTestId('map2d-svg')).toHaveCount(0);
  await expect(page.getByText('Đang chờ /odom mới sau khi chọn bản đồ.')).toBeVisible();
  const listCallsBeforeRefresh = await page.evaluate(() => window.robotMapFlow.listCalls);
  await page.getByTestId('refresh-robot-maps').click();
  await expect.poll(() => page.evaluate(() => window.robotMapFlow.listCalls))
    .toBeGreaterThan(listCallsBeforeRefresh);
  expect(await page.evaluate(() => window.robotMapFlow.publishes)).toEqual(['a/map.yaml', 'b/map.yaml']);
});

test('a later selection in another window hides the previously observed map', async ({ page }) => {
  await openRemoteNavigation(page);
  await choose(page, 'A');
  await page.evaluate(() => {
    window.robotMapFlow.status = { status: 'observed', mapObserved: true, mapMatched: true,
      odomObserved: true, odomSequence: 1 };
  });
  await expect(page.getByTestId('map2d-svg')).toBeVisible();
  await page.evaluate(() => {
    window.robotMapFlow.status = { status: 'superseded', mapObserved: false, mapMatched: false,
      odomObserved: false, odomSequence: 0 };
  });
  await expect(page.getByTestId('robot-map-selection-status')).toContainText('cửa sổ khác');
  await expect(page.getByTestId('map2d-svg')).toHaveCount(0);
  await expect(page.getByTestId('select-goal-pose')).toBeDisabled();
});

test('deleted map and ROS publish failure keep old map hidden and report error', async ({ page }) => {
  await openRemoteNavigation(page);
  await page.evaluate(() => { window.robotMapFlow.publishError = 'MAP_NOT_FOUND'; });
  await choose(page, 'A');
  await expect(page.getByTestId('robot-map-selection-error')).toContainText('MAP_NOT_FOUND');
  await expect(page.getByTestId('map2d-svg')).toHaveCount(0);
  await page.evaluate(() => { window.robotMapFlow.publishError = 'ROS_UNAVAILABLE'; });
  await choose(page, 'B');
  await expect(page.getByTestId('robot-map-selection-error')).toContainText('ROS_UNAVAILABLE');
  await expect(page.getByTestId('map2d-svg')).toHaveCount(0);
});

test('selection polling pauses hidden, revalidates on focus and ignores replies after leaving', async ({ page }) => {
  await openRemoteNavigation(page);
  await choose(page, 'A');
  await page.evaluate(() => {
    window.robotMapFlow.status = { status: 'observed', mapObserved: true, mapMatched: true,
      odomObserved: true, odomSequence: 1 };
  });
  await expect(page.getByTestId('map2d-svg')).toBeVisible();
  // Let the observed effect finish its immediate check, then verify the slower cadence.
  await page.waitForTimeout(150);
  const checks = await page.evaluate(() => window.robotMapFlow.checks);
  await page.waitForTimeout(2200);
  expect(await page.evaluate(() => window.robotMapFlow.checks)).toBe(checks);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.robotMapFlow.status.status = 'interrupted';
  });
  await page.waitForTimeout(5200);
  expect(await page.evaluate(() => window.robotMapFlow.checks)).toBe(checks);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.getByTestId('map2d-svg')).toHaveCount(0, { timeout: 1500 });
  await expect(page.getByTestId('robot-map-selection-status')).toContainText('gián đoạn');

  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    robotClient.getRobotMapSelection = () => new Promise(resolve => { window.lateSelection = resolve; });
  });
  await choose(page, 'B');
  await page.waitForFunction(() => typeof window.lateSelection === 'function');
  await page.getByRole('tab', { name: 'Tạo bản đồ' }).click();
  await expect(page.getByTestId('mapping-name-input')).toBeVisible();
  await page.evaluate(() => window.lateSelection({ selectionId: 'request-2', mapId: 'b/map.yaml',
    status: 'observed', mapObserved: true, mapMatched: true, odomObserved: true, odomSequence: 1 }));
  await page.getByRole('tab', { name: 'Đi đến đích & trạng thái' }).click();
  await expect(page.getByTestId('robot-map-selection-status')).toHaveCount(0);
  await expect(page.getByTestId('map2d-svg')).toHaveCount(0);
});
