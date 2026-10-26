import { test, expect } from '@playwright/test';

const SVG = '[data-testid="map2d-svg"]';

function parseViewBox(value) {
  const [x, y, w, h] = value.split(/\s+/).map(Number);
  return { x, y, w, h };
}

test('Map2D zooms at the cursor with wheel and pinches without selecting a goal', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(async () => {
    const React = (await import('/node_modules/.vite/deps/react.js')).default;
    const { createRoot } = (await import('/node_modules/.vite/deps/react-dom_client.js')).default;
    const { default: Map2D } = await import('/src/components/map/Map2D.jsx');
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    window.__mapZoomGoals = [];
    createRoot(host).render(React.createElement(Map2D, {
      model: {
        context: { kind: 'saved', mapId: 'gesture-test', mapRevision: 'r1' },
        gridRevision: 1,
        geometry: { frameId: 'map', width: 200, height: 160, resolution: 0.05,
          origin: { x: 0, y: 0, yaw: 0 } },
        objectUrl: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/%3E',
        token: '1',
      },
      tool: 'goal',
      onGoalChange: (goal) => window.__mapZoomGoals.push(goal),
    }));
  });

  const svg = page.locator(SVG);
  await expect(svg).toBeVisible();
  const box = await svg.boundingBox();
  const cursor = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.4 };
  const mapPointAtCursor = () => svg.evaluate((element, point) => {
    const mapped = new DOMPoint(point.x, point.y).matrixTransform(element.getScreenCTM().inverse());
    return { x: mapped.x, y: mapped.y };
  }, cursor);
  const beforePoint = await mapPointAtCursor();
  const before = parseViewBox(await svg.getAttribute('viewBox'));
  await page.mouse.move(cursor.x, cursor.y);
  await page.mouse.wheel(0, -120);
  await expect.poll(async () => parseViewBox(await svg.getAttribute('viewBox')).w).toBeLessThan(before.w);
  const afterPoint = await mapPointAtCursor();
  expect(afterPoint.x).toBeCloseTo(beforePoint.x, 1);
  expect(afterPoint.y).toBeCloseTo(beforePoint.y, 1);

  await page.getByRole('button', { name: 'Khung nhìn vừa bản đồ' }).click();
  const fitted = parseViewBox(await svg.getAttribute('viewBox'));
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  await svg.evaluate((element, { centerX, centerY }) => {
    const send = (type, id, x, y) => element.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerType: 'touch', pointerId: id, isPrimary: id === 1,
      button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
    }));
    send('pointerdown', 1, centerX - 25, centerY);
    send('pointerdown', 2, centerX + 25, centerY);
    send('pointermove', 1, centerX - 50, centerY);
    send('pointermove', 2, centerX + 50, centerY);
    send('pointerup', 1, centerX - 50, centerY);
    send('pointerup', 2, centerX + 50, centerY);
  }, { centerX, centerY });
  await expect.poll(async () => parseViewBox(await svg.getAttribute('viewBox')).w).toBeLessThan(fitted.w);
  expect(await page.evaluate(() => window.__mapZoomGoals)).toEqual([]);

  await svg.evaluate((element, { centerX, centerY }) => {
    const send = (type, x, y) => element.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerType: 'touch', pointerId: 3, isPrimary: true,
      button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
    }));
    send('pointerdown', centerX, centerY);
    send('pointermove', centerX + 30, centerY);
    send('pointerup', centerX + 30, centerY);
  }, { centerX, centerY });
  await expect.poll(() => page.evaluate(() => window.__mapZoomGoals.length)).toBe(1);
});
