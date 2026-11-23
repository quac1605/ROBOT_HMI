import test from 'node:test';
import assert from 'node:assert/strict';
import { createTeleopHoldController } from '../src/utils/teleopHoldController.js';

test('turning manual off fences the local velocity loop before lease release', () => {
  const sent = [];
  const stops = [];
  let tick;
  const hold = createTeleopHoldController({
    getLatest: () => ({
      allowed: true, freshnessToken: 'fresh',
      lease: { leaseId: 'lease-1', controlGeneration: 1,
        limits: { maxLinearX: 0.3, maxAngularZ: 0.5 } },
    }),
    sendVelocity: message => sent.push(message),
    requestStop: reason => stops.push(reason),
    setEvery: callback => { tick = callback; return 1; },
    clearEvery: () => {},
  });
  assert.equal(hold.start('keyboard', { linearX: 0.2, angularZ: 0 }), true);
  assert.equal(sent.length, 1);
  hold.cancel();
  tick();
  assert.equal(hold.isActive(), false);
  assert.equal(sent.length, 1);
  assert.deepEqual(stops, []);
  hold.dispose();
});

test('Navigation release sends zero, keeps manual lease, and accepts another gesture', () => {
  const sent = [];
  const stops = [];
  let tick;
  let clearCount = 0;
  const hold = createTeleopHoldController({
    getLatest: () => ({
      allowed: true, freshnessToken: 'fresh',
      lease: { leaseId: 'lease-1', controlGeneration: 1,
        limits: { maxLinearX: 0.3, maxAngularZ: 0.5 } },
    }),
    sendVelocity: message => sent.push(message),
    requestStop: reason => stops.push(reason),
    releaseKeepsLease: true,
    setEvery: callback => { tick = callback; return 1; },
    clearEvery: () => { clearCount += 1; },
  });

  assert.equal(hold.start('pointer:1', { linearX: 0.2, angularZ: 0 }), true);
  assert.equal(hold.stop('POINTER_UP', 'pointer:1'), true);
  assert.equal(hold.isActive(), true); // Zero keepalive vẫn chạy trong lease manual.
  assert.deepEqual(stops, []);
  assert.deepEqual(sent.at(-1), {
    leaseId: 'lease-1', sequence: 2, freshnessToken: 'fresh', linearX: 0, angularZ: 0,
  });

  tick();
  assert.equal(sent.at(-1).sequence, 3);
  assert.equal(sent.at(-1).linearX, 0);
  assert.equal(clearCount, 0);

  assert.equal(hold.start('key:KeyA', { linearX: 0, angularZ: 0.3 }), true);
  assert.deepEqual(sent.at(-1), {
    leaseId: 'lease-1', sequence: 4, freshnessToken: 'fresh', linearX: 0, angularZ: 0.3,
  });
  assert.equal(hold.stop('KEY_UP', 'key:KeyA'), true);
  assert.equal(sent.at(-1).sequence, 5);
  assert.equal(sent.at(-1).angularZ, 0);
  assert.deepEqual(stops, []);

  assert.equal(hold.stop('MANUAL'), true);
  assert.deepEqual(stops, ['MANUAL']);
  assert.equal(clearCount, 1);
  const count = sent.length;
  tick();
  assert.equal(sent.length, count);
  hold.dispose();
});

test('Navigation pointer cancellation zeros velocity without dropping manual; guard loss still stops', () => {
  const sent = [];
  const stops = [];
  let allowed = true;
  let tick;
  const hold = createTeleopHoldController({
    getLatest: () => ({
      allowed, freshnessToken: 'fresh',
      lease: { leaseId: 'lease-1', controlGeneration: 1,
        limits: { maxLinearX: 0.3, maxAngularZ: 0.5 } },
    }),
    sendVelocity: message => sent.push(message),
    requestStop: reason => stops.push(reason),
    releaseKeepsLease: true,
    setEvery: callback => { tick = callback; return 1; },
    clearEvery: () => {},
  });

  assert.equal(hold.start('pointer:2', { linearX: 0.2, angularZ: 0 }), true);
  assert.equal(hold.stop('POINTER_CANCEL', 'pointer:2'), true);
  assert.equal(sent.at(-1).linearX, 0);
  assert.deepEqual(stops, []);

  allowed = false;
  tick();
  assert.deepEqual(stops, ['GUARD_REJECTED']);
  const count = sent.length;
  tick();
  assert.equal(sent.length, count);
  hold.dispose();
});
