import { create } from 'zustand';
import { JobSchema } from '../schemas/mapping.js';

const JOB_RANK = { accepted: 0, running: 1, completed: 2, failed: 2 };
export const observedJobs = new Map();

function recoveredSessionPatch(state, session) {
  if (session) {
    // A GET started before Stop may arrive after its response. Never revive
    // the same mapping session once the local Stop request has closed it.
    if (session.mappingSessionId === state.lastStoppedSessionId) return {};
    // Một REST snapshot cũ có thể đến sau job Finish terminal. Chỉ chặn
    // đúng phiên vừa lưu; phiên mới có ID khác vẫn được khôi phục bình thường.
    if (state.trackedOperation?.type === 'finish_mapping' &&
        state.trackedOperation.status === 'completed' &&
        state.trackedOperation.mappingSessionId === session.mappingSessionId) return {};
    // An older active-session GET may still say "starting" after the start job
    // has completed over WebSocket. Do not put the UI back into an unfinishable
    // starting state when the job's terminal result is newer.
    if (state.trackedOperation?.type === 'start_mapping' &&
        state.trackedOperation.status === 'completed' &&
        state.trackedOperation.mappingSessionId === session.mappingSessionId &&
        session.status === 'starting') return {};
    return {
      session,
      viewerContext: { kind: 'mapping', mappingSessionId: session.mappingSessionId },
    };
  }
  return {
    session: null,
    viewerContext: state.viewerContext?.kind === 'mapping' ? null : state.viewerContext,
    ...(state.stopAttempt ? {
      lastStoppedSessionId: state.stopAttempt.mappingSessionId,
      stopResult: { mappingSessionId: state.stopAttempt.mappingSessionId, stopDelivery: 'unknown' },
      stopAttempt: null,
    } : {}),
  };
}

export function mergeObservedJob(incoming) {
  const checked = JobSchema.parse(incoming);
  const old = observedJobs.get(checked.jobId);
  if (old && JOB_RANK[checked.status] < JOB_RANK[old.status]) return old;
  if (
    old &&
    JOB_RANK[old.status] === 2 &&
    JSON.stringify(old) !== JSON.stringify(checked)
  ) {
    const err = new Error(`Xung đột trạng thái terminal của job: ${checked.jobId}`);
    err.code = 'JOB_TERMINAL_CONFLICT';
    throw err;
  }
  observedJobs.set(checked.jobId, structuredClone(checked));
  return checked;
}

export function handleIncomingJob(job, store = useMappingWorkflowStore) {
  const merged = mergeObservedJob(job);
  const tracked = store.getState().trackedOperation;
  if (!tracked || tracked.jobId !== merged.jobId) return;

  store.getState().recordJob(merged);

  if (merged.status === 'failed' && merged.type === 'start_mapping') {
    store.getState().rollbackFailedStart(merged.error);
  } else if (merged.status === 'failed' && merged.type === 'finish_mapping') {
    store.getState().retainLiveAfterSaveFailure(merged.error);
  } else if (merged.status === 'completed' && merged.type === 'finish_mapping') {
    store.getState().finishWithSavedContext({
      kind: 'saved',
      mapId: merged.result.mapId,
      mapRevision: merged.result.mapRevision,
    });
  } else if (merged.status === 'completed' && merged.type === 'start_mapping') {
    store.getState().finishStart(merged.result.mappingSessionId);
  }
}

export async function trackAcceptedJob(
  response,
  type,
  requestId,
  client,
  store = useMappingWorkflowStore,
  operationContext = {}
) {
  if (operationContext.isCurrent && !operationContext.isCurrent()) return;
  const currentSession = store.getState().session;
  const priorViewerContext = store.getState().viewerContext;
  const acceptedSession = type === 'start_mapping' && operationContext.name
    ? {
        mappingSessionId: response.mappingSessionId,
        name: operationContext.name,
        status: 'starting',
        startedAt: operationContext.startedAt ?? new Date().toISOString(),
      }
    : type === 'finish_mapping' && currentSession
      ? { ...currentSession, status: 'finishing' }
      : null;

  // Select the job before any await. subscribeJobs may already have delivered
  // accepted/completed, and mergeObservedJob below must never regress it.
  store.getState().selectTrackedJob({
    jobId: response.jobId,
    type,
    requestId,
    acceptedSession,
    mappingSessionId: operationContext.mappingSessionId,
    mappingName: operationContext.name ?? currentSession?.name ?? null,
  });

  const [sessionResult, jobResult] = await Promise.allSettled([
    client.getActiveMappingSession(),
    client.getJob(response.jobId),
  ]);
  // A page may leave while this reconciliation awaits HTTP. Its authenticated
  // coordinator still owns the store across routes, but logout/reset must win.
  if (operationContext.isCurrent && !operationContext.isCurrent()) return;

  // Service recovery is authoritative and supplies the exact requested name
  // even for callers that use the backward-compatible five-argument API.
  if (sessionResult.status === 'fulfilled') {
    store.getState().replaceRecoveredSession(sessionResult.value.session);
  }

  // Re-read after both GETs: a terminal event may have arrived during the
  // requests. An earlier snapshot here would miss it if the job GET fails.
  const latestObserved = observedJobs.get(response.jobId);
  const terminalStart = latestObserved?.status === 'completed'
    ? latestObserved
    : jobResult.status === 'fulfilled' && jobResult.value.status === 'completed'
      ? jobResult.value : null;
  // The accepted Start may be a ledger replay for a session already finished.
  // A completed old Start job must not recreate that closed session in the UI.
  if (type === 'start_mapping' && sessionResult.status === 'fulfilled' &&
      sessionResult.value.session === null && terminalStart) {
    store.getState().discardInactiveStart(response.jobId, priorViewerContext);
    return;
  }
  if (latestObserved) handleIncomingJob(latestObserved, store);
  if (jobResult.status === 'fulfilled') {
    handleIncomingJob(jobResult.value, store);
  } else {
    const tracked = store.getState().trackedOperation;
    // A terminal WebSocket event already provides the result. A stale 404 or
    // transient GET error must not erase it or display a false error.
    if (tracked?.jobId === response.jobId && JOB_RANK[tracked.status] < 2) {
      if (jobResult.reason?.code === 'JOB_NOT_FOUND') {
        store.getState().clearMissingTrackedOperation(jobResult.reason);
      } else {
        store.getState().markReconciliationPending(jobResult.reason);
      }
    }
  }

  if (
    sessionResult.status === 'rejected' &&
    jobResult.status === 'fulfilled' &&
    JOB_RANK[jobResult.value.status] < 2 &&
    JOB_RANK[store.getState().trackedOperation?.status] < 2
  ) {
    store.getState().markReconciliationPending(sessionResult.reason);
  }
}

export const useMappingWorkflowStore = create((set) => ({
  session: null,
  trackedOperation: null,
  // A start POST can commit even if its HTTP reply is lost. Preserve the exact
  // payload and request ID so the operator can replay it safely.
  startAttempt: null,
  // Finish request identity survives page changes until its AcceptedJob is known.
  finishAttempt: null,
  stopAttempt: null,
  stopResult: null,
  lastStoppedSessionId: null,
  viewerContext: null,
  catalogRefreshRevision: 0,
  processing: false,
  ready: false,
  lastError: null,

  setReady: (ready) => set({ ready }),

  replaceRecoveredSession: (session) =>
    set((state) => recoveredSessionPatch(state, session)),

  // Backward-compatible alias used by the coordinator in earlier revisions.
  setSession: (session) => set((state) => recoveredSessionPatch(state, session)),

  setViewerContext: (viewerContext) => set({ viewerContext }),
  setProcessing: (processing) => set({ processing }),
  setLastError: (lastError) => set({ lastError }),

  beginStartAttempt: (attempt) => {
    let started = false;
    set((state) => {
      if (!state.ready || state.session || state.processing || state.startAttempt ||
          state.stopAttempt) return {};
      started = true;
      return { startAttempt: { ...attempt, phase: 'pending' }, stopResult: null };
    });
    return started;
  },
  transitionStartAttempt: (requestId, fromPhase, toPhase, patch = {}) => {
    let changed = false;
    set((state) => {
      if (state.startAttempt?.requestId !== requestId ||
          state.startAttempt.phase !== fromPhase) return {};
      changed = true;
      return { startAttempt: { ...state.startAttempt, ...patch, phase: toPhase } };
    });
    return changed;
  },
  claimAcceptedStart: (requestId, flightId) => {
    let claimed = false;
    set((state) => {
      if (state.startAttempt?.requestId !== requestId ||
          !['pending', 'unknown'].includes(state.startAttempt.phase)) return {};
      claimed = true;
      return { startAttempt: {
        ...state.startAttempt, phase: 'tracking', claimedFlightId: flightId,
      } };
    });
    return claimed;
  },
  clearStartAttempt: (requestId) => set((state) =>
    state.startAttempt?.requestId === requestId ? { startAttempt: null } : {}),

  abandonUnknownStart: (requestId) => {
    let abandoned = false;
    set((state) => {
      if (state.startAttempt?.requestId !== requestId ||
          state.startAttempt.phase !== 'unknown' || state.session) return {};
      abandoned = true;
      return {
        startAttempt: null,
        trackedOperation: state.trackedOperation?.requestId === requestId
          ? null : state.trackedOperation,
        processing: false,
        lastError: null,
      };
    });
    return abandoned;
  },

  beginFinishAttempt: (attempt) => {
    let started = false;
    set((state) => {
      if (!state.ready || state.finishAttempt) return {};
      started = true;
      return { finishAttempt: { ...attempt, phase: 'pending' } };
    });
    return started;
  },
  transitionFinishAttempt: (requestId, fromPhase, toPhase) => {
    let changed = false;
    set((state) => {
      if (state.finishAttempt?.requestId !== requestId ||
          state.finishAttempt.phase !== fromPhase) return {};
      changed = true;
      return { finishAttempt: { ...state.finishAttempt, phase: toPhase } };
    });
    return changed;
  },
  claimAcceptedFinish: (requestId) => {
    let claimed = false;
    set((state) => {
      // ready=false trong lúc coordinator đối soát lại kết nối không vô hiệu
      // hóa AcceptedJob đã thuộc đúng requestId. Nếu bỏ response tại đây,
      // attempt sẽ kẹt ở pending và người dùng không có cách tiếp tục.
      if (state.finishAttempt?.requestId !== requestId ||
          !['pending', 'unknown'].includes(state.finishAttempt.phase)) return {};
      claimed = true;
      return { finishAttempt: { ...state.finishAttempt, phase: 'tracking' } };
    });
    return claimed;
  },
  clearFinishAttempt: (requestId) => set((state) =>
    state.finishAttempt?.requestId === requestId ? { finishAttempt: null } : {}),

  beginStopAttempt: (attempt) => {
    let started = false;
    set((state) => {
      if (!state.ready || state.stopAttempt || state.finishAttempt ||
          state.session?.mappingSessionId !== attempt.mappingSessionId ||
          !['starting', 'mapping', 'save_failed'].includes(state.session.status)) return {};
      started = true;
      return {
        stopAttempt: { ...attempt, phase: 'pending' },
        stopResult: null,
        // Stop supersedes a pending Start job for this same session.
        startAttempt: null,
        trackedOperation: state.trackedOperation?.mappingSessionId === attempt.mappingSessionId
          ? null : state.trackedOperation,
        processing: false,
      };
    });
    return started;
  },
  transitionStopAttempt: (requestId, fromPhase, toPhase) => {
    let changed = false;
    set((state) => {
      if (state.stopAttempt?.requestId !== requestId ||
          state.stopAttempt.phase !== fromPhase) return {};
      changed = true;
      return { stopAttempt: { ...state.stopAttempt, phase: toPhase } };
    });
    return changed;
  },
  finishStop: ({ requestId, mappingSessionId, stopDelivery }) => {
    let finished = false;
    set((state) => {
      if (state.stopAttempt?.requestId !== requestId ||
          state.stopAttempt.mappingSessionId !== mappingSessionId) return {};
      finished = true;
      return {
        session: state.session?.mappingSessionId === mappingSessionId ? null : state.session,
        viewerContext: state.viewerContext?.kind === 'mapping' &&
          state.viewerContext.mappingSessionId === mappingSessionId ? null : state.viewerContext,
        stopAttempt: null,
        stopResult: { mappingSessionId, stopDelivery },
        lastStoppedSessionId: mappingSessionId,
        processing: false,
        lastError: null,
      };
    });
    return finished;
  },

  selectTrackedJob: ({ jobId, type, requestId, acceptedSession = null,
    mappingSessionId = null, mappingName = null }) =>
    set((state) => {
      const nextSession = acceptedSession ?? (
        type === 'finish_mapping' && state.session
          ? { ...state.session, status: 'finishing' }
          : state.session
      );
      return {
        session: nextSession,
        viewerContext: nextSession
          ? { kind: 'mapping', mappingSessionId: nextSession.mappingSessionId }
          : state.viewerContext,
        trackedOperation: {
          jobId,
          type,
          requestId,
          mappingSessionId: mappingSessionId ?? acceptedSession?.mappingSessionId ??
            state.session?.mappingSessionId ?? null,
          mappingName,
          status: 'accepted',
          result: null,
          error: null,
        },
        processing: true,
        lastError: null,
      };
    }),

  recordJob: (job) =>
    set((state) => {
      if (!state.trackedOperation || state.trackedOperation.jobId !== job.jobId) {
        return {};
      }
      return {
        trackedOperation: {
          ...state.trackedOperation,
          status: job.status,
          result: job.result,
          error: job.error,
        },
      };
    }),

  rollbackFailedStart: (error) =>
    set({
      session: null,
      viewerContext: null,
      startAttempt: null,
      processing: false,
      lastError: error,
    }),

  finishStart: (mappingSessionId) =>
    set((state) => {
      const recoveredName = state.session?.name ?? state.trackedOperation?.mappingName;
      const nextSession = recoveredName
        ? {
            ...(state.session ?? {
              mappingSessionId,
              name: recoveredName,
              startedAt: new Date().toISOString(),
            }),
            mappingSessionId,
            status: 'mapping',
          }
        : null;
      return {
        session: nextSession,
        viewerContext: nextSession ? { kind: 'mapping', mappingSessionId } : null,
        startAttempt: null,
        processing: false,
        lastError: nextSession
          ? null
          : Object.assign(new Error('Không thể khôi phục tên phiên mapping'), {
              code: 'MAPPING_SESSION_RECONCILIATION_FAILED',
            }),
      };
    }),

  retainLiveAfterSaveFailure: (error) =>
    set((state) => ({
      session: state.session ? { ...state.session, status: 'save_failed' } : null,
      finishAttempt: null,
      stopAttempt: null,
      stopResult: null,
      lastStoppedSessionId: null,
      processing: false,
      lastError: error,
    })),

  finishWithSavedContext: ({ kind = 'saved', mapId, mapRevision }) =>
    set((state) => ({
      session: null,
      startAttempt: null,
      finishAttempt: null,
      viewerContext: { kind, mapId, mapRevision },
      processing: false,
      lastError: null,
      catalogRefreshRevision: state.catalogRefreshRevision + 1,
    })),

  markReconciliationPending: (cause) =>
    set({
      lastError: cause,
    }),

  clearMissingTrackedOperation: (cause) =>
    set({
      trackedOperation: null,
      processing: false,
      lastError: cause,
    }),

  discardInactiveStart: (jobId, priorViewerContext) =>
    set((state) => state.trackedOperation?.jobId === jobId ? {
      session: null,
      trackedOperation: null,
      startAttempt: null,
      viewerContext: priorViewerContext?.kind === 'saved' ? priorViewerContext : null,
      processing: false,
      lastError: null,
    } : {}),

  reset: () => {
    observedJobs.clear();
    set({
      session: null,
      trackedOperation: null,
      startAttempt: null,
      finishAttempt: null,
      stopAttempt: null,
      stopResult: null,
      lastStoppedSessionId: null,
      viewerContext: null,
      catalogRefreshRevision: 0,
      processing: false,
      ready: false,
      lastError: null,
    });
  },
}));
