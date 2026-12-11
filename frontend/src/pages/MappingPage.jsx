import { useEffect, useRef, useState } from 'react';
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
import { useMappingRosMap } from '../hooks/useMappingRosMap.js';
import { useRobotFreshness } from '../hooks/useRobotFreshness.js';
import { useRobotStore } from '../stores/robotStore.js';
import { useMappingWorkflowStore, trackAcceptedJob } from '../state/mappingWorkflowStore.js';
import { resolveRosMapPose } from '../utils/rosMapPose.js';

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
    return `Chưa xác định server đã bắt đầu mapping hay chưa${error?.code ? ` (${error.code})` : ''}. Bạn có thể lấy lại kết quả cũ hoặc bắt đầu phiên mới.`;
  }
  return error?.message || 'Lỗi khi bắt đầu tạo bản đồ';
}

export default function MappingPage() {
  const client = useRobotClient();
  const snapshot = useRobotStore((state) => state.snapshot);

  const { stale: transportStale } = useRobotFreshness(2000);

  // Workflow state từ coordinator nằm ngoài route
  const session = useMappingWorkflowStore((state) => state.session);
  const isProcessing = useMappingWorkflowStore((state) => state.processing);
  const isCoordinatorReady = useMappingWorkflowStore((state) => state.ready);
  const lastError = useMappingWorkflowStore((state) => state.lastError);

  const startAttempt = useMappingWorkflowStore((state) => state.startAttempt);
  const startUnknown = startAttempt?.phase === 'unknown';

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
  const [stopPending, setStopPending] = useState(false);
  useEffect(() => () => {
    const start = useMappingWorkflowStore.getState().startAttempt;
    if (start?.phase === 'pending') {
      useMappingWorkflowStore.getState().transitionStartAttempt(
        start.requestId, 'pending', 'unknown'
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
    if (!session?.mappingSessionId) {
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

  const { model: rosMapModel, metadata: rosMapMetadata, warning: rosMapWarning,
    admitted: rosMapBelongsToSession, current: rosMapCurrent } = useMappingRosMap({
    enabled: Boolean(session),
    sessionId: session?.mappingSessionId, startEvidence, remote: true,
  });
  const displayedModel = session ? rosMapModel : null;
  const rosPose = resolveRosMapPose(snapshot, rosMapModel?.geometry, { transportStale });
  const displayedPose = rosMapCurrent ? rosPose.pose : null;
  const poseQuality = snapshot?.localization?.status === 'lost' ? 'lost' : 'odom';

  const remoteRosPending =     (transportStale || snapshot?.rosConnected !== true);

  async function submitStartMapping(retry = false, nameOverride = null) {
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
      const name = (nameOverride ?? mapNameInput).trim();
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

  async function startNewAfterUnknown() {
    const workflowAtClick = useMappingWorkflowStore.getState();
    const previousStart = workflowAtClick.startAttempt?.phase === 'unknown'
      ? workflowAtClick.startAttempt : null;
    const previousStop = workflowAtClick.stopAttempt?.phase === 'unknown'
      ? workflowAtClick.stopAttempt : null;
    const previousName = previousStart?.name ?? workflowAtClick.session?.name;
    if (isSubmittingRef.current || !isCoordinatorReady ||
        (!previousStart && !previousStop) || !previousName) return;
    isSubmittingRef.current = true;
    setStartPending(true);
    setLocalActionError(null);
    setMapNameInput(previousName);
    let readyForNewStart = false;
    try {
      const active = await client.getActiveMappingSession();
      const current = useMappingWorkflowStore.getState();
      if (previousStart && current.startAttempt?.requestId !== previousStart.requestId) return;
      if (previousStop && current.stopAttempt?.requestId !== previousStop.requestId) return;
      if (previousStop && active.session &&
          active.session.mappingSessionId !== previousStop.mappingSessionId) {
        current.finishStop({
          requestId: previousStop.requestId,
          mappingSessionId: previousStop.mappingSessionId,
          stopDelivery: 'unknown',
        });
        current.replaceRecoveredSession(active.session);
        throw new Error('Một phiên mapping khác đang hoạt động. Kiểm tra phiên này trước khi tạo phiên mới.');
      }
      if (active.session) {
        const oldSessionId = active.session.mappingSessionId;
        try {
          await client.stopMapping({
            mappingSessionId: oldSessionId,
            requestId: mappingRequestId('req-stop-before-new'),
          });
        } catch (stopError) {
          // The STOP reply may have been lost after the DB session closed.
          const checked = await client.getActiveMappingSession().catch(() => null);
          if (!checked || checked.session?.mappingSessionId === oldSessionId) throw stopError;
        }
        const checked = await client.getActiveMappingSession();
        if (checked.session) {
          useMappingWorkflowStore.getState().replaceRecoveredSession(checked.session);
          throw new Error('Phiên mapping trước vẫn đang hoạt động. Hãy Dừng phiên đó trước.');
        }
      }
      const workflow = useMappingWorkflowStore.getState();
      if (previousStart && !workflow.abandonUnknownStart(previousStart.requestId)) return;
      if (previousStop && !workflow.finishStop({
        requestId: previousStop.requestId,
        mappingSessionId: previousStop.mappingSessionId,
        stopDelivery: 'unknown',
      })) return;
      workflow.replaceRecoveredSession(null);
      readyForNewStart = true;
    } catch (error) {
      setLocalActionError(error?.message || 'Chưa kiểm tra được phiên mapping trước.');
    } finally {
      isSubmittingRef.current = false;
      setStartPending(false);
    }
    if (readyForNewStart) void submitStartMapping(false, previousName);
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

  const isStarting = Boolean(session && session.status === 'starting');
  const isFinishing = Boolean(session && session.status === 'finishing');
  // The primary Dừng closes the UI session without requiring /odom feedback.
  const showStop = startPending || Boolean(session);
  const actionBusy = startPending || startAttempt?.phase === 'pending' ||
    startAttempt?.phase === 'tracking' || isStarting || isFinishing ||
    stopPending || isProcessing;
  const canStop = Boolean(session && ['starting', 'mapping', 'save_failed'].includes(session.status)) &&
    !startPending && !stopPending && !stopAttempt &&
    isCoordinatorReady;

  return (
    <PageFrame
      title="Xây dựng Bản đồ SLAM (Mapping)"
      subtitle="Xem bản đồ ROS trực tiếp và quản lý phiên mapping"
    >
      <Stack spacing={3}>
        {          <Alert severity="info">Bắt đầu gửi tên qua /map_name rồi yêu cầu SLAM qua /cmd_in; không cần chờ /odom. Phần mềm robot hiện chưa đọc /map_name nên tên thư mục lưu trên robot vẫn theo thời gian. Bản đồ hiển thị lấy trực tiếp từ /map. Bản đồ đã lưu được đọc từ thư mục bản đồ trên robot ở trang Điều hướng.</Alert>}
        {localActionError && <Alert severity="error">{localActionError}</Alert>}
        {lastError && <Alert severity="error">Lỗi quy trình: {lastError.message || String(lastError)}</Alert>}
        {session && startEvidence?.status === 'pending' &&
          <Alert severity="info">Đã gửi lệnh SLAM; đang chờ dữ liệu mới sau lệnh: /odom {startEvidence.odomSeen ? '✓' : '…'}, /map {startEvidence.mapSeen ? '✓' : '…'}.</Alert>}
        {session && startEvidence?.status === 'observed' &&
          <Alert severity="info">Đã nhận /odom và /map mới sau lệnh. Đây chỉ là dấu hiệu SLAM đang chạy; nếu vừa Dừng rồi Bắt đầu, dữ liệu có thể vẫn thuộc phiên robot trước vì chưa có ACK/ID phiên.</Alert>}
        {session && startEvidence?.status === 'unconfirmed' &&
          <Alert severity="warning">Sau 30 giây vẫn chưa nhận đủ /odom và /map mới. Robot có thể đã nhận lệnh; kiểm tra listener SLAM, driver và ROS_MAP_ENABLED trước khi thao tác tiếp.</Alert>}
        {session && startEvidence?.status === 'interrupted' &&
          <Alert severity="warning">Kết nối rosbridge đã đổi sau lệnh Start; HMI gửi STOP khi nối lại. Kiểm tra trạng thái SLAM trên robot trước khi bắt đầu lượt khác.</Alert>}
        {session && startEvidence?.status === 'unknown' &&
          <Alert severity="warning">Không còn mốc theo dõi lệnh Start của phiên này. Kiểm tra trạng thái SLAM trên robot; không tự gửi lại SLAM.</Alert>}
        {!session && remoteRosPending &&
          <Alert severity="info">Chưa có /odom mới. Bạn vẫn có thể bấm Bắt đầu; backend cần kết nối rosbridge để gửi lệnh cho robot.</Alert>}
        {session && remoteRosPending &&
          <Alert severity="warning">Chưa nhận được /odom mới sau yêu cầu SLAM. Bạn vẫn có thể bấm Dừng; HMI sẽ đóng phiên mà không cần chờ xác nhận đứng yên.</Alert>}
        {stopResult?.stopDelivery === 'sent' && !session &&
          <Alert severity="warning">Đã gửi STOP tới rosbridge và đóng phiên trên HMI. Chưa có xác nhận robot đã dừng hoặc lưu xong bản đồ; hãy kiểm tra robot trước khi dùng bản đồ.</Alert>}
        {stopResult?.stopDelivery === 'unavailable' && !session &&
          <Alert severity="error">Rosbridge không sẵn sàng khi Dừng. Phiên trên HMI đã đóng nhưng chưa gửi được STOP; kiểm tra robot và khởi động lại kết nối trước phiên mới.</Alert>}
        {stopResult?.stopDelivery === 'unknown' && !session &&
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
                        : session && !rosMapBelongsToSession
                          ? 'Đang chờ bản đồ /map mới của phiên SLAM này…'
                        : session
                          ? rosMapMetadata?.status === 'offline'
                            ? 'Nguồn ROS /map chưa sẵn sàng. Kiểm tra node map và backend.'
                            : 'Đang chờ dữ liệu ROS /map…'
                        : session
                          ? 'Đang chờ OccupancyGrid của phiên mapping…'
                          : 'Bắt đầu phiên mapping để xây dựng bản đồ.'}
                  </Typography>
                </Box>
              )}
              {rosMapWarning && session &&
                <Alert severity="warning" data-testid="mapping-ros-map-warning" sx={{ mt: 1 }}>
                  {rosMapWarning}
                </Alert>}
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
                        startUnknown || stopUnknown}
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
                        actionBusy || !isCoordinatorReady ||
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
                    isFinishing ? 'Đang lưu bản đồ…' :
                    'Dừng đóng phiên trên HMI và yêu cầu robot dừng; không cần /odom xác nhận.'}
                </Typography>
                {startUnknown && (
                  <Alert severity="warning" sx={{ mt: 1.5 }} action={
                    <Stack direction="column" spacing={0.5}>
                      <Button data-testid="mapping-start-new-button"
                        disabled={startPending || !isCoordinatorReady}
                        onClick={() => { void startNewAfterUnknown(); }}>
                        Bắt đầu phiên mới
                      </Button>
                      <Button data-testid="mapping-start-retry-button"
                        disabled={startPending || !isCoordinatorReady}
                        onClick={retryUncertainStart}>
                        Lấy lại kết quả cũ
                      </Button>
                    </Stack>
                  }>
                    Chưa xác định kết quả bắt đầu mapping. Bạn có thể tạo phiên mới; HMI sẽ kiểm tra và gửi STOP cho phiên cũ nếu còn hoạt động.
                  </Alert>
                )}
                {stopUnknown && (
                  <Alert severity="warning" sx={{ mt: 1.5 }} action={
                    <Stack direction="column" spacing={0.5}>
                      <Button data-testid="mapping-stop-new-button"
                        disabled={startPending || stopPending || !isCoordinatorReady}
                        onClick={() => { void startNewAfterUnknown(); }}>
                        Bắt đầu phiên mới
                      </Button>
                      <Button data-testid="mapping-stop-retry-button"
                        disabled={startPending || stopPending || !isCoordinatorReady}
                        onClick={retryUncertainStop}>
                        Lấy lại kết quả Dừng
                      </Button>
                    </Stack>
                  }>
                    Chưa xác định kết quả Dừng. Bạn có thể lấy lại kết quả hoặc bắt đầu phiên mới sau khi HMI kiểm tra phiên cũ.
                  </Alert>
                )}
              </CardContent>
            </Card>
          </Stack>
        </Box>


      </Stack>
    </PageFrame>
  );
}
