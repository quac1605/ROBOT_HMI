import assert from 'node:assert/strict';
import test from 'node:test';
import { createSelectedMapService } from '../src/services/selectedMapService.js';

const MAP_NAME = 'Phòng_B2 – Tầng 1';
const SELECTED_HASH = 'a'.repeat(64);
const OLD_HASH = 'b'.repeat(64);

test('a selection queued behind deletion cannot publish the removed map', async () => {
    let finishDelete;
    let deleted = false;
    const sent = [];
    const service = createSelectedMapService({
        catalog: {
            deleteMap: () => new Promise(resolve => { finishDelete = () => {
                deleted = true;
                resolve({ mapId: 'map.yaml', deleted: true });
            }; }),
            resolve: async () => {
                if (deleted) throw Object.assign(new Error('MAP_NOT_FOUND'), { code: 'MAP_NOT_FOUND' });
                return { id: 'map.yaml', name: MAP_NAME, contentHash: SELECTED_HASH };
            },
        },
        publish: value => { sent.push(value); return true; },
        getObservation: () => ({ connected: true }),
    });
    const removal = service.deleteMap('map.yaml');
    await Promise.resolve();
    const choice = service.select('map.yaml');
    const rejected = assert.rejects(choice, { code: 'MAP_NOT_FOUND' });
    finishDelete();
    await removal;
    await rejected;
    assert.deepEqual(sent, []);
});

function fixture() {
    let observation = { connected: true, connectionEpoch: 3, mapSequence: 10,
        mapContentHash: OLD_HASH, odomSequence: 20 };
    const sent = [];
    let delivery = true;
    let catalogHash = SELECTED_HASH;
    const catalog = {
        listMaps: async () => ({ maps: [{ id: 'test/map.yaml', name: 'test' }], invalidCount: 0 }),
        resolve: async mapId => {
            if (mapId !== 'test/map.yaml') throw Object.assign(new Error('MAP_NOT_FOUND'),
                { code: 'MAP_NOT_FOUND', status: 404 });
            return { id: mapId, name: MAP_NAME,
                contentHash: catalogHash };
        },
    };
    let nextId = 0;
    const service = createSelectedMapService({
        catalog,
        publish: name => { sent.push(name); return delivery; },
        getObservation: () => observation,
        newId: () => `selection-${++nextId}`,
    });
    return { service, sent,
        setObservation: patch => { observation = { ...observation, ...patch }; },
        setDelivery: value => { delivery = value; },
        setCatalogHash: value => { catalogHash = value; } };
}

test('selection sends robot YAML path and waits for new /map and /odom on the same connection', async () => {
    const { service, sent, setObservation } = fixture();
    assert.deepEqual(await service.listMaps(), {
        maps: [{ id: 'test/map.yaml', name: 'test' }], invalidCount: 0,
    });
    const selected = await service.select('test/map.yaml');
    assert.deepEqual(selected, { mapId: 'test/map.yaml', selectionId: 'selection-1', status: 'sent' });
    assert.deepEqual(sent, [MAP_NAME]);
    assert.deepEqual(service.getSelection(selected.selectionId), {
        ...selected, mapObserved: false, mapMatched: false, odomObserved: false,
        odomSequence: 0,
    });
    setObservation({ odomSequence: 21 });
    assert.deepEqual(service.getSelection(selected.selectionId), {
        ...selected, mapObserved: false, mapMatched: false, odomObserved: true,
        odomSequence: 21,
    });
    setObservation({ mapSequence: 11 });
    assert.deepEqual(service.getSelection(selected.selectionId), {
        ...selected, mapObserved: true, mapMatched: false, odomObserved: true,
        odomSequence: 21,
    });
    setObservation({ mapSequence: 12, mapContentHash: SELECTED_HASH });
    assert.deepEqual(service.getSelection(selected.selectionId), {
        ...selected, status: 'observed', mapObserved: true, mapMatched: true,
        odomObserved: true, odomSequence: 21,
    });
    setObservation({ odomSequence: 25 });
    assert.equal(service.getSelection(selected.selectionId).odomSequence, 21);
    setObservation({ connected: false, connectionEpoch: 4 });
    assert.equal(service.getSelection(selected.selectionId).status, 'interrupted');
});

test('removed map and failed rosbridge delivery never create a selection', async () => {
    const { service, sent, setDelivery, setObservation, setCatalogHash } = fixture();
    await assert.rejects(service.select('missing/map.yaml'), error => error.code === 'MAP_NOT_FOUND');
    assert.deepEqual(sent, []);
    setCatalogHash(null);
    await assert.rejects(service.select('test/map.yaml'), error => error.code === 'MAP_INVALID');
    assert.deepEqual(sent, []);
    setCatalogHash(SELECTED_HASH);
    setObservation({ connected: false });
    await assert.rejects(service.select('test/map.yaml'), error => error.code === 'ROS_UNAVAILABLE');
    assert.deepEqual(sent, []);
    setObservation({ connected: true });
    setDelivery(false);
    await assert.rejects(service.select('test/map.yaml'), error => error.code === 'ROS_UNAVAILABLE');
    assert.deepEqual(sent, [MAP_NAME]);
    assert.throws(() => service.getSelection('selection-1'), error => error.code === 'MAP_SELECTION_NOT_FOUND');
});

test('a new choice supersedes the previous selection', async () => {
    const { service } = fixture();
    const first = await service.select('test/map.yaml');
    const second = await service.select('test/map.yaml');
    assert.equal(service.getSelection(first.selectionId).status, 'superseded');
    assert.equal(service.getSelection(second.selectionId).status, 'sent');
});
