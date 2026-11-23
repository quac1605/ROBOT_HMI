import assert from 'node:assert/strict';
import test from 'node:test';
import { createHttpWsRobotClient } from '../src/clients/httpWsRobotClient.js';

test('remote map deletion sends the catalog ID with DELETE and CSRF, and exposes permission errors', async () => {
  const calls = [];
  let forbidden = false;
  const token = 'a'.repeat(64);
  const client = createHttpWsRobotClient({ WebSocketClass: null, fetchImpl: async (url, options) => {
    calls.push({ url, ...options });
    if (url === '/api/auth/session') return Response.json({ user: { id: '1', username: 'admin' } });
    if (url === '/api/auth/csrf') return Response.json({ csrfToken: token });
    assert.equal(url, '/api/navigation/maps');
    assert.equal(options.method, 'DELETE');
    assert.equal(options.headers.get('X-CSRF-Token'), token);
    assert.equal(options.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(options.body), { mapId: 'tầng 1/map.yaml' });
    return forbidden
      ? Response.json({ error: { code: 'MAP_DELETE_FORBIDDEN', message: 'MAP_DELETE_FORBIDDEN' },
        requestId: 'delete-test' }, { status: 403 })
      : Response.json({ mapId: 'tầng 1/map.yaml', deleted: true });
  } });
  try {
    await assert.rejects(client.deleteRobotMap({ mapId: 'tầng 1/map.yaml' }), { code: 'UNAUTHENTICATED' });
    assert.equal(calls.length, 0);
    await client.getSession();
    assert.deepEqual(await client.deleteRobotMap({ mapId: 'tầng 1/map.yaml' }),
      { mapId: 'tầng 1/map.yaml', deleted: true });
    forbidden = true;
    await assert.rejects(client.deleteRobotMap({ mapId: 'tầng 1/map.yaml' }),
      { code: 'MAP_DELETE_FORBIDDEN', status: 403 });
    assert.equal(calls.filter(call => call.method === 'DELETE').length, 2, 'no automatic destructive retry');
  } finally { client.dispose(); }
});
