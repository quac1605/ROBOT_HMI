import assert from 'node:assert/strict';
import { chmod, lstat, mkdtemp, mkdir, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import { createRosbridgeCommandGateway } from '../src/ros/rosbridgeGateway.js';
import { createFilesystemMapCatalog } from '../src/services/filesystemMapCatalog.js';
import { createSelectedMapService } from '../src/services/selectedMapService.js';
import { hashOccupancyContent } from '../src/services/mapContentHash.js';

const YAML = image => `image: ${image}\nmode: trinary\nresolution: 0.05\n` +
    'origin: [-50.525, -50.525, 0]\nnegate: 0\n' +
    'occupied_thresh: 0.65\nfree_thresh: 0.196\n';

test('occupancy identity uses the worker-compatible binary geometry format', () => {
    assert.equal(hashOccupancyContent(Buffer.from([255, 0, 100, 42]), {
        frameId: 'map', width: 2, height: 2, resolution: 0.05,
        origin: { x: 0, y: 0, yaw: 0 },
    }), 'df2464ef20d6b87d92df257e178b49458fc79541f0abf8d4ff5f7dcbd51f9d0a');
});

test('JS and Python agree on content identity across geometry and UTF-8 frames', async () => {
    const fixtures = [
        { raw: [255, 0, 100, 42, 9, 99], geometry: { frameId: 'map', width: 2, height: 3,
            resolution: 0.03, origin: { x: -50.525, y: 1.25, yaw: 0 } } },
        { raw: [100, 0, 255], geometry: { frameId: 'bản_đồ', width: 3, height: 1,
            resolution: 0.123456789, origin: { x: 123.4, y: -0.5, yaw: 0 } } },
    ];
    const script = `import json, sys
sys.path.insert(0, sys.argv[1])
from test_occupancy_map_worker import load_worker, map_message
worker = load_worker()
results = []
for fixture in json.loads(sys.argv[2]):
    geometry = fixture['geometry']
    message = map_message(bytes(fixture['raw']))
    message.info.width, message.info.height = geometry['width'], geometry['height']
    message.info.resolution = geometry['resolution']
    message.header.frame_id = geometry['frameId']
    message.info.origin.position.x = geometry['origin']['x']
    message.info.origin.position.y = geometry['origin']['y']
    results.append(worker.encode_map(message)['contentHash'])
print(json.dumps(results))`;
    const { stdout } = await promisify(execFile)('python3', ['-B', '-c', script,
        fileURLToPath(new URL('.', import.meta.url)), JSON.stringify(fixtures)]);
    assert.deepEqual(JSON.parse(stdout), fixtures.map(({ raw, geometry }) =>
        hashOccupancyContent(Buffer.from(raw), geometry)));
});

async function fixture(t) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'hmi-map-catalog-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const catalog = createFilesystemMapCatalog({ catalogRoot: root });
    async function save(name, image = 'map.pgm') {
        const folder = path.join(root, name);
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, 'map.yaml'), YAML(image));
        await writeFile(path.join(folder, image), Buffer.from('P5\n1 1\n255\n\0'));
    }
    return { root, catalog, save };
}

test('catalog groups a YAML and its image into one map, sorts by name, and sees a saved map on refresh', async t => {
    const { catalog, save } = await fixture(t);
    assert.deepEqual(await catalog.listMaps(), { maps: [], invalidCount: 0 });
    await save('zeta');
    assert.deepEqual(await catalog.listMaps(), {
        maps: [{ id: 'zeta/map.yaml', name: 'zeta' }], invalidCount: 0,
    });
    await save('alpha');
    assert.deepEqual(await catalog.listMaps(), {
        maps: [
            { id: 'alpha/map.yaml', name: 'alpha' },
            { id: 'zeta/map.yaml', name: 'zeta' },
        ], invalidCount: 0,
    });
    assert.deepEqual(await catalog.resolve('alpha/map.yaml'), {
        id: 'alpha/map.yaml', name: 'alpha',
        contentHash: hashOccupancyContent(Buffer.from([100]), {
            frameId: 'map', width: 1, height: 1, resolution: 0.05,
            origin: { x: -50.525, y: -50.525, yaw: 0 },
        }),
    });
});

test('resolve hashes trinary OccupancyGrid cells in bottom-first row order', async t => {
    const { catalog, root } = await fixture(t);
    const folder = path.join(root, 'rows');
    await mkdir(folder);
    await writeFile(path.join(folder, 'map.yaml'), YAML('map.pgm'));
    await writeFile(path.join(folder, 'map.pgm'), Buffer.concat([
        Buffer.from('P5\n# binary map\n3 2\n255\n'),
        Buffer.from([0, 205, 255, 255, 128, 0]),
    ]));
    const first = await catalog.resolve('rows/map.yaml');
    assert.equal(first.contentHash, hashOccupancyContent(
        Buffer.from([0, 255, 100, 100, 255, 0]), {
            frameId: 'map', width: 3, height: 2, resolution: 0.05,
            origin: { x: -50.525, y: -50.525, yaw: 0 },
        }));
    await writeFile(path.join(folder, 'map.yaml'), YAML('map.pgm').replace('negate: 0', 'negate: 1'));
    const negated = await catalog.resolve('rows/map.yaml');
    assert.equal(negated.contentHash, hashOccupancyContent(
        Buffer.from([100, 255, 0, 0, 100, 100]), {
            frameId: 'map', width: 3, height: 2, resolution: 0.05,
            origin: { x: -50.525, y: -50.525, yaw: 0 },
        }));
    assert.notEqual(negated.contentHash, first.contentHash);
});

test('selection publishes exactly the UI catalog name for YAML/YML and Unicode map folders', async t => {
    const { root, catalog, save } = await fixture(t);
    const published = [];
    const gateway = createRosbridgeCommandGateway({ client: {
        advertise() {}, publish: (topic, message) => { published.push({ topic, message }); return true; },
    } });
    const service = createSelectedMapService({ catalog,
        publish: name => gateway.publishSelectedMap(name),
        getObservation: () => ({ connected: true, connectionEpoch: 1, mapSequence: 0, odomSequence: 0 }),
    });
    for (const id of ['floor.yaml', 'floor.yml', 'FLOOR.YAML', 'FLOOR.YmL']) {
        await writeFile(path.join(root, id), YAML('map.pgm'));
    }
    await writeFile(path.join(root, 'map.pgm'), Buffer.from('P5\n1 1\n255\n\0'));
    await save('Phòng_B2 – Tầng 1');
    const list = await catalog.listMaps();
    assert.equal(list.maps.length, 5);
    for (const entry of list.maps) {
        const selected = await service.select(entry.id);
        assert.equal(selected.mapId, entry.id, 'HTTP identity remains the catalog ID');
        assert.equal(selected.status, 'sent');
        assert.deepEqual(published.at(-1), { topic: '/selected_map',
            message: { data: entry.name } });
    }
    for (const invalid of [null, '', '  ', '/robot/maps/map.yaml', 'C:\\maps\\map.yaml', 'bad\0name', 'x'.repeat(1025)]) {
        assert.throws(() => gateway.publishSelectedMap(invalid), /INVALID_SELECTED_MAP_NAME/);
    }
});

test('odd-height PGM converts the middle row once and revalidates overwritten pixels', async t => {
    const { root, catalog } = await fixture(t);
    await writeFile(path.join(root, 'map.yaml'), YAML('map.pgm'));
    const file = path.join(root, 'map.pgm');
    await writeFile(file, Buffer.concat([Buffer.from('P5\n2 3\n255\n'),
        Buffer.from([0, 255, 205, 128, 255, 0])]));
    const first = await catalog.resolve('map.yaml');
    assert.equal(first.contentHash, hashOccupancyContent(Buffer.from([0, 100, 255, 255, 100, 0]), {
        frameId: 'map', width: 2, height: 3, resolution: 0.05,
        origin: { x: -50.525, y: -50.525, yaw: 0 },
    }));
    await writeFile(file, Buffer.concat([Buffer.from('P5\n2 3\n255\n'), Buffer.alloc(6, 255)]));
    assert.notEqual((await catalog.resolve('map.yaml')).contentHash, first.contentHash);
});

test('catalog skips incomplete maps, temporary YAML files and symlinks', async t => {
    const { catalog, root, save } = await fixture(t);
    await save('good');
    await mkdir(path.join(root, 'incomplete'));
    await writeFile(path.join(root, 'incomplete', 'map.yaml'), YAML('missing.pgm'));
    await mkdir(path.join(root, 'yaml-missing'));
    await writeFile(path.join(root, 'yaml-missing', 'map.pgm'), 'P5\n1 1\n255\n\0');
    await mkdir(path.join(root, 'temp.tmp'));
    await writeFile(path.join(root, 'temp.tmp', 'map.yaml'), YAML('missing.pgm'));
    await writeFile(path.join(root, 'map.partial.yaml'), YAML('missing.pgm'));
    await symlink(path.join(root, 'good'), path.join(root, 'linked-dir'));
    await symlink(path.join(root, 'good', 'map.yaml'), path.join(root, 'linked.yaml'));
    assert.deepEqual(await catalog.listMaps(), {
        maps: [{ id: 'good/map.yaml', name: 'good' }], invalidCount: 2,
    });
});

test('catalog excludes a P5 PGM while its raster is truncated and accepts it after completion', async t => {
    const { catalog, root } = await fixture(t);
    const folder = path.join(root, 'writing');
    await mkdir(folder);
    await writeFile(path.join(folder, 'map.yaml'), YAML('map.pgm'));
    const pgmPath = path.join(folder, 'map.pgm');
    const header = Buffer.from('P5\n# map saver\n3 2\n255\n');
    await writeFile(pgmPath, Buffer.concat([header, Buffer.alloc(5)]));
    assert.deepEqual(await catalog.listMaps(), { maps: [], invalidCount: 1 });
    await assert.rejects(catalog.resolve('writing/map.yaml'), error =>
        error.code === 'MAP_INVALID' && error.status === 409);

    await writeFile(pgmPath, Buffer.concat([header, Buffer.alloc(6)]));
    assert.deepEqual(await catalog.listMaps(), {
        maps: [{ id: 'writing/map.yaml', name: 'writing' }], invalidCount: 0,
    });
    await writeFile(pgmPath, Buffer.concat([header, Buffer.alloc(7)]));
    assert.deepEqual(await catalog.listMaps(), { maps: [], invalidCount: 1 });
});

test('catalog rejects malformed or unsupported map images', async t => {
    const { catalog, root, save } = await fixture(t);
    await save('bad');
    const pgmPath = path.join(root, 'bad', 'map.pgm');
    for (const content of [
        'P2\n1 1\n255\n0',
        'P5\n0 1\n255\n\0',
        'P5\n1 1\n99999\n\0',
        'P5\n1 1\n65535\n\0\0',
        'garbage',
    ]) {
        await writeFile(pgmPath, content);
        assert.deepEqual(await catalog.listMaps(), { maps: [], invalidCount: 1 });
    }
    await writeFile(path.join(root, 'bad', 'map.yaml'), YAML('map.png'));
    await writeFile(path.join(root, 'bad', 'map.png'), 'PNG?');
    assert.deepEqual(await catalog.listMaps(), { maps: [], invalidCount: 1 });
});

test('resolve revalidates deletion and malformed YAML or image at selection time', async t => {
    const { catalog, root, save } = await fixture(t);
    await save('map-a');
    await unlink(path.join(root, 'map-a', 'map.pgm'));
    await assert.rejects(catalog.resolve('map-a/map.yaml'), error =>
        error.code === 'MAP_INVALID' && error.status === 409);
    await writeFile(path.join(root, 'map-a', 'map.pgm'), 'P5\n1 1\n255\n\0');
    await writeFile(path.join(root, 'map-a', 'map.yaml'), YAML('../outside.pgm'));
    await assert.rejects(catalog.resolve('map-a/map.yaml'), error =>
        error.code === 'MAP_INVALID' && error.status === 409);
    await unlink(path.join(root, 'map-a', 'map.yaml'));
    await assert.rejects(catalog.resolve('map-a/map.yaml'), error =>
        error.code === 'MAP_NOT_FOUND' && error.status === 404);
});

test('resolve rejects arbitrary paths and symlink images', async t => {
    const { catalog, root, save } = await fixture(t);
    await save('safe');
    for (const id of ['/tmp/evil.yaml', '../evil.yaml', 'safe/../evil.yaml',
        'safe\\map.yaml', 'safe/.hidden.yaml', 'safe/map.pgm']) {
        await assert.rejects(catalog.resolve(id), error =>
            error.code === 'INVALID_MAP_ID' && error.status === 400);
    }
    await unlink(path.join(root, 'safe', 'map.pgm'));
    await writeFile(path.join(root, 'outside.pgm'), 'P5\n1 1\n255\n\0');
    await symlink(path.join(root, 'outside.pgm'), path.join(root, 'safe', 'map.pgm'));
    await assert.rejects(catalog.resolve('safe/map.yaml'), error =>
        error.code === 'MAP_INVALID' && error.status === 409);
    await unlink(path.join(root, 'safe', 'map.pgm'));
    await mkdir(path.join(root, 'images'));
    await writeFile(path.join(root, 'images', 'map.pgm'), 'P5\n1 1\n255\n\0');
    await symlink(path.join(root, 'images'), path.join(root, 'safe', 'linked-images'));
    await writeFile(path.join(root, 'safe', 'map.yaml'), YAML('linked-images/map.pgm'));
    await assert.rejects(catalog.resolve('safe/map.yaml'), error =>
        error.code === 'MAP_INVALID' && error.status === 409);
});

test('missing and non-directory catalog roots report clear errors', async t => {
    const { root } = await fixture(t);
    const missing = createFilesystemMapCatalog({
        catalogRoot: path.join(root, 'missing'),
    });
    await assert.rejects(missing.listMaps(), error =>
        error.code === 'MAP_CATALOG_NOT_FOUND' && error.status === 404);
    const file = path.join(root, 'not-a-directory');
    await writeFile(file, 'x');
    const unavailable = createFilesystemMapCatalog({ catalogRoot: file });
    await assert.rejects(unavailable.listMaps(), error =>
        error.code === 'MAP_CATALOG_UNAVAILABLE' && error.status === 503);
});

test('unreadable catalog reports an unavailable error', async t => {
    if (process.getuid?.() === 0) return t.skip('root bypasses directory permissions');
    const { root, catalog } = await fixture(t);
    await chmod(root, 0o000);
    try {
        await assert.rejects(catalog.listMaps(), error =>
            error.code === 'MAP_CATALOG_UNAVAILABLE' && error.status === 503);
    } finally {
        await chmod(root, 0o700);
    }
});

test('delete removes the dedicated map bundle, keeps other maps and never follows sidecar symlinks', async t => {
    const { catalog, root, save } = await fixture(t);
    await save('old');
    await save('keep');
    await writeFile(path.join(root, 'old', 'rtabmap.db'), 'old map database');
    await mkdir(path.join(root, 'old', 'do_dac_ve_ban_do'));
    await writeFile(path.join(root, 'old', 'do_dac_ve_ban_do', 'run.log'), 'diagnostics');
    await symlink(path.join(root, 'keep'), path.join(root, 'old', 'linked'));
    assert.deepEqual(await catalog.deleteMap('old/map.yaml'), { mapId: 'old/map.yaml', deleted: true });
    await assert.rejects(lstat(path.join(root, 'old')), { code: 'ENOENT' });
    assert.equal((await catalog.resolve('keep/map.yaml')).name, 'keep');
    assert.deepEqual(await readdir(root), ['keep']);
    await assert.rejects(catalog.deleteMap('old/map.yaml'), { code: 'MAP_NOT_FOUND' });
});

test('delete in a flat or shared catalog preserves images referenced by another YAML', async t => {
    const { catalog, root, save } = await fixture(t);
    await save('shared');
    await writeFile(path.join(root, 'other.yaml'), YAML('shared/map.pgm'));
    await writeFile(path.join(root, 'shared', 'rtabmap.db'), 'keep while folder is shared');
    await catalog.deleteMap('shared/map.yaml');
    assert.equal((await catalog.resolve('other.yaml')).name, 'other');
    assert.equal(await readFile(path.join(root, 'shared', 'rtabmap.db'), 'utf8'), 'keep while folder is shared');
    await catalog.deleteMap('other.yaml');
    await assert.rejects(lstat(path.join(root, 'shared', 'map.pgm')), { code: 'ENOENT' });
    assert.deepEqual(await catalog.listMaps(), { maps: [], invalidCount: 1 });

    await save('two');
    await writeFile(path.join(root, 'two', 'second.YML'), YAML('map.pgm'));
    await catalog.deleteMap('two/map.yaml');
    assert.equal((await catalog.resolve('two/second.YML')).name, 'two / second');
});

test('delete rejects traversal, symlink maps and revoked sessions without removing data', async t => {
    const { catalog, root, save } = await fixture(t);
    await save('safe');
    await symlink(path.join(root, 'safe'), path.join(root, 'alias'));
    for (const mapId of ['../safe/map.yaml', '/tmp/map.yaml', 'safe/../safe/map.yaml', 'safe\\map.yaml']) {
        await assert.rejects(catalog.deleteMap(mapId), { code: 'INVALID_MAP_ID' });
    }
    await assert.rejects(catalog.deleteMap('alias/map.yaml'), { code: 'MAP_INVALID' });
    await assert.rejects(catalog.deleteMap('safe/map.yaml', () => {
        throw Object.assign(new Error('revoked'), { code: 'UNAUTHORIZED', status: 401 });
    }), { code: 'UNAUTHORIZED' });
    assert.equal((await catalog.resolve('safe/map.yaml')).name, 'safe');
    assert.equal((await readdir(root)).some(name => name.startsWith('.hmi-delete-')), false);
});

test('read-only catalog fails delete and preserves the complete map', async t => {
    if (process.getuid?.() === 0) return t.skip('root bypasses directory permissions');
    const { catalog, root, save } = await fixture(t);
    await save('safe');
    await chmod(root, 0o500);
    try {
        await assert.rejects(catalog.deleteMap('safe/map.yaml'), { code: 'MAP_DELETE_FORBIDDEN' });
        assert.equal((await catalog.resolve('safe/map.yaml')).name, 'safe');
    } finally { await chmod(root, 0o700); }
});

test('failed pair deletion restores the YAML when the image directory is read-only', async t => {
    if (process.getuid?.() === 0) return t.skip('root bypasses directory permissions');
    const { catalog, root } = await fixture(t);
    await mkdir(path.join(root, 'images'));
    await writeFile(path.join(root, 'flat.yaml'), YAML('images/map.pgm'));
    await writeFile(path.join(root, 'images', 'map.pgm'), Buffer.from('P5\n1 1\n255\n\0'));
    await chmod(path.join(root, 'images'), 0o500);
    try {
        await assert.rejects(catalog.deleteMap('flat.yaml'), { code: 'MAP_DELETE_FORBIDDEN' });
        assert.equal((await catalog.resolve('flat.yaml')).name, 'flat');
        assert.equal((await readdir(root)).some(name => name.startsWith('.hmi-delete-')), false);
    } finally { await chmod(path.join(root, 'images'), 0o700); }
});

test('rollback preserves a concurrent new save instead of overwriting it with the old YAML', async t => {
    const { catalog, root } = await fixture(t);
    await writeFile(path.join(root, 'flat.yaml'), YAML('flat.pgm'));
    await writeFile(path.join(root, 'flat.pgm'), Buffer.from('P5\n1 1\n255\n\0'));
    let checks = 0;
    await assert.rejects(catalog.deleteMap('flat.yaml', () => {
        if (++checks !== 3) return; // YAML moved; the image has not moved yet.
        writeFileSync(path.join(root, 'flat.yaml'), 'new save');
        throw Object.assign(new Error('revoked'), { code: 'SESSION_REVOKED', status: 401 });
    }), { code: 'SESSION_REVOKED' });
    assert.equal(await readFile(path.join(root, 'flat.yaml'), 'utf8'), 'new save');
    const retained = (await readdir(root)).find(name => name.startsWith('.hmi-delete-'));
    assert.ok(retained, 'the old data stays available for manual recovery');
    assert.equal(await readFile(path.join(root, retained, '0'), 'utf8'), YAML('flat.pgm'));
    assert.equal((await lstat(path.join(root, 'flat.pgm'))).isFile(), true);
});
