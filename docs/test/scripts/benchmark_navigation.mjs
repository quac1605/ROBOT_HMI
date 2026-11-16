// Against a MOCK Vite server with stage6 controls. Does not use ROS/backend.
// HMI_TEST_BASE_URL=http://127.0.0.1:4173 node docs/test/scripts/benchmark_navigation.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(fileURLToPath(new URL('../../../frontend/package.json', import.meta.url)));
const { chromium } = require('@playwright/test');
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto((process.env.HMI_TEST_BASE_URL || 'http://127.0.0.1:4173') + '/login');
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    if (robotClient.kind !== 'mock') throw new Error('BENCHMARK_REQUIRES_MOCK_VITE');
    robotClient.kind = 'remote';
    window.optimization = { selection: 0, metadata: 0, images: 0 };
    robotClient.listRobotMaps = async () => ({ maps: [{ id: 'test/map.yaml', name: 'test' }], invalidCount: 0 });
    robotClient.selectRobotMap = async () => ({ mapId: 'test/map.yaml', selectionId: 'measure', status: 'sent' });
    robotClient.getRobotMapSelection = async () => {
      window.optimization.selection++;
      return { mapId: 'test/map.yaml', selectionId: 'measure', status: 'observed',
        mapObserved: true, mapMatched: true, odomObserved: true, odomSequence: 1 };
    };
    robotClient.getRosMap = async () => {
      window.optimization.metadata++;
      return { status: 'ready', revision: 'a'.repeat(32), geometry: {
        frameId: 'map', width: 1, height: 1, resolution: 0.1, origin: { x: 0, y: 0, yaw: 0 },
      } };
    };
  });
  let images = 0;
  await page.route('**/api/ros-map/image?*', route => {
    images++;
    return route.fulfill({ contentType: 'image/png', body: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=', 'base64') });
  });
  await page.locator('#login-username').fill('admin');
  await page.locator('#login-password').fill('demo-only');
  await page.locator('#login-submit-btn').click();
  await page.locator('#map-selector-select').click();
  await page.getByRole('option', { name: 'test', exact: true }).click();
  await page.getByTestId('confirm-robot-map').click();
  await page.getByTestId('map2d-svg').waitFor();
  await page.waitForTimeout(500);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const initial = await page.evaluate(() => ({ ...window.optimization }));
  await page.evaluate(async () => {
    const { useRobotStore } = await import('/src/stores/robotStore.js');
    for (let i = 0; i < 40; i++) {
      const store = useRobotStore.getState();
      store.accept({ ...store.snapshot, velocity: { linearX: i / 100, angularZ: 0 },
        receivedAt: new Date().toISOString() });
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  });
  const coverage = await cdp.send('Profiler.takePreciseCoverage');
  await cdp.send('Profiler.stopPreciseCoverage');
  const renders = coverage.result.filter(entry => entry.url.includes('/pages/NavigationPage.jsx'))
    .flatMap(entry => entry.functions).filter(fn => fn.functionName === 'NavigationPage')
    .reduce((sum, fn) => sum + fn.ranges[0].count, 0);
  const start = await page.evaluate(() => ({ ...window.optimization }));
  await page.waitForTimeout(15000);
  const visible = await page.evaluate(() => ({ ...window.optimization }));
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(6000);
  const hidden = await page.evaluate(() => ({ ...window.optimization }));
  console.log(JSON.stringify({ rendersFor40TelemetryUpdates: renders, initial,
    visible15s: { selection: visible.selection - start.selection, metadata: visible.metadata - start.metadata },
    hidden6s: { selection: hidden.selection - visible.selection, metadata: hidden.metadata - visible.metadata }, images }));
} finally { await browser.close(); }
