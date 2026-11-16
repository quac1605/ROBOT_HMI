// Offline benchmark. Run each case in a fresh process; never loads backend config.
// node --expose-gc docs/test/scripts/benchmark_optimization.mjs ROOT catalog|hash|telemetry
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] || '.');
const scenario = process.argv[3] || 'catalog';
const load = file => import(pathToFileURL(path.join(root, file)));
const samples = [];
async function measure(fn, rounds = 7) {
  await fn(); // Warm filesystem/JIT; measurements are warm-cache, not network mounts.
  for (let i = 0; i < rounds; i++) {
    globalThis.gc?.();
    const cpu = process.cpuUsage();
    const start = performance.now();
    await fn();
    const used = process.cpuUsage(cpu);
    samples.push({ ms: performance.now() - start, cpuMs: (used.user + used.system) / 1000 });
  }
}

if (scenario === 'catalog' || scenario === 'hash') {
  const { createFilesystemMapCatalog } = await load('backend/src/services/filesystemMapCatalog.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hmi-benchmark-'));
  try {
    const size = scenario === 'hash' ? [4000, 3000] : [64, 64];
    const count = scenario === 'catalog' ? 128 : 1;
    const pixels = Buffer.alloc(size[0] * size[1]);
    for (let i = 0; i < pixels.length; i++) pixels[i] = i % 256;
    for (let i = 0; i < count; i++) {
      const folder = path.join(dir, `floor-${i}`);
      await mkdir(folder);
      await writeFile(path.join(folder, 'map.yaml'),
        'image: map.pgm\nresolution: 0.05\norigin: [-1.5, 2.25, 0]\nnegate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n');
      await writeFile(path.join(folder, 'map.pgm'), Buffer.concat([
        Buffer.from(`P5\n${size.join(' ')}\n255\n`), pixels]));
    }
    const catalog = createFilesystemMapCatalog({ catalogRoot: dir });
    let result;
    await measure(async () => { result = scenario === 'catalog'
      ? await catalog.listMaps() : await catalog.resolve('floor-0/map.yaml'); });
    console.log(JSON.stringify({ scenario, dimensions: size, count, samples,
      result: scenario === 'catalog' ? result.maps.length : result.contentHash,
      memory: process.memoryUsage(), maxRssKiB: process.resourceUsage().maxRSS }));
  } finally { await rm(dir, { recursive: true, force: true }); }
} else if (scenario === 'telemetry') {
  const { createSharedRobotState } = await load('frontend/src/clients/sharedRobotState.js');
  const { createBackendRobotState } = await load('backend/src/runtime.js');
  const { RobotStateSchema } = await load('packages/contracts/src/robotState.js');
  const state = RobotStateSchema.parse({ robotId: 'benchmark', mode: 'idle', rosConnected: true,
    localization: { status: 'tracking', reason: null }, activeMap: null,
    activeMappingSessionId: null, activeMissionId: null, motionInhibited: false,
    motionInhibitReason: null, pose: { frameId: 'map', x: 1, y: 2, yaw: 0 },
    poseSourceUpdateAgeMs: 0, velocity: { linearX: 0, angularZ: 0 },
    batteryPercent: 78, physicalEstopActive: false, receivedAt: new Date().toISOString() });
  const stages = {};
  for (const [label, fn] of Object.entries({
    clone: () => structuredClone(state), schema: () => RobotStateSchema.parse(state),
    json: () => JSON.stringify(state),
    mockUpdate4listeners: (() => {
      const shared = createSharedRobotState(state);
      for (let i = 0; i < 4; i++) shared.subscribe(() => {});
      return () => shared.update({ velocity: { linearX: 0.1, angularZ: 0.2 } });
    })(),
    backendUpdate4listeners: (() => {
      const shared = createBackendRobotState();
      shared.update(state);
      for (let i = 0; i < 4; i++) shared.subscribe(() => {});
      return () => shared.update({ velocity: { linearX: 0.1, angularZ: 0.2 } });
    })(),
  })) {
    samples.length = 0;
    await measure(() => { for (let i = 0; i < 10000; i++) fn(); });
    stages[label] = [...samples];
  }
  console.log(JSON.stringify({ scenario, iterations: 10000, stages,
    frameBytes: Buffer.byteLength(JSON.stringify(state)), maxRssKiB: process.resourceUsage().maxRSS }));
} else throw new Error('Unknown benchmark scenario');
