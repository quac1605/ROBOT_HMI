import { test, expect } from '@playwright/test';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const C = 'c'.repeat(32);

async function openRemoteMapping(page) {
  await page.goto('/mapping');
  await page.locator('#login-username').fill('admin');
  await page.locator('#login-password').fill('demo-only');
  await page.locator('#login-submit-btn').click();
  await expect(page.getByTestId('mapping-start-button')).toBeVisible();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 16, 16);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const images = { requests: [], fail: false, hold: null, held: null };
  const reply = { contentType: 'image/png', body: Buffer.from(png, 'base64') };
  await page.route('**/api/ros-map/image?*', async route => {
    const revision = new URL(route.request().url()).searchParams.get('revision');
    images.requests.push(revision);
    if (images.fail) {
      images.fail = false;
      await route.fulfill({ status: 409, body: 'map unavailable' });
    } else if (images.hold === revision) {
      images.held = () => route.fulfill(reply).catch(() => {});
    } else await route.fulfill(reply);
  });
  await page.evaluate(async revision => {
    const { robotClient } = await import('/src/clients/index.js');
    const originalSession = robotClient.getActiveMappingSession.bind(robotClient);
    robotClient.kind = 'remote';
    window.mapFlow = { revision, status: 'ready', heartbeat: true, calls: 0,
      lastReceivedAt: performance.now(), evidenceRevision: revision, evidenceStatus: 'observed' };
    robotClient.getActiveMappingSession = async () => ({
      ...await originalSession(),
      startEvidence: {
        status: window.mapFlow.evidenceStatus, odomSeen: true,
        mapSeen: Boolean(window.mapFlow.evidenceRevision),
        mapRevision: window.mapFlow.evidenceRevision,
      },
    });
    robotClient.getRosMap = async () => {
      const flow = window.mapFlow;
      flow.calls++;
      if (flow.heartbeat) flow.lastReceivedAt = performance.now();
      if (flow.reject) throw new Error('temporary HTTP failure');
      return {
        status: flow.status, receivedAgeMs: performance.now() - flow.lastReceivedAt,
        ...(flow.status === 'ready' ? { revision: flow.revision,
          geometry: { frameId: 'map', width: 16, height: 16, resolution: 0.1,
            origin: { x: 0, y: 0, yaw: 0 } } } : {}),
      };
    };
  }, A);
  await start(page, 'Map giữ ảnh');
  await expect(page.getByTestId('map2d-raster')).toHaveAttribute('href', /^blob:/);
  await page.getByTestId('map2d-svg').evaluate(svg => { window.originalMapSvg = svg; });
  return images;
}

async function start(page, name) {
  await page.getByLabel('Tên bản đồ').fill(name);
  await page.getByTestId('mapping-start-button').click();
  await expect(page.getByTestId('mapping-stop-button')).toBeEnabled();
}

async function gap(page, status = 'waiting') {
  await page.evaluate(status => {
    Object.assign(window.mapFlow, { status, heartbeat: false,
      lastReceivedAt: performance.now(), evidenceRevision: null });
    document.dispatchEvent(new Event('visibilitychange'));
  }, status);
}

test('short /map gaps keep the same viewer and zoom; after 3s warning is below the retained frame', async ({ page }) => {
  await openRemoteMapping(page);
  const map = page.getByTestId('map2d-svg');
  await map.hover();
  await page.mouse.wheel(0, -100);
  const view = await map.getAttribute('viewBox');
  const href = await page.getByTestId('map2d-raster').getAttribute('href');
  await gap(page);
  await page.waitForTimeout(1200);
  await expect(map).toBeVisible();
  await expect(map).toHaveAttribute('viewBox', view);
  await expect(page.getByTestId('map2d-raster')).toHaveAttribute('href', href);
  await expect(page.getByTestId('mapping-ros-map-warning')).toHaveCount(0);
  await expect(page.getByTestId('mapping-ros-map-warning')).toContainText('3 giây', { timeout: 3500 });
  await expect(page.getByTestId('map2d-raster')).toHaveAttribute('href', href);
  expect(await map.evaluate(svg => svg === window.originalMapSvg)).toBe(true);
  const mapBox = await map.boundingBox();
  const warningBox = await page.getByTestId('mapping-ros-map-warning').boundingBox();
  expect(warningBox.y).toBeGreaterThanOrEqual(mapBox.y + mapBox.height);

  await page.evaluate(revision => Object.assign(window.mapFlow, {
    status: 'ready', heartbeat: true, evidenceRevision: revision,
  }), A);
  await expect(page.getByTestId('mapping-ros-map-warning')).toHaveCount(0);
  await expect(map).toHaveAttribute('viewBox', view);
  expect(await map.evaluate(svg => svg === window.originalMapSvg)).toBe(true);
});

test('silent publisher and HTTP outage are timed by ROS arrival; unchanged messages restore freshness without PNG reload', async ({ page }) => {
  const images = await openRemoteMapping(page);
  const initialRequests = images.requests.length;
  await page.evaluate(() => Object.assign(window.mapFlow, {
    heartbeat: false, lastReceivedAt: performance.now(),
  }));
  await expect(page.getByTestId('mapping-ros-map-warning')).toContainText('3 giây', { timeout: 5000 });
  await expect(page.getByTestId('map2d-raster')).toBeVisible();
  expect(images.requests.length).toBe(initialRequests);
  await page.evaluate(() => { window.mapFlow.heartbeat = true; });
  await expect(page.getByTestId('mapping-ros-map-warning')).toHaveCount(0);
  expect(images.requests.length).toBe(initialRequests);

  await page.evaluate(() => Object.assign(window.mapFlow, { reject: true, heartbeat: false }));
  await page.waitForTimeout(1000);
  await expect(page.getByTestId('mapping-ros-map-warning')).toHaveCount(0);
  await expect(page.getByTestId('mapping-ros-map-warning')).toContainText('3 giây', { timeout: 4000 });
  await expect(page.getByTestId('map2d-raster')).toBeVisible();
});

test('revision polling skew and failed/slow PNG never remove the decoded frame', async ({ page }) => {
  const images = await openRemoteMapping(page);
  const href = await page.getByTestId('map2d-raster').getAttribute('href');
  await page.evaluate(revision => { window.mapFlow.revision = revision; }, B);
  await page.waitForTimeout(1300);
  await expect(page.getByTestId('map2d-raster')).toHaveAttribute('href', href);
  expect(images.requests).not.toContain(B);

  images.fail = true;
  images.hold = B;
  await page.evaluate(revision => { window.mapFlow.evidenceRevision = revision; }, B);
  await expect(page.getByTestId('mapping-ros-map-warning')).toContainText('giữ bản đồ gần nhất');
  await expect.poll(() => Boolean(images.held)).toBe(true);
  await expect(page.getByTestId('map2d-raster')).toHaveAttribute('href', href);
  expect(await page.getByTestId('map2d-svg').evaluate(svg => svg === window.originalMapSvg)).toBe(true);
  await images.held();
  await expect(page.getByTestId('map2d-raster')).not.toHaveAttribute('href', href);
  await expect(page.getByTestId('mapping-ros-map-warning')).toHaveCount(0);
  expect(await page.evaluate(async url => {
    try { await fetch(url); return true; } catch { return false; }
  }, href)).toBe(false);
});

test('a slow PNG completes while newer maps queue without cancelling or blanking the viewer', async ({ page }) => {
  const images = await openRemoteMapping(page);
  const originalHref = await page.getByTestId('map2d-raster').getAttribute('href');
  images.hold = B;
  await page.evaluate(revision => Object.assign(window.mapFlow, {
    revision, evidenceRevision: revision,
  }), B);
  await expect.poll(() => Boolean(images.held)).toBe(true);
  const finishB = images.held;
  await page.evaluate(revision => Object.assign(window.mapFlow, {
    revision, evidenceRevision: revision,
  }), C);
  await page.waitForTimeout(1300);
  expect(images.requests).toEqual([A, B]);
  await expect(page.getByTestId('map2d-raster')).toHaveAttribute('href', originalHref);
  images.hold = C;
  images.held = null;
  await finishB();
  await expect.poll(() => Boolean(images.held)).toBe(true);
  await expect(page.getByTestId('map2d-raster')).not.toHaveAttribute('href', originalHref);
  const secondHref = await page.getByTestId('map2d-raster').getAttribute('href');
  await images.held();
  await expect(page.getByTestId('map2d-raster')).not.toHaveAttribute('href', secondHref);
  expect(images.requests).toEqual([A, B, C]);
  expect(await page.getByTestId('map2d-svg').evaluate(svg => svg === window.originalMapSvg)).toBe(true);
});

test('Stop/new Start discards retained frames and late PNGs; leaving the page stops metadata polling', async ({ page }) => {
  const images = await openRemoteMapping(page);
  const oldHref = await page.getByTestId('map2d-raster').getAttribute('href');
  images.hold = B;
  await page.evaluate(revision => Object.assign(window.mapFlow, {
    revision, evidenceRevision: revision,
  }), B);
  await expect.poll(() => Boolean(images.held)).toBe(true);
  await page.getByTestId('mapping-stop-button').click();
  await expect(page.getByTestId('mapping-start-button')).toBeVisible();
  await expect(page.getByTestId('map2d-raster')).toHaveCount(0);
  await page.evaluate(() => Object.assign(window.mapFlow, {
    evidenceStatus: 'pending', evidenceRevision: null,
  }));
  await start(page, 'Map phiên tiếp theo');
  await images.held();
  await page.waitForTimeout(1200);
  await expect(page.getByTestId('map2d-raster')).toHaveCount(0);
  expect(await page.evaluate(async url => {
    try { await fetch(url); return true; } catch { return false; }
  }, oldHref)).toBe(false);
  await page.evaluate(revision => Object.assign(window.mapFlow, {
    revision, evidenceRevision: revision, evidenceStatus: 'observed',
  }), C);
  await expect(page.getByTestId('map2d-raster')).toHaveAttribute('href', /^blob:/);
  await page.evaluate(async () => {
    const { robotClient } = await import('/src/clients/index.js');
    robotClient.listRobotMaps = async () => ({ maps: [], invalidCount: 0 });
  });
  await page.getByRole('tab', { name: 'Đi đến đích & trạng thái' }).click();
  await expect(page.getByTestId('refresh-robot-maps')).toBeVisible();
  const calls = await page.evaluate(() => window.mapFlow.calls);
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => window.mapFlow.calls)).toBe(calls);
});

test('a hung PNG times out and retries while keeping the previous image visible', async ({ page }) => {
  const images = await openRemoteMapping(page);
  const href = await page.getByTestId('map2d-raster').getAttribute('href');
  images.hold = B;
  await page.evaluate(revision => Object.assign(window.mapFlow, {
    revision, evidenceRevision: revision,
  }), B);
  await expect.poll(() => Boolean(images.held)).toBe(true);
  images.hold = null; // Let the retry succeed; the first response never arrives.
  await expect(page.getByTestId('map2d-raster')).toHaveAttribute('href', href);
  await expect(page.getByTestId('map2d-raster')).not.toHaveAttribute('href', href, { timeout: 14000 });
  expect(images.requests).toEqual([A, B, B]);
  expect(await page.getByTestId('map2d-svg').evaluate(svg => svg === window.originalMapSvg)).toBe(true);
  await images.held();
});

test('returning to the in-flight revision replaces an older queued revision', async ({ page }) => {
  const images = await openRemoteMapping(page);
  images.hold = B;
  await page.evaluate(revision => Object.assign(window.mapFlow, {
    revision, evidenceRevision: revision,
  }), B);
  await expect.poll(() => Boolean(images.held)).toBe(true);
  await page.evaluate(revision => Object.assign(window.mapFlow, {
    revision, evidenceRevision: revision,
  }), C);
  await page.waitForTimeout(1300);
  await page.evaluate(revision => Object.assign(window.mapFlow, {
    revision, evidenceRevision: revision,
  }), B);
  await page.waitForTimeout(1300);
  const href = await page.getByTestId('map2d-raster').getAttribute('href');
  await images.held();
  await expect(page.getByTestId('map2d-raster')).not.toHaveAttribute('href', href);
  await page.waitForTimeout(1200);
  expect(images.requests).toEqual([A, B]);
});
