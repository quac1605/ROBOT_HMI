import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createMapPersistence } from '../src/db/mapPersistence.js';
import { createMapGridService } from '../src/services/mapGridService.js';
import { createAssetStore } from '../src/storage/assetStore.js';

const LIST_QUERY = "SELECT metadata FROM map_revisions WHERE status = 'ready' ORDER BY created_at DESC";

function gridFor(mapId, revision) {
  return {
    source: 'mock', mode: 'snapshot', encoding: 'occupancy-0-100-v1',
    context: { kind: 'saved', mapId, mapRevision: revision }, gridRevision: 1,
    grid: {
      header: { frame_id: 'map', stamp: { sec: 0, nanosec: 0 } },
      info: {
        map_load_time: { sec: 0, nanosec: 0 }, width: 2, height: 2,
        resolution: 0.05,
        origin: { position: { x: 0, y: 0, z: 0 },
          orientation: { x: 0, y: 0, z: 0, w: 1 } },
      },
      data: [-1, 0, 100, -1],
    },
  };
}

async function fixture(t, count = 1, readDelayMs = 0) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'robot-hmi-map-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const assetStore = createAssetStore({ dataDir });
  const maps = [];
  const assets = [];
  const grids = new Map();
  for (let i = count; i >= 1; i--) {
    const id = `map-${i}`;
    const revision = `rev-${i}`;
    const grid = gridFor(id, revision);
    grids.set(id, grid);
    const files = [
      { kind: 'grid_json', filename: 'grid.json', data: JSON.stringify(grid) },
      { kind: 'yaml_meta', filename: 'metadata.yaml', data: 'image: grid.json' },
    ];
    for (const file of files) {
      const stored = await assetStore.storeAsset({
        relativeKey: `maps/${id}/${revision}/${file.filename}`, data: file.data,
      });
      assets.push({
        map_id: id, revision, asset_kind: file.kind,
        storage_key: stored.storageKey, sha256: stored.sha256,
        byte_count: stored.byteCount,
      });
    }
    maps.push({
      id, revision, name: `Map ${i}`, status: 'ready', frameId: 'map',
      width: 2, height: 2, resolution: 0.05, origin: { x: 0, y: 0, yaw: 0 },
      assets: files.map(file => ({
        type: file.kind, source: 'mock', storage: 'filesystem', status: 'ready',
      })),
      capabilities: { hasOccupancyGrid: true, hasSlamState: false,
        canResumeMapping: false, canLocalize: true, canNavigate: true },
      createdAt: '2026-10-29T00:00:00.000Z',
    });
  }
  const metrics = { queries: 0, reads: 0, activeReads: 0, maxActiveReads: 0 };
  const readAsset = assetStore.readAsset;
  assetStore.readAsset = async (...args) => {
    metrics.reads++;
    metrics.activeReads++;
    metrics.maxActiveReads = Math.max(metrics.maxActiveReads, metrics.activeReads);
    try {
      if (readDelayMs) await new Promise(resolve => setTimeout(resolve, readDelayMs));
      return await readAsset(...args);
    } finally { metrics.activeReads--; }
  };
  const pool = { async query(sql, params = []) {
    metrics.queries++;
    if (sql === LIST_QUERY) {
      return { rows: maps.map(metadata => ({ metadata })), rowCount: maps.length };
    }
    if (sql.includes('JOIN UNNEST')) {
      assert.match(sql, /JOIN map_revisions m/);
      const requested = new Set(params[0].map((id, index) =>
        JSON.stringify([id, params[1][index]])));
      const rows = assets.filter(asset => requested.has(
        JSON.stringify([asset.map_id, asset.revision]))).map(asset => ({
          ...asset,
          verified_metadata: maps.find(map => map.id === asset.map_id &&
            map.revision === asset.revision),
        }));
      return { rows, rowCount: rows.length };
    }
    if (sql.includes('FROM map_revisions WHERE map_id=$1')) {
      const metadata = maps.find(map => map.id === params[0] && map.revision === params[1]);
      return { rows: metadata ? [{ metadata }] : [], rowCount: Number(Boolean(metadata)) };
    }
    if (sql.includes('FROM map_assets') && sql.includes('WHERE map_id=$1')) {
      const rows = assets.filter(asset => asset.map_id === params[0] &&
        asset.revision === params[1]).map(({ map_id, revision, ...rest }) => rest);
      return { rows, rowCount: rows.length };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  } };
  const mapPersistence = createMapPersistence({ pool, assetStore });
  const mapGridService = createMapGridService({
    pool, mapPersistence, adapter: {}, registry: null, lifecycle: null,
  });
  return { maps, assets, grids, dataDir, metrics, mapPersistence, mapGridService };
}

test('listMaps keeps DB order, verifies every asset and bounds concurrent reads', async t => {
  const { maps, metrics, mapGridService } = await fixture(t, 8, 5);
  const result = await mapGridService.listMaps();
  assert.deepEqual(result, maps);
  assert.equal(metrics.queries, 2);
  assert.equal(metrics.reads, 16);
  assert.ok(metrics.maxActiveReads > 1);
  assert.ok(metrics.maxActiveReads <= 4);
});

test('listMaps fails closed for a missing asset row or missing asset file', async t => {
  const fixtureData = await fixture(t, 2);
  const { assets, dataDir, mapGridService } = fixtureData;
  const missingRow = assets.pop();
  await assert.rejects(mapGridService.listMaps(), error =>
    error.code === 'MAP_ASSET_UNAVAILABLE' && error.status === 503);
  assets.push(missingRow);
  await unlink(path.join(dataDir, 'assets', missingRow.storage_key));
  await assert.rejects(mapGridService.listMaps(), error =>
    error.code === 'MAP_ASSET_UNAVAILABLE' && error.status === 503);
});

test('listMaps and getSavedGrid reject a same-size asset hash mismatch', async t => {
  const { assets, dataDir, mapGridService, mapPersistence } = await fixture(t);
  const grid = assets.find(asset => asset.asset_kind === 'grid_json');
  const filePath = path.join(dataDir, 'assets', grid.storage_key);
  const bytes = await readFile(filePath);
  bytes[bytes.length - 2] ^= 1;
  await writeFile(filePath, bytes);
  await assert.rejects(mapGridService.listMaps(), error =>
    error.code === 'MAP_ASSET_UNAVAILABLE' && error.status === 503);
  await assert.rejects(mapPersistence.getSavedGrid('map-1', 'rev-1'), error =>
    error.code === 'MAP_ASSET_UNAVAILABLE' && error.status === 503);
});

test('saved grid and export return the same content with one verified read per asset', async t => {
  const { maps, grids, metrics, mapPersistence } = await fixture(t);
  const ready = await mapPersistence.getReadyMap('map-1', 'rev-1');
  assert.deepEqual(Object.keys(ready), ['metadata', 'assets']);
  assert.deepEqual(ready.metadata, maps[0]);
  metrics.queries = 0;
  metrics.reads = 0;
  const snapshot = await mapPersistence.getSavedGrid('map-1', 'rev-1');
  assert.deepEqual(snapshot, grids.get('map-1'));
  assert.equal(metrics.queries, 2);
  assert.equal(metrics.reads, 2);
  metrics.queries = 0;
  metrics.reads = 0;
  const bundle = await mapPersistence.exportReadyMapBundle('map-1', 'rev-1');
  assert.deepEqual(bundle.metadata, maps[0]);
  assert.deepEqual(bundle.files.map(file => file.kind), ['grid_json', 'yaml_meta']);
  assert.deepEqual(JSON.parse(Buffer.from(bundle.files[0].dataBase64, 'base64')),
    grids.get('map-1'));
  assert.equal(Buffer.from(bundle.files[1].dataBase64, 'base64').toString(),
    'image: grid.json');
  assert.equal(metrics.queries, 2);
  assert.equal(metrics.reads, 2);
});
