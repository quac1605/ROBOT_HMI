import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createRosMapService } from '../src/ros/rosMapService.js';

function workerMessage(revision, contentHash = 'c'.repeat(64)) {
    return JSON.stringify({
        revision,
        contentHash,
        geometry: {
            frameId: 'map', width: 1, height: 1, resolution: 0.05,
            origin: { x: 0, y: 0, yaw: 0 },
        },
        stamp: { sec: 1, nanosec: 0 },
        mapLoadTime: { sec: 1, nanosec: 0 },
        counts: { unknown: 0, free: 1, occupied: 0, other: 0 },
        pngBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
    }) + '\n';
}

test('keeps recent /map images across metadata/image races and clears them when publisher is lost', () => {
    let clock = 100;
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    const service = createRosMapService({
        enabled: true, spawnImpl: () => child, logger: { info() {}, warn() {} },
        now: () => clock,
    });
    service.start();
    assert.deepEqual(service.getMetadata(), { status: 'waiting', receivedAgeMs: null });

    const first = 'a'.repeat(32);
    const second = 'b'.repeat(32);
    assert.equal(service.getObservationSequence(), 0);
    child.stdout.write(workerMessage(first));
    assert.equal(service.getMetadata().revision, first);
    assert.equal(service.getContentHash(), 'c'.repeat(64));
    assert.equal(service.getObservationSequence(), 1);
    clock += 3000;
    // A publisher can remain registered while sending nothing. Ready does not
    // imply fresh, and querying metadata must not renew the ROS receipt time.
    assert.equal(service.getMetadata().receivedAgeMs, 3000);
    assert.equal(service.getMetadata().receivedAgeMs, 3000);
    child.stdout.write('{"type":"map_observed"}\n');
    assert.equal(service.getMetadata().receivedAgeMs, 0);
    assert.equal(service.getObservationSequence(), 2);
    assert.equal(service.getContentHash(), 'c'.repeat(64));
    child.stdout.write(workerMessage(second, 'd'.repeat(64)));
    assert.equal(service.getMetadata().revision, second);
    assert.equal(service.getContentHash(), 'd'.repeat(64));
    assert.equal(service.getObservationSequence(), 3);
    assert.ok(service.getImage(first));
    assert.ok(service.getImage(second));

    child.stdout.write('{"type":"source_lost"}\n');
    clock += 3500;
    assert.deepEqual(service.getMetadata(), { status: 'waiting', receivedAgeMs: 3500 });
    assert.equal(service.getContentHash(), null);
    assert.equal(service.getImage(first), null);
    assert.equal(service.getImage(second), null);
    // A duplicate without a validated current map is not fresh evidence.
    child.stdout.write('{"type":"map_observed"}\n');
    assert.equal(service.getMetadata().receivedAgeMs, 3500);
    child.stdout.write(workerMessage(second));
    assert.equal(service.getMetadata().receivedAgeMs, 0);
    assert.equal(service.getMetadata().status, 'ready');
    service.dispose();
});

test('invalid maps and worker exit do not renew the age of the last valid ROS message', () => {
    let clock = 100;
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    const service = createRosMapService({
        enabled: true, spawnImpl: () => child, now: () => clock,
    });
    service.start();
    child.stdout.write(workerMessage('a'.repeat(32)));
    clock += 3000;
    child.stdout.write('{"revision":"invalid"}\n');
    assert.equal(service.getMetadata().receivedAgeMs, 3000);
    child.emit('exit', 1, null);
    assert.deepEqual(service.getMetadata(), { status: 'offline', receivedAgeMs: 3000 });
    assert.equal(service.getContentHash(), null);
    service.dispose();
});
