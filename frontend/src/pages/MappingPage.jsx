import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import PageFrame from '../components/layout/PageFrame.jsx';
import Map2D from '../components/map/Map2D.jsx';
import NavigationCameraPanel from '../components/navigation/NavigationCameraPanel.jsx';
import { useRobotClient } from '../hooks/useRobotClient.js';
import { useControlActions } from '../hooks/useControlActions.js';
import { useControlStore } from '../state/controlStore.js';
import { useMapGrid } from '../hooks/useMapGrid.js';
import { useRosMap } from '../hooks/useRosMap.js';
import { useOccupancyRaster } from '../hooks/useOccupancyRaster.js';
import { useRobotFreshness } from '../hooks/useRobotFreshness.js';
import { useRobotStore } from '../stores/robotStore.js';
import { useMappingWorkflowStore, trackAcceptedJob } from '../state/mappingWorkflowStore.js';
import { waitForMappingStop } from '../utils/waitForMappingStop.js';
import { resolveVisiblePose } from '../utils/mapCoordinates.js';
import { sameMapContext } from '../utils/mapRenderModel.js';
import { resolvePoseQuality } from '../utils/poseQuality.js';
import { resolveRosMapPose } from '../utils/rosMapPose.js';
import { rosMapMatchesSession } from '../utils/rosMapSessionEvidence.js';

async function trackAcceptedFinish(client, attempt, response) {
  const workflow = useMappingWorkflowStore.getState();
  // A delayed response and a user replay can both return the same AcceptedJob.
  // Exactly one of them may install tracking for this request ID.
  if (!workflow.claimAcceptedFinish(attempt.requestId)) return;

  try {
    await trackAcceptedJob(response, 'finish_mapping', attempt.requestId, client,
      useMappingWorkflowStore, {
        isCurrent: () =>
          useMappingWorkflowStore.getState().finishAttempt?.requestId === attempt.requestId,
        mappingSessionId: attempt.mappingSessionId,
      });
    useMappingWorkflowStore.getState().clearFinishAttempt(attempt.requestId);
  } catch (error) {
    useMappingWorkflowStore.getState().transitionFinishAttempt(
      attempt.requestId, 'tracking', 'unknown'
    );
    throw error;
  }
}

function isDefiniteStartRejection(error) {
  if (error?.name === 'ZodError') return true; // Client rejected the payload before POST.
  if (['ROS_UNAVAILABLE', 'MODE_NOT_ALLOWED'].includes(error?.code)) return true;
  return [400, 401, 403, 404, 413, 422, 429].includes(error?.status);
}

function mappingRequestId(prefix) {
  const unique = globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${unique}`;
}

function startErrorMessage(error, uncertain = false) {
  if (error?.code === 'ROS_UNAVAILABLE') {
    return 'Chưa gửi được lệnh SLAM vì rosbridge chưa kết nối. Kiểm tra ROSBRIDGE_URL và dịch vụ rosbridge.';
  }
  if (uncertain) {
    return `Chưa xác định server đã bắt đầu mapping hay chưa${error?.code ? ` (${error.code})` : ''}. Hãy lấy lại kết quả bằng cùng yêu cầu.`;
  }
  return error?.message || 'Lỗi khi bắt đầu tạo bản đồ';
}

export default function MappingPage() {
  const client = useRobotClient();
  const snapshot = useRobotStore((state) => state.snapshot);

  const controlActions = useControlActions();
  const { stale: transportStale } = useRobotFreshness(2000);

  // Workflow state từ coordinator nằm ngoài route
  const session = useMappingWorkflowStore((state) => state.session);
  const viewerContext = useMappingWorkflowStore((state) => state.viewerContext);
  const isProcessing = useMappingWorkflowStore((state) => state.processing);
  const isCoordinatorReady = useMappingWorkflowStore((state) => state.ready);
  const lastError = useMappingWorkflowStore((state) => state.lastError);

  const startAttempt = useMappingWorkflowStore((state) => state.startAttempt);
  const startUnknown = startAttempt?.phase === 'unknown';

  const finishAttempt = useMappingWorkflowStore((state) => state.finishAttempt);
  const finishUnknown = finishAttempt?.phase === 'unknown';
  const stopAttempt = useMappingWorkflowStore((state) => state.stopAttempt);
  const stopUnknown = stopAttempt?.phase === 'unknown';
  const stopResult = useMappingWorkflowStore((state) => state.stopResult);

  const [mapNameInput, setMapNameInput] = useState('');
  const [localActionError, setLocalActionError] = useState(null);
  const [layers] = useState({ grid: true, robot: true, path: true });
  const isSubmittingRef = useRef(false);

  const [startPending, setStartPending] = useState(false);
  const [startEvidenceState, setStartEvidenceState] = useState(null);
  const startEvidence = startEvidenceState && session &&
    startEvidenceState.sessionId === session.mappingSessionId
    ? startEvidenceState.evidence : null;
  const [finishPending, setFinishPending] = useState(false);
  const [stopPending, setStopPending] = useState(false);
  const finishAbortRef = useRef(null);
  useEffect(() => () => {
    const start = useMappingWorkflowStore.getState().startAttempt;
    if (start?.phase === 'pending') {
      useMappingWorkflowStore.getState().transitionStartAttempt(
        start.requestId, 'pending', 'unknown'
      );
    }
    finishAbortRef.current?.abort();
    const attempt = useMappingWorkflowStore.getState().finishAttempt;
    if (attempt?.phase === 'pending') {
      useMappingWorkflowStore.getState().transitionFinishAttempt(
        attempt.requestId, 'pending', 'unknown'
      );
    }
    const stop = useMappingWorkflowStore.getState().stopAttempt;
    if (stop?.phase === 'pending') {
      useMappingWorkflowStore.getState().transitionStopAttempt(
        stop.requestId, 'pending', 'unknown'
      );
    }
  }, []);

  useEffect(() => {
    if (stopResult) setMapNameInput('');
  }, [stopResult]);

  // The Start job confirms command dispatch only. Read the backend's
  // command-relative /odom and /map observations separately.
  useEffect(() => {
    if (client.kind !== 'remote' || !session?.mappingSessionId) {
      setStartEvidenceState(null);
      return undefined;
    }
    let active = true;
    let timer = null;
    const sessionId = session.mappingSessionId;
    async function poll() {
      try {
        const response = await client.getActiveMappingSession();
        if (active) {
          const workflow = useMappingWorkflowStore.getState();
          const stopping = workflow.stopAttempt;
          // A Stop reply can be lost after the backend has closed the row.
          // The next active-session read resolves that uncertainty without
          // another command or a page reload.
          if (stopping?.mappingSessionId === sessionId &&
              ['pending', 'unknown'].includes(stopping.phase) &&
              response.session?.mappingSessionId !== sessionId &&
              workflow.finishStop({
                requestId: stopping.requestId,
                mappingSessionId: sessionId,
                stopDelivery: 'unknown',
              })) {
            setMapNameInput('');
            setLocalActionError(null);
            if (response.session) workflow.replaceRecoveredSession(response.session);
          }
          setStartEvidenceState(response.session?.mappingSessionId === sessionId
            ? { sessionId, evidence: response.startEvidence ?? {
              status: 'unknown', odomSeen: false, mapSeen: false,
            } }
            : null);
        }
      } catch {
        // Keep the last evidence until transport recovery.
      } finally {
        if (active) timer = setTimeout(poll, 1000);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [client, session?.mappingSessionId]);

  // Live remote luôn dùng ROS /map; lưới đã lưu và mock dùng map-grid.
  const gridContext = client.kind === 'remote' && viewerContext?.kind !== 'saved'
    ? null : viewerContext;
  const { normalizedGrid, error: gridError } = useMapGrid(gridContext, {
    expectedFrameId: 'map',
  });
  const { raster, rasterError } = useOccupancyRaster(normalizedGrid);
  const { model: rosMapModel, metadata: rosMapMetadata, error: rosMapError } =
    useRosMap(Boolean(session) && viewerContext?.kind !== 'saved');

  // Chỉ tạo renderModel khi raster khớp với nguồn lưới đang được phép hiển thị.
  const renderModel = useMemo(() => {
    if (raster && sameMapContext(raster.context, gridContext)) {
      return raster;
    }
    return null;
  }, [raster, gridContext]);

  // Context-safe Robot Pose: Ẩn pose nếu pose từ context khác
  const visiblePose = useMemo(() => {
    if (!viewerContext || !snapshot || !renderModel?.geometry) return null;
    return resolveVisiblePose(snapshot, {
      kind: viewerContext.kind,
      mappingSessionId: viewerContext.kind === 'mapping' ? viewerContext.mappingSessionId : undefined,
      mapId: viewerContext.kind === 'saved' ? viewerContext.mapId : undefined,
      mapRevision: viewerContext.kind === 'saved' ? viewerContext.mapRevision : undefined,
      frameId: renderModel.geometry.frameId,
    });
  }, [snapshot, viewerContext, renderModel]);

  // Bản đồ /map được hiển thị cho màn hình live; pose /odom chỉ được vẽ
  // sau khi đã ở cùng frame (trực tiếp hoặc qua TF do backend cung cấp).
  // A new session may begin while the previous /map revision is still cached.
  // Match the first post-Start map observation before rendering it. Older
  // recovered sessions with unknown evidence may still show the live map.
  const rosMapBelongsToSession = client.kind !== 'remote' ||
    rosMapMatchesSession(startEvidence, rosMapModel?.gridRevision);
  const showingRosMap = Boolean(session && rosMapModel &&
    viewerContext?.kind !== 'saved' && rosMapBelongsToSession);
  const displayedModel = showingRosMap ? rosMapModel : gridContext ? renderModel : null;
  const rosPose = resolveRosMapPose(snapshot, rosMapModel?.geometry, { transportStale });
  const displayedPose = showingRosMap
    ? rosPose.pose
    : visiblePose;

  const poseQuality = showingRosMap && displayedPose
    ? snapshot?.localization?.status === 'lost' ? 'lost' : 'odom'
    : resolvePoseQuality(snapshot, { transportStale });

  const remoteRosPending = client.kind === 'remote' &&
    (transportStale || snapshot?.rosConnected !== true);

  async function submitStartMapping(retry = false) {
    const workflow = useMappingWorkflowStore.getState();
    if (isSubmittingRef.current || !workflow.ready || workflow.finishAttempt ||
        (!retry && workflow.processing)) return;
    let attempt;
    if (retry) {
      if (workflow.startAttempt?.phase !== 'unknown') return;
      const flightId = mappingRequestId('flight');
      attempt = { ...workflow.startAttempt, flightId };
      if (!workflow.transitionStartAttempt(
        attempt.requestId, 'unknown', 'pending', { flightId, claimedFlightId: null }
      )) return;
    } else {
      const name = mapNameInput.trim();
      if (!name || workflow.session || workflow.startAttempt) return;
      attempt = {
        name,
        requestId: mappingRequestId('req-start'),
        flightId: mappingRequestId('flight'),
      };
      if (!workflow.beginStartAttempt(attempt)) return;
    }
    isSubmittingRef.current = true;
    setStartPending(true);
    setLocalActionError(null);
    let responseAccepted = false;
    try {
      const resp = await client.startMapping({
        name: attempt.name,
        requestId: attempt.requestId,
      });
      responseAccepted = true;
      // A delayed original reply and an explicit replay may both resolve.
      // Only one may install tracking for this request ID.
      if (!useMappingWorkflowStore.getState().claimAcceptedStart(
        attempt.requestId, attempt.flightId
      )) return;
      await trackAcceptedJob(
        resp,
        'start_mapping',
        attempt.requestId,
        client,
        useMappingWorkflowStore,
        {
          name: attempt.name,
          isCurrent: () => {
            const current = useMappingWorkflowStore.getState();
            return current.startAttempt?.requestId === attempt.requestId ||
              current.trackedOperation?.requestId === attempt.requestId;
          },
        }
      );
      const current = useMappingWorkflowStore.getState();
      if (current.startAttempt?.requestId === attempt.requestId &&
          current.startAttempt.claimedFlightId === attempt.flightId) {
        if (current.lastError && current.trackedOperation?.status !== 'completed' &&
            current.trackedOperation?.status !== 'failed') {
          current.transitionStartAttempt(attempt.requestId, 'tracking', 'unknown');
        } else {
          current.clearStartAttempt(attempt.requestId);
        }
      }
    } catch (err) {
      const current = useMappingWorkflowStore.getState().startAttempt;
      const ownsFlight = current?.requestId === attempt.requestId &&
        (current.phase === 'tracking'
          ? current.claimedFlightId === attempt.flightId
          : current.flightId === attempt.flightId);
      if (ownsFlight) {
        if (responseAccepted || !isDefiniteStartRejection(err)) {
          useMappingWorkflowStore.getState().transitionStartAttempt(
            attempt.requestId, current.phase, 'unknown'
          );
        } else {
          useMappingWorkflowStore.getState().clearStartAttempt(attempt.requestId);
        }
        setLocalActionError(startErrorMessage(
          err, responseAccepted || !isDefiniteStartRejection(err)
        ));
      }
    } finally {
      isSubmittingRef.current = false;
      setStartPending(false);
    }
  }

  function handleStartMapping(event) {
    event.preventDefault();
    void submitStartMapping();
  }

  function retryUncertainStart() {
    void submitStartMapping(true);
  }

  async function submitStopMapping(retry = false) {
    const workflow = useMappingWorkflowStore.getState();
    if (isSubmittingRef.current || !workflow.ready || workflow.finishAttempt) return;
    let attempt;
    if (retry) {
      if (workflow.stopAttempt?.phase !== 'unknown') return;
      attempt = workflow.stopAttempt;
      if (!workflow.transitionStopAttempt(attempt.requestId, 'unknown', 'pending')) return;
    } else {
      const current = workflow.session;
      if (!current || workflow.stopAttempt ||
          !['starting', 'mapping', 'save_failed'].includes(current.status)) return;
      attempt = {
        mappingSessionId: current.mappingSessionId,
        requestId: mappingRequestId('req-stop'),
      };
      if (!workflow.beginStopAttempt(attempt)) return;
    }
    isSubmittingRef.current = true;
    setStopPending(true);
    setLocalActionError(null);
    try {
      const response = await client.stopMapping({
        mappingSessionId: attempt.mappingSessionId,
        requestId: attempt.requestId,
      });
      if (response.mappingSessionId !== attempt.mappingSessionId) {
        throw new Error('Phản hồi Dừng không khớp phiên mapping.');
      }
      if (useMappingWorkflowStore.getState().finishStop({
        ...attempt, stopDelivery: response.stopDelivery,
      })) setMapNameInput('');
    } catch (error) {
      const current = useMappingWorkflowStore.getState().stopAttempt;
      if (current?.requestId !== attempt.requestId) return;
      // The response may be lost after the backend closed this session.
      // A fresh active-session snapshot is authoritative for UI recovery.
      try {
        const recovered = await client.getActiveMappingSession();
        if (recovered.session?.mappingSessionId !== attempt.mappingSessionId) {
          useMappingWorkflowStore.getState().finishStop({
            ...attempt, stopDelivery: 'unknown',
          });
          setMapNameInput('');
          setLocalActionError(null);
          return;
        }
      } catch { /* Keep the exact request ID for an explicit replay. */ }
      useMappingWorkflowStore.getState().transitionStopAttempt(
        attempt.requestId, 'pending', 'unknown'
      );
      setLocalActionError(error?.message || 'Chưa xác định kết quả Dừng.');
    } finally {
      isSubmittingRef.current = false;
      setStopPending(false);
    }
  }

  function handleStopMapping() {
    void submitStopMapping();
  }

  function retryUncertainStop() {
    void submitStopMapping(true);
  }

  async function submitFinishMapping(retry) {
    const current = useMappingWorkflowStore.getState().session;
    if (isSubmittingRef.current || useMappingWorkflowStore.getState().finishAttempt ||
        useMappingWorkflowStore.getState().startAttempt ||
        isProcessing || !isCoordinatorReady || !current) return;
    if (retry ? current.status !== 'save_failed' : current.status !== 'mapping') return;

    isSubmittingRef.current = true;
    setFinishPending(true);
    setLocalActionError(null);
    const abort = new AbortController();
    finishAbortRef.current = abort;
    let attempt = null;
    try {
      // Stop action ghi stopUnconfirmed đồng bộ: hook dừng publisher ngay.
      // Backend revoke lease và zero. Nếu đang có stop inFlight thì dùng cùng promise.
      // Kết thúc phiên mapping chuyển /cmd_in sang STOP trước khi lưu.
      const acceptedStop = await controlActions.requestStop();
      await waitForMappingStop({
        requestId: acceptedStop.requestId,
        mappingSessionId: current.mappingSessionId,
        controlStore: useControlStore,
        mappingStore: useMappingWorkflowStore,
        signal: abort.signal,
      });
      if (abort.signal.aborted) return;
      const latest = useMappingWorkflowStore.getState().session;
      if (latest?.mappingSessionId !== current.mappingSessionId ||
          !['mapping', 'save_failed'].includes(latest.status)) {
        throw new Error('Phiên mapping đã đổi trước khi lưu.');
      }
      // Backend kiểm tra lại no lease + fresh stationary + gate trước khi accept.
      // UI chỉ track một AcceptedJob thật từ server, không tự tạo accepted giả.
      attempt = {
        mappingSessionId: latest.mappingSessionId,
        name: latest.name,
        requestId: mappingRequestId('req-finish'),
      };
      // Ghi trước network call: timeout không được làm mất ID nghiệp vụ này.
      if (!useMappingWorkflowStore.getState().beginFinishAttempt(attempt)) return;
      const response = await client.finishMapping(attempt);
      // Page may have unmounted while HTTP was pending. The coordinator and
      // request identity live outside this route, so keep following the job.
      await trackAcceptedFinish(client, attempt, response);
    } catch (error) {
      if (attempt) {
        useMappingWorkflowStore.getState().transitionFinishAttempt(
          attempt.requestId, 'pending', 'unknown'
        );
      }
      if (!abort.signal.aborted) {
        setLocalActionError(error.message || 'Chưa thể dừng và lưu bản đồ.');
      }
    } finally {
      if (finishAbortRef.current === abort) {
        finishAbortRef.current = null;
        isSubmittingRef.current = false;
        if (!abort.signal.aborted) setFinishPending(false);
      }
    }
  }

  async function retryUncertainFinish() {
    const attempt = useMappingWorkflowStore.getState().finishAttempt;
    if (attempt?.phase !== 'unknown' || isSubmittingRef.current || !isCoordinatorReady) return;
    if (!useMappingWorkflowStore.getState().transitionFinishAttempt(
      attempt.requestId, 'unknown', 'pending'
    )) return;
    isSubmittingRef.current = true;
    setFinishPending(true);
    const abort = new AbortController();
    finishAbortRef.current = abort;
    try {
      // Người dùng bấm retry cùng payload. Không tự retry; không tạo requestId mới.
      // Replay vẫn hợp lệ khi backend đã kết thúc session, nên không đòi session
      // còn mapping trước call này. Ledger sẽ trả đúng job cũ.
      const response = await client.finishMapping({
        mappingSessionId: attempt.mappingSessionId,
        name: attempt.name,
        requestId: attempt.requestId,
      });
      await trackAcceptedFinish(client, attempt, response);
      if (!abort.signal.aborted) {
        setLocalActionError(null);
      }
    } catch (error) {
      useMappingWorkflowStore.getState().transitionFinishAttempt(
        attempt.requestId, 'pending', 'unknown'
      );
      if (!abort.signal.aborted) {
        setLocalActionError(error.message || 'Chưa lấy lại được kết quả lưu.');
      }
    } finally {
      if (finishAbortRef.current === abort) {
        finishAbortRef.current = null;
        isSubmittingRef.current = false;
        if (!abort.signal.aborted) setFinishPending(false);
      }
    }
  }

  function handleFinishMapping() {
    return submitFinishMapping(false);
  }

  function handleRetryFinishMapping() {
    // Chỉ dùng cho SAVE_FAILED đã có kết quả xác định, tạo requestId mới.
    return submitFinishMapping(true);
  }

  const isMappingActive = Boolean(session && session.status === 'mapping');
  const isStarting = Boolean(session && session.status === 'starting');
  const isFinishing = Boolean(session && session.status === 'finishing');
  const isSaveFailed = Boolean(session && session.status === 'save_failed');
  const isSavedView = Boolean(!session && viewerContext?.kind === 'saved');
  // The primary Dừng closes the UI session without requiring /odom feedback.
  const showStop = startPending || Boolean(session);
  const actionBusy = startPending || startAttempt?.phase === 'pending' ||
    startAttempt?.phase === 'tracking' || isStarting || isFinishing || finishPending ||
    stopPending || isProcessing ||
    finishAttempt?.phase === 'pending' || finishAttempt?.phase === 'tracking';
  const canStop = Boolean(session && ['starting', 'mapping', 'save_failed'].includes(session.status)) &&
    !startPending && !finishPending && !stopPending && !stopAttempt &&
    !finishAttempt && isCoordinatorReady;

  return (
    <PageFrame
      title="Xây dựng Bản đồ SLAM (Mapping)"
      subtitle={client.kind === 'remote'
        ? 'Xem bản đồ ROS trực tiếp và quản lý phiên mapping'
        : 'Khởi tạo phiên quét SLAM 2D Occupancy Grid thời gian thực và lưu vào danh mục'}
    >
      <Stack spacing={3}>
        {client.kind === 'remote' &&
          <Alert severity="info">Bắt đầu gửi tên qua /map_name rồi yêu cầu SLAM qua /cmd_in; không cần chờ /odom. Phần mềm robot hiện chưa đọc /map_name nên tên thư mục lưu trên robot vẫn theo thời gian. Bản đồ trực tiếp lấy từ /map, nhưng bản đồ lưu trong danh mục HMI hiện là dữ liệu mô phỏng; không dùng làm bản đồ vận hành robot.</Alert>}
        {localActionError && <Alert severity="error">{localActionError}</Alert>}
        {lastError && <Alert severity="error">Lỗi quy trình: {lastError.message || String(lastError)}</Alert>}
        {gridError && <Alert severity="warning">Lỗi dữ liệu lưới: {gridError.message}</Alert>}
        {rasterError && <Alert severity="error">Lỗi render ảnh: {rasterError.message}</Alert>}
        {rosMapError && session && viewerContext?.kind !== 'saved' &&
          <Alert severity="warning">Không đọc được bản đồ ROS /map: {rosMapError.message}</Alert>}
        {client.kind === 'remote' && session && startEvidence?.status === 'pending' &&
          <Alert severity="info">Đã gửi lệnh SLAM; đang chờ dữ liệu mới sau lệnh: /odom {startEvidence.odomSeen ? '✓' : '…'}, /map {startEvidence.mapSeen ? '✓' : '…'}.</Alert>}
        {client.kind === 'remote' && session && startEvidence?.status === 'observed' &&
          <Alert severity="info">Đã nhận /odom và /map mới sau lệnh. Đây chỉ là dấu hiệu SLAM đang chạy; nếu vừa Dừng rồi Bắt đầu, dữ liệu có thể vẫn thuộc phiên robot trước vì chưa có ACK/ID phiên.</Alert>}
        {client.kind === 'remote' && session && startEvidence?.status === 'unconfirmed' &&
          <Alert severity="warning">Sau 30 giây vẫn chưa nhận đủ /odom và /map mới. Robot có thể đã nhận lệnh; kiểm tra listener SLAM, driver và ROS_MAP_ENABLED trước khi thao tác tiếp.</Alert>}
        {client.kind === 'remote' && session && startEvidence?.status === 'interrupted' &&
          <Alert severity="warning">Kết nối rosbridge đã đổi sau lệnh Start; HMI gửi STOP khi nối lại. Kiểm tra trạng thái SLAM trên robot trước khi bắt đầu lượt khác.</Alert>}
        {client.kind === 'remote' && session && startEvidence?.status === 'unknown' &&
          <Alert severity="warning">Không còn mốc theo dõi lệnh Start của phiên này. Kiểm tra trạng thái SLAM trên robot; không tự gửi lại SLAM.</Alert>}
        {client.kind === 'remote' && !session && remoteRosPending &&
          <Alert severity="info">Chưa có /odom mới. Bạn vẫn có thể bấm Bắt đầu; backend cần kết nối rosbridge để gửi lệnh cho robot.</Alert>}
        {client.kind === 'remote' && session && remoteRosPending &&
          <Alert severity="warning">Chưa nhận được /odom mới sau yêu cầu SLAM. Bạn vẫn có thể bấm Dừng; HMI sẽ đóng phiên mà không cần chờ xác nhận đứng yên.</Alert>}
        {client.kind === 'remote' && stopResult?.stopDelivery === 'sent' && !session &&
          <Alert severity="warning">Đã gửi STOP tới rosbridge và đóng phiên trên HMI. Chưa có xác nhận robot đã dừng hoặc lưu xong bản đồ; hãy kiểm tra robot trước khi dùng bản đồ.</Alert>}
        {client.kind === 'remote' && stopResult?.stopDelivery === 'unavailable' && !session &&
          <Alert severity="error">Rosbridge không sẵn sàng khi Dừng. Phiên trên HMI đã đóng nhưng chưa gửi được STOP; kiểm tra robot và khởi động lại kết nối trước phiên mới.</Alert>}
        {client.kind === 'remote' && stopResult?.stopDelivery === 'unknown' && !session &&
          <Alert severity="warning">Phiên mapping không còn hoạt động trên HMI. Chưa xác định STOP có tới robot hay không; kiểm tra robot trước phiên mới.</Alert>}



        {/* Bản đồ bên trái; camera và quy trình start/finish bên phải. */}
        <Box sx={{
          display: 'grid',
          // Camera luôn ở cùng vị trí; phiên/job chỉ thay đổi form bên dưới.
          gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1fr) 340px', lg: 'minmax(0, 1fr) 420px', xl: 'minmax(0, 1fr) 480px' },
          alignItems: 'start', gap: 2,
        }}>
          <Card variant="outlined" sx={{
            overflow: 'hidden', minWidth: 0,
            display: 'flex', flexDirection: 'column',
            minHeight: { xs: 450, md: 'calc(100vh - 270px)' },
          }}>
            <CardContent sx={{
              p: 1, '&:last-child': { pb: 1 },
              flex: 1, display: 'flex', flexDirection: 'column',
            }}>
              {displayedModel ? (
                <Map2D
                  model={displayedModel}
                  pose={displayedPose}
                  poseQuality={poseQuality}
                  showGrid={layers.grid}
                  showRobot={layers.robot}
                  showPath={layers.path}
                  tool="pan"
                  viewportMaxHeight="calc(100vh - 300px)"
                />
              ) : (
                <Box sx={{
                  flex: 1,
                  minHeight: { xs: 380, md: 'calc(100vh - 300px)' },
                  display: 'grid', placeItems: 'center', p: 2, gap: 2,
                  bgcolor: '#eceff1', borderRadius: 1,
                }}>
                  {(isStarting || isFinishing || stopPending) && <CircularProgress size={36} />}
                  <Typography variant="body2" color="text.secondary">
                    {stopPending
                        ? 'Đang đóng phiên mapping…'
                      : isStarting
                        ? 'Đang khởi động SLAM…'
                      : isFinishing
                        ? 'Đang lưu bản đồ…'
                        : client.kind === 'remote' && session && !rosMapBelongsToSession
                          ? 'Đang chờ bản đồ /map mới của phiên SLAM này…'
                        : client.kind === 'remote' && session && viewerContext?.kind !== 'saved'
                          ? rosMapMetadata?.status === 'offline'
                            ? 'Nguồn ROS /map chưa sẵn sàng. Kiểm tra node map và backend.'
                            : 'Đang chờ dữ liệu ROS /map…'
                        : session
                          ? 'Đang chờ OccupancyGrid của phiên mapping…'
                        : isSavedView
                          ? 'Đang nạp bản đồ đã lưu…'
                          : 'Bắt đầu phiên mapping để xây dựng bản đồ.'}
                  </Typography>
                </Box>
              )}
            </CardContent>
          </Card>
          <Stack spacing={2} sx={{ minWidth: 0 }}>
            {/* Không key theo mappingSessionId: start/finish không được mở lại WHEP. */}
            <NavigationCameraPanel compact showGestureStatus={false}
              caption="Chọn camera quan sát. Hướng lái theo robot." />
            <Card variant="outlined" sx={{ borderRadius: 2 }}>
              <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
                <Box component="form" onSubmit={event => {
                  if (showStop) { event.preventDefault(); return; }
                  void handleStartMapping(event);
                }}>
                  <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
                    <TextField size="small" placeholder="Tên bản đồ"
                      value={session?.name ?? mapNameInput}
                      onChange={event => setMapNameInput(event.target.value)}
                      disabled={showStop || actionBusy || !isCoordinatorReady ||
                        finishUnknown || startUnknown || stopUnknown}
                      slotProps={{ htmlInput: {
                        'data-testid': 'mapping-name-input', 'aria-label': 'Tên bản đồ', maxLength: 120,
                      } }}
                      sx={{ flex: 1, minWidth: 0, '& .MuiOutlinedInput-root': {
                        borderRadius: 1, '& fieldset': { border: '2px solid #000' },
                      } }} />
                    <Button type={showStop ? 'button' : 'submit'} variant="contained"
                      data-testid={showStop ? 'mapping-stop-button' : 'mapping-start-button'}
                      aria-busy={showStop ? stopPending : actionBusy}
                      onClick={showStop ? handleStopMapping : undefined}
                      disabled={showStop ? !canStop :
                        actionBusy || !isCoordinatorReady || finishUnknown ||
                        startUnknown || stopUnknown || !mapNameInput.trim()}
                      sx={{ minWidth: 112, py: 1, border: '2px solid #000', borderRadius: 3,
                        textTransform: 'none', fontSize: '1.15rem',
                        bgcolor: showStop ? '#d32f2f' : '#81c784', color: showStop ? '#fff' : '#000',
                        '&:hover': { bgcolor: showStop ? '#b71c1c' : '#66bb6a' },
                        '&.Mui-disabled': { bgcolor: showStop ? '#d32f2f' : '#81c784',
                          color: showStop ? '#fff' : '#263238', opacity: 0.65 },
                      }}>
                      {showStop ? 'Dừng' : 'Bắt đầu'}
                    </Button>
                  </Stack>
                </Box>
                <Typography variant="body2" color="text.secondary" role="status" sx={{ mt: 1.5 }}>
                  {stopPending ? 'Đang gửi STOP và đóng phiên trên HMI…' :
                    startPending || isStarting ? 'Đang khởi động phiên mapping…' :
                    finishPending ? 'Đang chờ xác nhận đứng yên để lưu bản đồ mô phỏng…' :
                    isFinishing ? 'Đang lưu bản đồ…' :
                    'Dừng đóng phiên trên HMI và yêu cầu robot dừng; không cần /odom xác nhận.'}
                </Typography>
                {client.kind === 'mock' && showStop && (
                  <Button variant="outlined" sx={{ mt: 1.5 }}
                    data-testid="mapping-finish-button"
                    disabled={!isMappingActive || actionBusy || Boolean(stopAttempt) ||
                      finishUnknown || !isCoordinatorReady}
                    onClick={handleFinishMapping}>
                    Dừng và lưu bản đồ mô phỏng
                  </Button>
                )}
                {startUnknown && (
                  <Alert severity="warning" sx={{ mt: 1.5 }} action={
                    <Button data-testid="mapping-start-retry-button"
                      disabled={startPending || !isCoordinatorReady}
                      onClick={retryUncertainStart}>
                      Lấy lại kết quả cùng yêu cầu
                    </Button>
                  }>
                    Chưa xác định kết quả bắt đầu mapping. Lấy lại kết quả trước khi tạo yêu cầu mới.
                  </Alert>
                )}
                {finishUnknown && (
                  <Alert severity="warning" sx={{ mt: 1.5 }} action={
                    <Button disabled={finishPending || !isCoordinatorReady} onClick={retryUncertainFinish}>
                      Lấy lại kết quả cùng yêu cầu
                    </Button>
                  }>
                    Chưa xác định kết quả lưu. Lấy lại kết quả trước khi tạo yêu cầu mới.
                  </Alert>
                )}
                {stopUnknown && (
                  <Alert severity="warning" sx={{ mt: 1.5 }} action={
                    <Button data-testid="mapping-stop-retry-button"
                      disabled={stopPending || !isCoordinatorReady}
                      onClick={retryUncertainStop}>
                      Lấy lại kết quả Dừng
                    </Button>
                  }>
                    Chưa xác định kết quả Dừng. Gửi lại cùng ID yêu cầu để tránh đóng nhầm phiên mới.
                  </Alert>
                )}
                {isSaveFailed && (
                  <Stack spacing={1} sx={{ mt: 1.5 }}>
                    <Alert severity="error">Lưu thất bại. Dữ liệu quét vẫn được giữ để thử lại.</Alert>
                    <Button variant="outlined" color="warning" data-testid="mapping-retry-button"
                      disabled={actionBusy || finishUnknown || !isCoordinatorReady}
                      onClick={handleRetryFinishMapping}>Thử lại lưu bản đồ</Button>
                  </Stack>
                )}
              </CardContent>
            </Card>
          </Stack>
        </Box>


      </Stack>
    </PageFrame>
  );
}
