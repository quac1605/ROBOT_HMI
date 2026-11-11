import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleIncomingJob,
  observedJobs,
  trackAcceptedJob,
  useMappingWorkflowStore,
} from '../../../frontend/src/state/mappingWorkflowStore.js';

function resetStore() {
  observedJobs.clear();
  useMappingWorkflowStore.getState().reset();
}

function neverSettles() {
  return new Promise(() => {});
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test.afterEach(resetStore);

test('accepted Start tạo session starting đồng bộ và giữ chính xác tên người dùng', () => {
  resetStore();
  const client = {
    getActiveMappingSession: neverSettles,
    getJob: neverSettles,
  };

  void trackAcceptedJob(
    { mappingSessionId: 'sess-start', jobId: 'job-start', status: 'accepted' },
    'start_mapping',
    'req-start',
    client,
    useMappingWorkflowStore,
    { name: 'Kho tầng 1' }
  );

  const state = useMappingWorkflowStore.getState();
  assert.equal(state.processing, true);
  assert.equal(state.session?.status, 'starting');
  assert.equal(state.session?.name, 'Kho tầng 1');
  assert.equal(state.viewerContext?.mappingSessionId, 'sess-start');
});

test('start completed không thay tên phiên bằng giá trị mặc định', () => {
  resetStore();
  useMappingWorkflowStore.getState().selectTrackedJob({
    jobId: 'job-complete',
    type: 'start_mapping',
    requestId: 'req-complete',
    mappingName: 'Bản đồ chính xác',
    acceptedSession: {
      mappingSessionId: 'sess-complete',
      name: 'Bản đồ chính xác',
      status: 'starting',
      startedAt: new Date().toISOString(),
    },
  });

  handleIncomingJob({
    jobId: 'job-complete',
    type: 'start_mapping',
    status: 'completed',
    result: { mappingSessionId: 'sess-complete' },
    error: null,
    createdAt: new Date().toISOString(),
  }, useMappingWorkflowStore);

  const state = useMappingWorkflowStore.getState();
  assert.equal(state.session?.status, 'mapping');
  assert.equal(state.session?.name, 'Bản đồ chính xác');
  assert.equal(state.processing, false);
});

test('start terminal qua WS thắng REST session starting cũ và GET job 404', async () => {
  resetStore();
  const sessionReply = deferred();
  const jobReply = deferred();
  const now = new Date().toISOString();
  const tracking = trackAcceptedJob(
    { mappingSessionId: 'sess-race', jobId: 'job-race', status: 'accepted' },
    'start_mapping', 'req-race', {
      getActiveMappingSession: () => sessionReply.promise,
      getJob: () => jobReply.promise,
    }, useMappingWorkflowStore, { name: 'Map thật' }
  );

  handleIncomingJob({
    jobId: 'job-race', type: 'start_mapping', status: 'completed',
    result: { mappingSessionId: 'sess-race' }, error: null, createdAt: now,
  });
  sessionReply.resolve({ session: {
    mappingSessionId: 'sess-race', name: 'Map thật', status: 'starting', startedAt: now,
  } });
  jobReply.reject(Object.assign(new Error('stale 404'), { code: 'JOB_NOT_FOUND' }));
  await tracking;

  const state = useMappingWorkflowStore.getState();
  assert.equal(state.session?.status, 'mapping');
  assert.equal(state.processing, false);
  assert.equal(state.trackedOperation?.status, 'completed');
  assert.equal(state.lastError, null);
});

test('replay Start đã kết thúc không hồi sinh phiên không còn active', async () => {
  resetStore();
  const savedViewer = { kind: 'saved', mapId: 'saved-map', mapRevision: 'rev-1' };
  const store = useMappingWorkflowStore;
  store.getState().setViewerContext(savedViewer);
  store.getState().setReady(true);
  store.getState().beginStartAttempt({
    requestId: 'req-closed', name: 'Map đã lưu', flightId: 'flight-closed',
  });
  store.getState().claimAcceptedStart('req-closed', 'flight-closed');
  await trackAcceptedJob(
    { mappingSessionId: 'sess-closed', jobId: 'job-closed', status: 'accepted' },
    'start_mapping', 'req-closed', {
      getActiveMappingSession: async () => ({ session: null }),
      getJob: async () => ({
        jobId: 'job-closed', type: 'start_mapping', status: 'completed',
        result: { mappingSessionId: 'sess-closed' }, error: null,
        createdAt: new Date().toISOString(),
      }),
    }, store, { name: 'Map đã lưu' }
  );

  assert.equal(store.getState().session, null);
  assert.equal(store.getState().trackedOperation, null);
  assert.equal(store.getState().startAttempt, null);
  assert.equal(store.getState().processing, false);
  assert.deepEqual(store.getState().viewerContext, savedViewer);
});

test('accepted Finish chuyển session sang finishing trước lần await đầu tiên', () => {
  resetStore();
  useMappingWorkflowStore.getState().setSession({
    mappingSessionId: 'sess-finish',
    name: 'Map cần lưu',
    status: 'mapping',
    startedAt: new Date().toISOString(),
  });
  const client = {
    getActiveMappingSession: neverSettles,
    getJob: neverSettles,
  };

  void trackAcceptedJob(
    { jobId: 'job-finish', status: 'accepted' },
    'finish_mapping',
    'req-finish',
    client,
    useMappingWorkflowStore
  );

  const state = useMappingWorkflowStore.getState();
  assert.equal(state.session?.status, 'finishing');
  assert.equal(state.session?.name, 'Map cần lưu');
  assert.equal(state.processing, true);
});

test('null recovery xóa session/viewer mapping cũ nhưng giữ saved viewer hợp lệ', () => {
  resetStore();
  useMappingWorkflowStore.getState().setSession({
    mappingSessionId: 'stale-session',
    name: 'Stale',
    status: 'mapping',
    startedAt: new Date().toISOString(),
  });
  useMappingWorkflowStore.getState().replaceRecoveredSession(null);
  assert.equal(useMappingWorkflowStore.getState().session, null);
  assert.equal(useMappingWorkflowStore.getState().viewerContext, null);

  useMappingWorkflowStore.getState().setViewerContext({
    kind: 'saved',
    mapId: 'map-saved',
    mapRevision: 'rev-2',
  });
  useMappingWorkflowStore.getState().replaceRecoveredSession(null);
  assert.deepEqual(useMappingWorkflowStore.getState().viewerContext, {
    kind: 'saved',
    mapId: 'map-saved',
    mapRevision: 'rev-2',
  });
});

test('Accepted Finish đến trong lúc đối soát vẫn theo requestId và áp dụng job đã hoàn tất', async () => {
  resetStore();
  const store = useMappingWorkflowStore;
  const requestId = 'finish-during-recovery';
  store.getState().setReady(true);
  store.getState().setSession({
    mappingSessionId: 'sess-recovery', name: 'Map hồi phục',
    status: 'mapping', startedAt: new Date().toISOString(),
  });
  assert.equal(store.getState().beginFinishAttempt({ requestId, mappingSessionId: 'sess-recovery' }), true);

  // recover() tạm hạ ready trong khi HTTP finish đã được backend chấp nhận.
  store.getState().setReady(false);
  assert.equal(store.getState().claimAcceptedFinish('wrong-request'), false);
  assert.equal(store.getState().claimAcceptedFinish(requestId), true);
  assert.equal(store.getState().claimAcceptedFinish(requestId), false);

  const client = {
    getActiveMappingSession: async () => ({ session: null }),
    getJob: async () => ({
      jobId: 'job-recovery', type: 'finish_mapping', status: 'completed',
      result: { mapId: 'map-recovery', mapRevision: 'rev-recovery' },
      error: null, createdAt: new Date().toISOString(),
    }),
  };
  await trackAcceptedJob(
    { jobId: 'job-recovery', status: 'accepted' },
    'finish_mapping', requestId, client, store,
    { isCurrent: () => store.getState().finishAttempt?.requestId === requestId }
  );
  store.getState().clearFinishAttempt(requestId);
  assert.equal(store.getState().ready, false);
  assert.equal(store.getState().finishAttempt, null);
  assert.equal(store.getState().session, null);
  assert.deepEqual(store.getState().viewerContext, {
    kind: 'saved', mapId: 'map-recovery', mapRevision: 'rev-recovery',
  });
});

test('snapshot cũ không hồi sinh phiên đã lưu; phiên mới ID khác vẫn được nhận', () => {
  resetStore();
  const store = useMappingWorkflowStore;
  const oldSession = {
    mappingSessionId: 'session-old', name: 'Bản đồ cũ',
    status: 'mapping', startedAt: new Date().toISOString(),
  };
  store.getState().setSession(oldSession);
  store.getState().selectTrackedJob({
    jobId: 'job-old', type: 'finish_mapping', requestId: 'request-old',
    acceptedSession: { ...oldSession, status: 'finishing' },
  });
  handleIncomingJob({
    jobId: 'job-old', type: 'finish_mapping', status: 'completed',
    result: { mapId: 'saved-old', mapRevision: 'rev-old' },
    error: null, createdAt: new Date().toISOString(),
  });
  store.getState().replaceRecoveredSession(oldSession);
  assert.equal(store.getState().session, null);
  assert.deepEqual(store.getState().viewerContext, {
    kind: 'saved', mapId: 'saved-old', mapRevision: 'rev-old',
  });

  const newSession = { ...oldSession, mappingSessionId: 'session-new', name: 'Bản đồ mới' };
  store.getState().replaceRecoveredSession(newSession);
  assert.equal(store.getState().session.mappingSessionId, 'session-new');
});

test('Stop đóng phiên UI, chặn snapshot cũ, vẫn nhận phiên mới', () => {
  resetStore();
  const store = useMappingWorkflowStore;
  const oldSession = {
    mappingSessionId: 'session-stop-old', name: 'Bản đồ cũ',
    status: 'mapping', startedAt: new Date().toISOString(),
  };
  store.getState().setReady(true);
  store.getState().setSession(oldSession);
  assert.equal(store.getState().beginStopAttempt({
    mappingSessionId: oldSession.mappingSessionId, requestId: 'request-stop',
  }), true);
  assert.equal(store.getState().finishStop({
    mappingSessionId: oldSession.mappingSessionId,
    requestId: 'request-stop', stopDelivery: 'sent',
  }), true);
  store.getState().replaceRecoveredSession(oldSession);
  assert.equal(store.getState().session, null);
  assert.equal(store.getState().viewerContext, null);
  assert.equal(store.getState().stopResult.stopDelivery, 'sent');

  store.getState().replaceRecoveredSession({
    ...oldSession, mappingSessionId: 'session-stop-new', name: 'Bản đồ mới',
  });
  assert.equal(store.getState().session.mappingSessionId, 'session-stop-new');
});

test('Stop mất HTTP reply và GET active=null đóng phiên để Start mới', () => {
  resetStore();
  const store = useMappingWorkflowStore;
  store.getState().setReady(true);
  store.getState().setSession({
    mappingSessionId: 'session-lost-reply', name: 'Bản đồ cũ',
    status: 'mapping', startedAt: new Date().toISOString(),
  });
  assert.equal(store.getState().beginStopAttempt({
    mappingSessionId: 'session-lost-reply', requestId: 'request-lost-reply',
  }), true);
  store.getState().replaceRecoveredSession(null);
  assert.equal(store.getState().session, null);
  assert.equal(store.getState().stopAttempt, null);
  assert.equal(store.getState().stopResult.stopDelivery, 'unknown');
  assert.equal(store.getState().beginStartAttempt({
    name: 'Bản đồ mới', requestId: 'request-new', flightId: 'flight-new',
  }), true);
});
