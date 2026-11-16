// Run against a mock Vite server on 127.0.0.1:4173 with
// VITE_ENABLE_STAGE6_TEST_CONTROLS=true: node --test test/navigationDataLoading.browser.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from '@playwright/test';

const BASE_URL = process.env.HMI_TEST_BASE_URL ?? 'http://127.0.0.1:4173';

async function login(page) {
  await page.goto(`${BASE_URL}/login`);
  await page.locator('#login-username').fill('admin');
  await page.locator('#login-password').fill('demo-only');
  await page.locator('#login-submit-btn').click();
  await page.waitForURL('**/navigation');
}

test('unchanged map catalog does not reload grid, subscription, or raster', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await login(page);
    await page.getByTestId('map2d-raster').waitFor({ state: 'visible' });
    await page.evaluate(async () => {
      const { robotClient } = await import('/src/clients/index.js');
      window.mapAudit = { listMaps: 0, getMapGrid: 0, subscribeMapGrid: 0, mode: 'same' };
      for (const key of Object.keys(window.mapAudit)) {
        if (key === 'mode') continue;
        const original = robotClient[key].bind(robotClient);
        robotClient[key] = (...args) => {
          window.mapAudit[key]++;
          const result = original(...args);
          if (key !== 'listMaps') return result;
          return Promise.resolve(result).then(catalog => catalog.map(map => {
            if (map.id !== 'map-demo') return map;
            if (window.mapAudit.mode === 'geometry') {
              return { ...map, origin: { ...map.origin, x: map.origin.x + 1 } };
            }
            if (window.mapAudit.mode === 'revision') {
              return { ...map, revision: 'rev-next' };
            }
            return map;
          }));
        };
      }
      window.__STAGE6_TEST_CONTROLS__.resetRasterCounters();
    });

    await page.locator('#map-selector-select').click();
    await page.waitForFunction(() => window.mapAudit.listMaps === 1);
    await page.waitForTimeout(350);
    const unchanged = await page.evaluate(() => ({
      ...window.mapAudit,
      raster: window.__STAGE6_TEST_CONTROLS__.getRasterCounters(),
    }));
    assert.equal(unchanged.getMapGrid, 0);
    assert.equal(unchanged.subscribeMapGrid, 0);
    assert.equal(unchanged.raster.createdCount, unchanged.raster.activeCount);

    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.mapAudit.mode = 'geometry'; });
    await page.locator('#map-selector-select').click();
    await page.waitForFunction(() => window.mapAudit.listMaps >= 2 &&
      window.mapAudit.getMapGrid >= 1 &&
      window.mapAudit.subscribeMapGrid >= 1);
    const afterGeometry = await page.evaluate(() => ({ ...window.mapAudit }));

    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.mapAudit.mode = 'revision'; });
    await page.locator('#map-selector-select').click();
    await page.waitForFunction(previous => window.mapAudit.listMaps >= 3 &&
      window.mapAudit.getMapGrid > previous, afterGeometry.getMapGrid);
    const afterRevision = await page.evaluate(() => ({ ...window.mapAudit }));
    assert.ok(afterRevision.subscribeMapGrid > afterGeometry.subscribeMapGrid);
  } finally {
    await browser.close();
  }
});

test('ROS polling pauses for saved views and hidden tabs, then recovers immediately', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`${BASE_URL}/login`);
    await page.evaluate(async () => {
      const { robotClient } = await import('/src/clients/index.js');
      window.rosAudit = { calls: 0, status: 'waiting' };
      robotClient.getRosMap = async () => {
        window.rosAudit.calls++;
        return { status: window.rosAudit.status };
      };
    });
    await page.locator('#login-username').fill('admin');
    await page.locator('#login-password').fill('demo-only');
    await page.locator('#login-submit-btn').click();
    await page.waitForURL('**/navigation');
    await page.waitForFunction(() => window.rosAudit.calls > 0);

    await page.locator('#map-selector-select').click();
    await page.getByRole('option', { name: /Bản đồ mẫu/ }).click();
    const savedCalls = await page.evaluate(() => window.rosAudit.calls);
    await page.waitForTimeout(1300);
    assert.equal(await page.evaluate(() => window.rosAudit.calls), savedCalls);

    await page.locator('#map-selector-select').click();
    await page.getByRole('option', { name: /ROS \/map/ }).click();
    await page.waitForFunction(previous => window.rosAudit.calls > previous, savedCalls,
      { timeout: 800 });
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true, get: () => 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      window.rosAudit.status = 'offline';
    });
    const hiddenCalls = await page.evaluate(() => window.rosAudit.calls);
    await page.waitForTimeout(1300);
    assert.equal(await page.evaluate(() => window.rosAudit.calls), hiddenCalls);

    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true, get: () => 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(previous => window.rosAudit.calls > previous, hiddenCalls,
      { timeout: 800 });
    await page.getByText('Nguồn ROS /map chưa sẵn sàng. Kiểm tra node map và backend.').waitFor();
    await page.evaluate(() => { window.rosAudit.status = 'waiting'; });
    await page.getByText('Đang chờ dữ liệu ROS /map…').waitFor({ timeout: 2500 });

    await page.getByRole('tab', { name: 'Tạo bản đồ' }).click();
    await page.waitForURL('**/mapping');
    await page.evaluate(async () => {
      const { useMappingWorkflowStore } = await import('/src/state/mappingWorkflowStore.js');
      useMappingWorkflowStore.getState().setViewerContext({
        kind: 'saved', mapId: 'map-demo', mapRevision: 'rev-1',
      });
    });
    const mappingSavedCalls = await page.evaluate(() => window.rosAudit.calls);
    await page.waitForTimeout(1300);
    assert.equal(await page.evaluate(() => window.rosAudit.calls), mappingSavedCalls);
  } finally {
    await browser.close();
  }
});

test('remote Mapping reads only ROS map live and still opens saved history', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await login(page);
    await page.getByTestId('map2d-raster').waitFor({ state: 'visible' });
    await page.evaluate(async () => {
      const { robotClient } = await import('/src/clients/index.js');
      const { useMappingWorkflowStore } = await import('/src/state/mappingWorkflowStore.js');
      const session = {
        mappingSessionId: 'source-policy-test', name: 'Nguồn ROS', status: 'mapping',
        startedAt: new Date().toISOString(),
      };
      window.mappingSourceAudit = { gridReads: 0, subscriptions: 0, rosReads: 0, session };
      for (const [method, counter] of [
        ['getMapGrid', 'gridReads'], ['subscribeMapGrid', 'subscriptions'],
      ]) {
        const original = robotClient[method].bind(robotClient);
        robotClient[method] = (...args) => {
          window.mappingSourceAudit[counter]++;
          return original(...args);
        };
      }
      robotClient.kind = 'remote';
      robotClient.getRosMap = async () => {
        window.mappingSourceAudit.rosReads++;
        return { status: 'waiting' };
      };
      useMappingWorkflowStore.getState().setSession(session);
    });

    await page.getByRole('tab', { name: 'Tạo bản đồ' }).click();
    await page.waitForURL('**/mapping');
    // A live remote session waits for its own post-Start map evidence, even
    // before metadata arrives. Keep asserting no fallback mock grid below.
    await page.getByText('Đang chờ bản đồ /map mới của phiên SLAM này…').waitFor();
    await page.waitForFunction(() => window.mappingSourceAudit.rosReads > 0);
    assert.deepEqual(await page.evaluate(() => ({
      gridReads: window.mappingSourceAudit.gridReads,
      subscriptions: window.mappingSourceAudit.subscriptions,
    })), { gridReads: 0, subscriptions: 0 });
    assert.equal(await page.getByTestId('map2d-raster').count(), 0);

    await page.evaluate(async () => {
      const { useMappingWorkflowStore } = await import('/src/state/mappingWorkflowStore.js');
      useMappingWorkflowStore.getState().setSession(null);
      useMappingWorkflowStore.getState().setViewerContext({
        kind: 'saved', mapId: 'map-demo', mapRevision: 'rev-1',
      });
    });
    await page.getByTestId('map2d-raster').waitFor({ state: 'visible' });
    const savedCalls = await page.evaluate(() => ({
      gridReads: window.mappingSourceAudit.gridReads,
      subscriptions: window.mappingSourceAudit.subscriptions,
    }));
    assert.equal(savedCalls.gridReads, 1);
    assert.equal(savedCalls.subscriptions, 1);

    await page.evaluate(async () => {
      const { useMappingWorkflowStore } = await import('/src/state/mappingWorkflowStore.js');
      useMappingWorkflowStore.getState().setSession(window.mappingSourceAudit.session);
    });
    await page.getByText('Đang chờ bản đồ /map mới của phiên SLAM này…').waitFor();
    assert.equal(await page.getByTestId('map2d-raster').count(), 0);
    assert.deepEqual(await page.evaluate(() => ({
      gridReads: window.mappingSourceAudit.gridReads,
      subscriptions: window.mappingSourceAudit.subscriptions,
    })), savedCalls);
  } finally {
    await browser.close();
  }
});
