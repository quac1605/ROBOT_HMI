import { useEffect, useRef, useState } from 'react';
import { useRosMap } from './useRosMap.js';
import { rosMapMatchesSession } from '../utils/rosMapSessionEvidence.js';

const STALE_MS = 3000;
const IMAGE_TIMEOUT_MS = 10_000;

/** Keep only decoded frames admitted to this SLAM session, across /map gaps. */
export function useMappingRosMap({ enabled, sessionId, startEvidence, remote }) {
  const scopeKey = sessionId ?? 'no-session';
  const active = enabled && startEvidence?.status !== 'interrupted';
  const { model: candidate, metadata, lastReceivedAt, imageError, error } = useRosMap(active, scopeKey);
  const [frame, setFrame] = useState(null);
  const [staleState, setStaleState] = useState(null);
  const loader = useRef(null);
  const admitted = !remote || rosMapMatchesSession(startEvidence, candidate?.gridRevision);
  const next = active && admitted ? candidate : null;
  const model = active && frame?.scopeKey === scopeKey ? frame.model : null;
  const stale = active && staleState?.scopeKey === scopeKey && staleState.value;

  useEffect(() => {
    setFrame(previous => active && previous?.scopeKey === scopeKey ? previous : null);
  }, [active, scopeKey]);

  useEffect(() => {
    if (!active || lastReceivedAt === null) {
      setStaleState(null);
      return undefined;
    }
    const remaining = lastReceivedAt + STALE_MS - performance.now();
    setStaleState({ scopeKey, value: remaining <= 0 });
    if (remaining <= 0) return undefined;
    const timer = setTimeout(() => setStaleState({ scopeKey, value: true }), remaining);
    return () => clearTimeout(timer);
  }, [active, scopeKey, lastReceivedAt]);

  useEffect(() => {
    if (!active) return undefined;
    const controller = new AbortController();
    let cancelled = false;
    let pending = null;
    let loadingUrl = null;
    let loadedUrl = null;
    async function load() {
      while (!cancelled && pending) {
        const candidate = pending;
        pending = null;
        loadingUrl = candidate.objectUrl;
        let pendingUrl = null;
        const request = new AbortController();
        const abortRequest = () => request.abort();
        controller.signal.addEventListener('abort', abortRequest, { once: true });
        const timeout = setTimeout(abortRequest, IMAGE_TIMEOUT_MS);
        try {
          const response = await fetch(candidate.objectUrl, {
            signal: request.signal, credentials: 'same-origin',
          });
          if (!response.ok) throw new Error(`ROS_MAP_IMAGE_HTTP_${response.status}`);
          const blob = await response.blob();
          if (cancelled) return;
          pendingUrl = URL.createObjectURL(blob);
          const image = new Image();
          image.src = pendingUrl;
          await image.decode();
          if (cancelled) return;
          if (request.signal.aborted) throw new Error('ROS_MAP_IMAGE_TIMEOUT');
          // Transfer ownership only after decode. A failed/new PNG cannot
          // blank the image or reset Map2D's pan/zoom viewport.
          setFrame({ scopeKey, model: { ...candidate, objectUrl: pendingUrl,
            onLoad: undefined, onError: undefined } });
          pendingUrl = null;
          loadedUrl = candidate.objectUrl;
          candidate.onLoad();
        } catch {
          if (!cancelled) candidate.onError();
        } finally {
          clearTimeout(timeout);
          controller.signal.removeEventListener('abort', abortRequest);
          loadingUrl = null;
          if (pendingUrl) URL.revokeObjectURL(pendingUrl);
        }
      }
    }
    loader.current = candidate => {
      if (candidate.objectUrl === loadingUrl || (!loadingUrl && candidate.objectUrl === loadedUrl)) {
        pending = null;
        return;
      }
      // Finish an admitted frame even if metadata has already advanced. Keep
      // only the newest queued frame; slow PNGs must not starve on a busy map.
      pending = candidate;
      if (!loadingUrl) void load();
    };
    return () => {
      cancelled = true;
      pending = null;
      loader.current = null;
      controller.abort();
    };
  }, [active, scopeKey]);

  useEffect(() => {
    if (next) loader.current?.(next);
  }, [next, active, scopeKey]);

  useEffect(() => () => {
    if (frame) URL.revokeObjectURL(frame.model.objectUrl);
  }, [frame]);

  const warning = stale
    ? model ? 'Không nhận được dữ liệu /map mới trong ít nhất 3 giây. Đang giữ bản đồ gần nhất; chờ kết nối phục hồi.'
      : 'Không nhận được dữ liệu /map mới trong ít nhất 3 giây. Đang chờ bản đồ của phiên SLAM này.'
    : error && (!model || imageError)
      ? `Không cập nhật được bản đồ ROS /map: ${error.message}${model ? '. Đang giữ bản đồ gần nhất.' : ''}`
      : null;

  return {
    model, metadata, warning, admitted,
    // A retained image is display-only; do not overlay live poses on a stale
    // frame or a frame whose replacement has different geometry/revision.
    current: Boolean(model && !stale && !error && metadata?.status === 'ready' &&
      model.gridRevision === candidate?.gridRevision),
  };
}
