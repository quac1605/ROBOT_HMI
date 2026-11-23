import { useEffect, useMemo, useRef, useState } from 'react';
import { useRobotClient } from './useRobotClient.js';
import { stableStringify } from '../utils/stableStringify.js';

const ROS_CONTEXT = Object.freeze({ kind: 'ros' });
const POLL_MS = 1000;

export function useRosMap(enabled = true, scopeKey = 'default') {
  const client = useRobotClient();
  const [metadataState, setMetadataState] = useState(null);
  const [metadataErrorState, setMetadataErrorState] = useState(null);
  const [imageErrorState, setImageErrorState] = useState(null);
  const [imageRetry, setImageRetry] = useState(0);
  const imageRetryTimer = useRef(null);
  const metadata = metadataState?.scopeKey === scopeKey ? metadataState.metadata : null;
  const lastReceivedAt = metadataState?.scopeKey === scopeKey ? metadataState.lastReceivedAt : null;
  const metadataError = metadataErrorState?.scopeKey === scopeKey ? metadataErrorState.error : null;
  const imageError = imageErrorState?.scopeKey === scopeKey ? imageErrorState.error : null;
  const currentRevision = metadata?.status === 'ready' ? metadata.revision : null;
  const revisionRef = useRef(`${scopeKey}:${currentRevision}`);
  // Arrival age/status polling must not reload an unchanged image.
  const renderKey = metadata?.status === 'ready'
    ? stableStringify({ revision: metadata.revision, geometry: metadata.geometry }) : null;
  const renderMetadata = useMemo(() => renderKey ? JSON.parse(renderKey) : null, [renderKey]);

  useEffect(() => {
    if (!enabled || typeof client.getRosMap !== 'function') return undefined;
    let active = true;
    let timer = null;
    let inFlight = false;
    let refreshRequested = false;
    let lastRefreshAt = -Infinity;

    function clearPoll() {
      clearTimeout(timer);
      timer = null;
    }

    async function refresh() {
      if (!active || document.visibilityState === 'hidden') return;
      if (inFlight) {
        refreshRequested = true;
        return;
      }
      clearPoll();
      inFlight = true;
      lastRefreshAt = performance.now();
      try {
        const next = await client.getRosMap();
        if (!active) return;
        const receivedAt = performance.now();
        setMetadataState(previous => ({
          scopeKey,
          metadata: previous?.scopeKey === scopeKey &&
            stableStringify(previous.metadata) === stableStringify(next) ? previous.metadata : next,
          // Use backend ROS arrival age, never PNG revision age. Legacy
          // backends without this field can only report ready/unavailable.
          lastReceivedAt: Number.isFinite(next.receivedAgeMs) && next.receivedAgeMs >= 0
            ? receivedAt - next.receivedAgeMs
            : next.status === 'ready' ? receivedAt
              : previous?.scopeKey === scopeKey ? previous.lastReceivedAt : null,
        }));
        setMetadataErrorState(null);
      } catch (cause) {
        if (!active) return;
        setMetadataErrorState({ scopeKey, error: cause });
      } finally {
        inFlight = false;
        if (active && document.visibilityState !== 'hidden') {
          if (refreshRequested) {
            refreshRequested = false;
            void refresh();
          } else {
            timer = setTimeout(refresh, POLL_MS);
          }
        }
      }
    }
    function refreshOnFocus() {
      if (document.visibilityState === 'hidden' || performance.now() - lastRefreshAt < POLL_MS) return;
      clearPoll();
      void refresh();
    }
    function refreshOnVisibility() {
      clearPoll();
      if (document.visibilityState === 'hidden') {
        refreshRequested = false;
        return;
      }
      void refresh();
    }
    void refresh();
    document.addEventListener('visibilitychange', refreshOnVisibility);
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      active = false;
      clearPoll();
      document.removeEventListener('visibilitychange', refreshOnVisibility);
      window.removeEventListener('focus', refreshOnFocus);
    };
  }, [client, enabled, scopeKey]);

  useEffect(() => {
    revisionRef.current = `${scopeKey}:${currentRevision}`;
    clearTimeout(imageRetryTimer.current);
    imageRetryTimer.current = null;
    setImageRetry(0);
    setImageErrorState(null);
  }, [scopeKey, currentRevision]);

  useEffect(() => () => clearTimeout(imageRetryTimer.current), []);

  const model = useMemo(() => renderMetadata ? {
    context: ROS_CONTEXT,
    gridRevision: renderMetadata.revision,
    geometry: renderMetadata.geometry,
    objectUrl: `/api/ros-map/image?revision=${renderMetadata.revision}&retry=${imageRetry}`,
    token: renderMetadata.revision,
    onLoad: () => {
      if (revisionRef.current !== `${scopeKey}:${renderMetadata.revision}`) return;
      clearTimeout(imageRetryTimer.current);
      imageRetryTimer.current = null;
      setImageErrorState(null);
    },
    onError: () => {
      if (revisionRef.current !== `${scopeKey}:${renderMetadata.revision}`) return;
      setImageErrorState({ scopeKey,
        error: new Error('Không tải được ảnh PNG của /map; đang thử lại') });
      if (!imageRetryTimer.current) {
        imageRetryTimer.current = setTimeout(() => {
          imageRetryTimer.current = null;
          setImageRetry(value => value + 1);
        }, POLL_MS);
      }
    },
  } : null, [renderMetadata, imageRetry, scopeKey]);

  return { model, metadata, lastReceivedAt, imageError, error: metadataError || imageError };
}
