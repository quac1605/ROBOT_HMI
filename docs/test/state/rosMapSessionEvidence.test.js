import test from 'node:test';
import assert from 'node:assert/strict';
import { rosMapMatchesSession } from '../../../frontend/src/utils/rosMapSessionEvidence.js';

const oldMap = 'a'.repeat(32);
const newMap = 'b'.repeat(32);

test('new Start hides previous /map until the observed revision matches', () => {
  assert.equal(rosMapMatchesSession(null, oldMap), false);
  assert.equal(rosMapMatchesSession({
    status: 'pending', odomSeen: false, mapSeen: false, mapRevision: null,
  }, oldMap), false);
  assert.equal(rosMapMatchesSession({
    status: 'pending', odomSeen: true, mapSeen: true, mapRevision: newMap,
  }, oldMap), false);
  assert.equal(rosMapMatchesSession({
    status: 'observed', odomSeen: true, mapSeen: true, mapRevision: newMap,
  }, newMap), true);
  assert.equal(rosMapMatchesSession({
    status: 'interrupted', odomSeen: true, mapSeen: true, mapRevision: newMap,
  }, newMap), false);
});

test('legacy recovered sessions with unknown evidence may show current /map', () => {
  assert.equal(rosMapMatchesSession({
    status: 'unknown', odomSeen: false, mapSeen: false,
  }, oldMap), true);
  assert.equal(rosMapMatchesSession({
    status: 'observed', odomSeen: true, mapSeen: true,
  }, oldMap), true);
});
