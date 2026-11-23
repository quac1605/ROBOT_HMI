import assert from 'node:assert/strict';
import test from 'node:test';
import { createHttpWsRobotClient } from '../src/clients/httpWsRobotClient.js';

const ready = {
  status: 'ready', topic: '/map', revision: 'a'.repeat(32),
  geometry: { frameId: 'map', width: 2, height: 2, resolution: 0.05,
    origin: { x: 0, y: 0, yaw: 0 } },
  stamp: { sec: 1, nanosec: 0 }, mapLoadTime: { sec: 1, nanosec: 0 },
  counts: { unknown: 0, free: 4, occupied: 0, other: 0 },
};

test('remote /map accepts backend receivedAgeMs in ready and waiting responses', async () => {
  let metadata = { status: 'waiting', receivedAgeMs: null };
  const client = createHttpWsRobotClient({ WebSocketClass: null,
    fetchImpl: async url => {
      if (url === '/api/auth/session') return Response.json({ user: { id: '1', username: 'admin' } });
      assert.equal(url, '/api/ros-map');
      return Response.json(metadata);
    },
  });
  try {
    await client.getSession();
    assert.deepEqual(await client.getRosMap(), metadata);
    metadata = { ...ready, receivedAgeMs: 3500 };
    assert.deepEqual(await client.getRosMap(), metadata);
    metadata = { status: 'offline', receivedAgeMs: 5000 };
    assert.deepEqual(await client.getRosMap(), metadata);
    // Older backends did not include the arrival age.
    metadata = ready;
    assert.deepEqual(await client.getRosMap(), ready);
  } finally { client.dispose(); }
});

test('remote /map still rejects malformed arrival age', async () => {
  const client = createHttpWsRobotClient({ WebSocketClass: null,
    fetchImpl: async url => url === '/api/auth/session'
      ? Response.json({ user: { id: '1', username: 'admin' } })
      : Response.json({ ...ready, receivedAgeMs: -1 }),
  });
  try {
    await client.getSession();
    await assert.rejects(client.getRosMap(), error =>
      error.issues?.some(issue => issue.path.join('.') === 'receivedAgeMs'));
  } finally { client.dispose(); }
});
