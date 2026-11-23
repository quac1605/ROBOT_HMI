import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createWhepReader } from '../src/clients/whepReader.js';

test('closing during WHEP POST deletes its late session exactly once and stops late tracks', async t => {
  const originalPeer = globalThis.RTCPeerConnection;
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.RTCPeerConnection = originalPeer; globalThis.fetch = originalFetch; });
  let peer, finishPost;
  const calls = [];
  globalThis.RTCPeerConnection = class {
    constructor() { peer = this; this.iceGatheringState = 'complete'; this.closes = 0; }
    addTransceiver() {}
    async createOffer() { return { type: 'offer', sdp: 'test' }; }
    async setLocalDescription(offer) { this.localDescription = offer; }
    async setRemoteDescription() { throw new Error('closed reader must not accept SDP'); }
    close() { this.closes++; }
  };
  globalThis.fetch = (url, options) => {
    calls.push({ url, options });
    if (options.method === 'POST') return new Promise(resolve => { finishPost = resolve; });
    return Promise.resolve({ ok: true });
  };
  const reader = createWhepReader({ url: 'https://camera.test/front/whep', token: 'test-grant',
    onStream() { assert.fail('closed reader must not deliver streams'); },
    onError() { assert.fail('closing is not a camera failure'); } });
  await setImmediate();
  assert.equal(calls.length, 1);
  reader.close(); reader.close();
  assert.equal(calls[0].options.signal.aborted, true);
  finishPost({ status: 201, headers: new Headers({ Location: '/front/whep/session-1' }),
    text() { assert.fail('closed reader must not read SDP body'); } });
  await setImmediate();
  assert.equal(peer.closes, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://camera.test/front/whep/session-1');
  assert.equal(calls[1].options.method, 'DELETE');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer test-grant');
  let stops = 0;
  peer.ontrack({ track: { stop() { stops++; } } });
  assert.equal(stops, 1);
});
