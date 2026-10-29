import { useEffect, useMemo, useRef, useState } from 'react';
import { useRobotClient } from './useRobotClient.js';
import { stableStringify } from '../utils/stableStringify.js';

const ROS_CONTEXT = Object.freeze({ kind: 'ros' });
const POLL_MS = 1000;

export function useRosMap(enabled = true) {
  const client = useRobotClient();
  const [metadata, setMetadata] = useState(null);
  const [metadataError, setMetadataError] = useState(null);
  const [imageError, setImageError] = useState(null);
  const [imageRetry, setImageRetry] = useState(0);
  const imageRetryTimer = useRef(null);
  const currentRevision = metadata?.status === 'ready' ? metadata.revision : null;
  const revisionRef = useRef(currentRevision);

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
        setMetadata(previous => stableStringify(previous) === stableStringify(next) ? previous : next);
        setMetadataError(null);
      } catch (cause) {
        if (!active) return;
        setMetadataError(cause);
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
  }, [client, enabled]);

  useEffect(() => {
    revisionRef.current = currentRevision;
    clearTimeout(imageRetryTimer.current);
    imageRetryTimer.current = null;
    setImageRetry(0);
    setImageError(null);
  }, [currentRevision]);

  useEffect(() => () => clearTimeout(imageRetryTimer.current), []);

  const model = useMemo(() => metadata?.status === 'ready' ? {
    context: ROS_CONTEXT,
    gridRevision: metadata.revision,
    geometry: metadata.geometry,
    objectUrl: `/api/ros-map/image?revision=${metadata.revision}&retry=${imageRetry}`,
    token: metadata.revision,
    onLoad: () => {
      if (revisionRef.current !== metadata.revision) return;
      clearTimeout(imageRetryTimer.current);
      imageRetryTimer.current = null;
      setImageError(null);
    },
    onError: () => {
      if (revisionRef.current !== metadata.revision) return;
      setImageError(new Error('Không tải được ảnh PNG của /map; đang thử lại'));
      if (!imageRetryTimer.current) {
        imageRetryTimer.current = setTimeout(() => {
          imageRetryTimer.current = null;
          setImageRetry(value => value + 1);
        }, POLL_MS);
      }
    },
  } : null, [metadata, imageRetry]);

  return { model, metadata, error: metadataError || imageError };
}
