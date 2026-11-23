import test from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteTransport } from '../../../frontend/src/clients/remoteTransport.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

class FakeWebSocket {
  static sockets = [];

  constructor(url) {
    this.url = url;
    this.readyState = 0;
    FakeWebSocket.sockets.push(this);
  }

  close() { this.readyState = 3; }
}

for (const { title, response, expected } of [
  {
    title: 'keeps a committed Stop response when /ws disconnects',
    response: () => new Response(JSON.stringify({ mappingSessionId: 'session-1', status: 'stopped' })),
    expected: { mappingSessionId: 'session-1', status: 'stopped' },
  },
  {
    title: 'keeps the backend Stop error when /ws disconnects',
    response: () => new Response(JSON.stringify({ error: {
      code: 'MAPPING_STOP_FAILED', message: 'Stop failed',
    } }), { status: 500 }),
    expected: 'MAPPING_STOP_FAILED',
  },
]) {
  test(`remoteTransport ${title}`, async () => {
    FakeWebSocket.sockets = [];
    const stopStarted = deferred();
    const stopResponse = deferred();
    const transport = createRemoteTransport({
      WebSocketClass: FakeWebSocket,
      fetchImpl: path => {
        if (path === '/api/auth/csrf') {
          return Promise.resolve(new Response(JSON.stringify({ csrfToken: 'a'.repeat(64) })));
        }
        assert.equal(path, '/api/mapping/stop');
        stopStarted.resolve();
        return stopResponse.promise;
      },
    });

    try {
      transport.connectSockets();
      const appSocket = FakeWebSocket.sockets.find(socket => socket.url.endsWith('/ws'));
      assert.ok(appSocket);
      appSocket.onmessage({ data: JSON.stringify({
        version: 1, type: 'transport.hello', connectionId: 'connection-1',
        ownerToken: 'b'.repeat(64), serverBootEpoch: 'boot-1', controlProfile: 'mock',
      }) });
      assert.equal(transport.getStatus(), 'connected');
      const epoch = transport.getConnectionEpoch();
      const request = transport.request('/api/mapping/stop', { method: 'POST' });
      await stopStarted.promise;
      appSocket.onclose();
      assert.equal(transport.getStatus(), 'disconnected');
      assert.ok(transport.getConnectionEpoch() > epoch);
      stopResponse.resolve(response());

      if (typeof expected === 'string') {
        await assert.rejects(request, error => error.code === expected);
      } else {
        assert.deepEqual(await request, expected);
      }
    } finally {
      transport.dispose();
    }
  });
}

test('remoteTransport still rejects a response after auth reset', async () => {
  const started = deferred();
  const received = deferred();
  const transport = createRemoteTransport({
    WebSocketClass: null,
    fetchImpl: () => {
      started.resolve();
      return received.promise;
    },
  });

  try {
    const request = transport.request('/api/robot/state');
    await started.promise;
    transport.resetSession();
    received.resolve(new Response(JSON.stringify({ state: 'old session' })));
    await assert.rejects(request, error => error.code === 'OPERATION_SUPERSEDED');
  } finally {
    transport.dispose();
  }
});
