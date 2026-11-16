import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogContentText, DialogTitle, Grid, IconButton, MenuItem, Select, Stack, Typography } from '@mui/material';
import PageFrame from '../components/layout/PageFrame.jsx';
import NavigationWorkspace from '../components/navigation/NavigationWorkspace.jsx';
import RosNavigationWorkspace from '../components/navigation/RosNavigationWorkspace.jsx';
import NavigationDriveCamera from '../components/navigation/NavigationDriveCamera.jsx';
import NavigationControlPanel, {
  NavigationControlProvider, NavigationControlToolbar,
} from '../components/control/NavigationControlPanel.jsx';
import MissionPanel from '../components/navigation/MissionPanel.jsx';
import WaypointEditor from '../components/navigation/WaypointEditor.jsx';
import RobotStatusCard from '../components/status/RobotStatusCard.jsx';
import { useRobotClient } from '../hooks/useRobotClient.js';
import { useRosMap } from '../hooks/useRosMap.js';
import { useNavigationWorkflowStore } from '../state/navigationWorkflowStore.js';
import { useMappingWorkflowStore } from '../state/mappingWorkflowStore.js';
import { useControlStore } from '../state/controlStore.js';
import { useMissionStore } from '../state/missionStore.js';
import { useRobotStore } from '../stores/robotStore.js';

const keyOf = map => JSON.stringify([map.id, map.revision]);
const MAPPING_BLOCK_REASON = 'Đang có phiên SLAM. Hãy Dừng phiên mapping trước khi chuyển sang AUTO.';
export default function NavigationPage() {
  const client = useRobotClient();
  const [maps, setMaps] = useState([]);
  const [invalidMapCount, setInvalidMapCount] = useState(0);
  const [candidateMapId, setCandidateMapId] = useState('');
  const [robotMapSelection, setRobotMapSelection] = useState(null);
  const [robotMapSelectionError, setRobotMapSelectionError] = useState('');
  const [robotMapSelectionBusy, setRobotMapSelectionBusy] = useState(false);
  const [selectionClock, setSelectionClock] = useState(0);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [mapMenuOpen, setMapMenuOpen] = useState(false);
  const [mapToDelete, setMapToDelete] = useState(null);
  const [mapDeleteBusy, setMapDeleteBusy] = useState(false);
  const [mapDeleteError, setMapDeleteError] = useState('');
  const deleteLock = useRef(false);
  const deleteIntent = useRef(0);
  const catalogRequest = useRef(0);
  const [mapSource, setMapSource] = useState(() =>
    typeof client.getRosMap === 'function' ? 'ros' : 'saved');
  const [selectionMode, setSelectionMode] = useState(null);
  const [selectionStatus, setSelectionStatus] = useState('');
  const [originalPosition, setOriginalPosition] = useState(undefined);
  const [poseBusy, setPoseBusy] = useState(false);
  const poseLock = useRef(false);
  const selectionIntent = useRef(0);
  const mapSelectionIntent = useRef(0);
  const catalogRevision = useMappingWorkflowStore(state => state.catalogRefreshRevision);
  const mappingSession = useMappingWorkflowStore(state => state.session);
  const selectedMap = useNavigationWorkflowStore(state => state.selectedMap);
  const activeMissionId = useMissionStore(state => state.activeMissionId);
  // Pose/velocity arrive continuously; only these booleans affect the page.
  // The map/status children own their own pose and freshness subscriptions.
  const robotMappingActive = useRobotStore(state => Boolean(
    state.snapshot?.activeMappingSessionId || state.snapshot?.mode === 'mapping'));
  const poseObservedAfterSelection = useRobotStore(state =>
    Number.isInteger(robotMapSelection?.odomSequence) &&
    Number.isInteger(state.snapshot?.poseObservationSequence) &&
    state.snapshot.poseObservationSequence >= robotMapSelection.odomSequence);
  const remoteMaps = client.kind === 'remote';
  const supportsRosMap = typeof client.getRosMap === 'function';
  const showRosSource = remoteMaps || mapSource === 'ros';
  const robotMapCommandReady = ['sent', 'observed'].includes(robotMapSelection?.status) &&
    robotMapSelection.mapId === candidateMapId && maps.some(map => map.id === robotMapSelection.mapId);
  const robotMapObserved = robotMapSelection?.status === 'observed' &&
    robotMapSelection.mapId === candidateMapId && maps.some(map => map.id === robotMapSelection.mapId);
  const { model: rosMapModel, metadata: rosMapMetadata, error: rosMapError } = useRosMap(
    showRosSource && (!remoteMaps || robotMapObserved),
    remoteMaps ? robotMapSelection?.selectionId || 'unselected' : 'default');
  const activeRosMapModel = remoteMaps && !robotMapObserved ? null : rosMapModel;
  const robotPoseFreshForSelection = !remoteMaps || Boolean(robotMapObserved && poseObservedAfterSelection);
  const savedMapKey = selectedMap && maps.some(map => keyOf(map) === keyOf(selectedMap))
    ? keyOf(selectedMap) : '';
  const showSavedMap = !remoteMaps && !showRosSource && Boolean(selectedMap) && !loading;
  const mappingActive = Boolean(mappingSession || robotMappingActive);
  const initialPoseBlockReason = mappingActive ? MAPPING_BLOCK_REASON : '';
  const robotMapTimedOut = robotMapSelection?.status === 'sent' &&
    selectionClock - robotMapSelection.sentAt >= 30000;

  useEffect(() => {
    if (remoteMaps) useNavigationWorkflowStore.getState().setSelectedMap(null);
    return () => {
      mapSelectionIntent.current += 1;
      deleteIntent.current += 1;
    };
  }, [remoteMaps]);

  function mappingActiveNow() {
    const snapshot = useRobotStore.getState().snapshot;
    return Boolean(useMappingWorkflowStore.getState().session || snapshot?.activeMappingSessionId ||
      snapshot?.mode === 'mapping');
  }

  useEffect(() => {
    let active = true;
    const mapIntent = mapSelectionIntent.current;
    client.getOriginalPosition().then(result => {
      if (active && mapIntent === mapSelectionIntent.current) {
        setOriginalPosition(result.originalPosition);
      }
    }).catch(cause => {
      if (active && mapIntent === mapSelectionIntent.current) {
        setSelectionStatus(`Không đọc được vị trí ban đầu: ${cause.message}`);
      }
    });
    return () => { active = false; };
  }, [client]);

  async function selectPoseMode(mode) {
    if (mode !== 'initial') {
      selectionIntent.current += 1;
      if (mode === 'goal' && mappingActiveNow()) {
        setSelectionMode(null);
        setSelectionStatus(MAPPING_BLOCK_REASON);
        return;
      }
      if (mode === 'goal' && remoteMaps && (!robotMapObserved || !originalPosition)) {
        setSelectionMode(null);
        setSelectionStatus('Hãy chọn điểm hiện tại trên bản đồ mới trước khi đặt đích.');
        return;
      }
      setSelectionMode(mode);
      setSelectionStatus(mode === 'goal'
        ? 'Nhấn vào điểm đích trên bản đồ rồi kéo theo hướng robot cần quay.' : '');
      return;
    }
    if (remoteMaps && !robotMapCommandReady) {
      setSelectionStatus('Hãy xác nhận bản đồ và gửi /selected_map trước khi chuyển AUTO.');
      return;
    }
    if (poseLock.current || originalPosition === undefined || activeMissionId ||
        useControlStore.getState().lease || useControlStore.getState().phase === 'acquiring') return;
    if (mappingActiveNow()) {
      setSelectionStatus(MAPPING_BLOCK_REASON);
      return;
    }
    const intent = ++selectionIntent.current;
    poseLock.current = true;
    setPoseBusy(true);
    try {
      const result = await client.beginAutoPoseSelection();
      if (intent !== selectionIntent.current) return;
      setOriginalPosition(result.originalPosition);
      useNavigationWorkflowStore.getState().clearDraft();
      setSelectionMode('initial');
      setSelectionStatus(remoteMaps && !robotMapObserved
        ? 'Đã gửi AUTO qua /cmd_in. Đang chờ /map và /odom của bản đồ đã chọn trước khi đặt vị trí hiện tại.'
        : showRosSource && !activeRosMapModel
          ? 'Đã gửi AUTO qua /cmd_in. Robot có thể đang dùng vị trí cũ. Chọn vị trí hiện tại ngay khi ROS /map xuất hiện.'
          : 'Đã gửi AUTO qua /cmd_in. Robot có thể đang dùng vị trí cũ. Hãy chọn vị trí hiện tại trên bản đồ ngay.');
    } catch (cause) {
      if (intent !== selectionIntent.current) return;
      setSelectionMode(null);
      setSelectionStatus(cause.code === 'NOT_FOUND' || cause.message === 'NOT_FOUND'
        ? 'Backend chưa có API chuyển AUTO (404). Hãy khởi động lại backend bằng mã mới sau khi robot an toàn.'
        : `Không chuyển được sang AUTO: ${cause.message}`);
    } finally {
      poseLock.current = false;
      setPoseBusy(false);
    }
  }

  async function selectInitialPose(pose) {
    if (remoteMaps && !robotMapObserved) return;
    if (mappingActiveNow()) {
      setSelectionMode(null);
      setSelectionStatus(MAPPING_BLOCK_REASON);
      return;
    }
    if (poseLock.current || originalPosition === undefined || activeMissionId ||
        useControlStore.getState().lease || useControlStore.getState().phase === 'acquiring') return;
    poseLock.current = true;
    setPoseBusy(true);
    const mapIntent = mapSelectionIntent.current;
    try {
      const result = await client.setOriginalPosition({ x: pose.x, y: pose.y, theta: pose.yaw });
      if (mapIntent !== mapSelectionIntent.current) return;
      setOriginalPosition(result.originalPosition);
      setSelectionStatus('Đã lưu vị trí và hướng ban đầu của robot.');
      setSelectionMode(null);
    } catch (cause) {
      if (mapIntent !== mapSelectionIntent.current) return;
      setSelectionStatus(`Không lưu được vị trí ban đầu: ${cause.message}`);
    } finally {
      poseLock.current = false;
      setPoseBusy(false);
    }
  }

  async function selectGoalPose(goal) {
    if (mappingActiveNow()) {
      setSelectionMode(null);
      setSelectionStatus(MAPPING_BLOCK_REASON);
      return;
    }
    if (remoteMaps && (!robotMapObserved || !originalPosition)) {
      setSelectionMode(null);
      setSelectionStatus('Hãy chọn điểm hiện tại trên bản đồ mới trước khi đặt đích.');
      return;
    }
    if (poseLock.current || activeMissionId || useControlStore.getState().lease) return;
    poseLock.current = true;
    setPoseBusy(true);
    const mapIntent = mapSelectionIntent.current;
    try {
      const target = goal ? [{ x: goal.x, y: goal.y, theta: goal.yaw }] : [];
      await client.setTarget({ target });
      if (mapIntent !== mapSelectionIntent.current) return;
      useNavigationWorkflowStore.getState().setRouteDraft(goal ? [goal] : []);
      setSelectionMode(null);
      setSelectionStatus(goal ? 'Đã gửi điểm đích và hướng tới robot qua /cmd_in.' : 'Đã xóa điểm đích.');
    } catch (cause) {
      if (mapIntent !== mapSelectionIntent.current) return;
      setSelectionStatus(`Không gửi được điểm đích: ${cause.message}`);
    } finally {
      poseLock.current = false;
      setPoseBusy(false);
    }
  }

  async function selectRobotMap() {
    if (!remoteMaps || !candidateMapId || deleteLock.current || robotMapSelectionBusy || mappingActiveNow() ||
        poseLock.current || poseBusy || activeMissionId ||
        !maps.some(map => map.id === candidateMapId)) return;
    const intent = ++mapSelectionIntent.current;
    selectionIntent.current += 1;
    const mapId = candidateMapId;
    setRobotMapSelectionBusy(true);
    setRobotMapSelection(null);
    setRobotMapSelectionError('');
    setSelectionMode(null);
    setSelectionStatus('');
    setOriginalPosition(null);
    useNavigationWorkflowStore.getState().clearDraft();
    try {
      const result = await client.selectRobotMap({ mapId });
      if (intent !== mapSelectionIntent.current) return;
      const sentAt = Date.now();
      setSelectionClock(sentAt);
      setRobotMapSelection({ ...result, sentAt });
    } catch (cause) {
      if (intent !== mapSelectionIntent.current) return;
      setRobotMapSelectionError(`Không gửi được /selected_map: ${cause.message}`);
      // Refresh detects a map removed between listing and selection.
      if (cause.code === 'MAP_NOT_FOUND' || cause.code === 'NOT_FOUND') {
        setRefresh(value => value + 1);
      }
    } finally {
      if (intent === mapSelectionIntent.current) setRobotMapSelectionBusy(false);
    }
  }

  async function deleteRobotMap() {
    if (!mapToDelete || deleteLock.current || mappingActiveNow() || activeMissionId) return;
    deleteLock.current = true;
    setMapDeleteBusy(true);
    setMapDeleteError('');
    const intent = ++deleteIntent.current;
    const mapId = mapToDelete.id;
    catalogRequest.current += 1; // Ignore a catalog GET started before deletion.
    try {
      await client.deleteRobotMap({ mapId });
      if (intent !== deleteIntent.current) return;
      setMaps(previous => previous.filter(map => map.id !== mapId));
      setCandidateMapId(previous => previous === mapId ? '' : previous);
      if (robotMapSelection?.mapId === mapId) {
        mapSelectionIntent.current += 1;
        selectionIntent.current += 1;
        setRobotMapSelection(null);
        setRobotMapSelectionError('');
        setSelectionMode(null);
        setSelectionStatus('');
        setOriginalPosition(null);
        useNavigationWorkflowStore.getState().clearDraft();
      }
      setMapToDelete(null);
    } catch (cause) {
      if (intent !== deleteIntent.current) return;
      const messages = {
        MAP_DELETE_FORBIDDEN: 'Backend không có quyền xóa file trong thư mục bản đồ.',
        MAP_DELETE_CONFLICT: 'File bản đồ đã thay đổi hoặc có dữ liệu dùng chung chưa xác định. Hãy làm mới danh sách.',
        MAP_DELETE_FAILED: 'Không hoàn tất việc xóa file. Hãy kiểm tra quyền ghi và log backend; danh sách sẽ được tải lại.',
        MAP_NOT_FOUND: 'Bản đồ đã được xóa hoặc di chuyển. Danh sách sẽ được tải lại.',
        MAPPING_ACTIVE_OR_UNKNOWN: 'Hãy Dừng phiên tạo bản đồ trước khi xóa.',
        MISSION_ACTIVE_OR_UNKNOWN: 'Hãy dừng nhiệm vụ điều hướng trước khi xóa.',
      };
      setMapDeleteError(messages[cause.code] || `Không xóa được bản đồ: ${cause.message}`);
    } finally {
      deleteLock.current = false;
      if (intent === deleteIntent.current) {
        setMapDeleteBusy(false);
        setRefresh(value => value + 1);
      }
    }
  }

  useEffect(() => {
    const selectionId = robotMapSelection?.selectionId;
    // Keep observing after the first /map and /odom. Another browser can select
    // a different map, or rosbridge can disconnect while this page stays open.
    if (!remoteMaps || !selectionId ||
        !['sent', 'observed'].includes(robotMapSelection.status)) return undefined;
    let active = true;
    let timer;
    let inFlight = false;
    let status = robotMapSelection.status;
    let refreshPending = false;
    const visible = () => document.visibilityState !== 'hidden';
    async function poll() {
      clearTimeout(timer);
      if (!active || !visible()) return;
      if (inFlight) { refreshPending = true; return; }
      inFlight = true;
      try {
        const result = await client.getRobotMapSelection(selectionId);
        if (!active) return;
        status = result.status;
        setRobotMapSelection(previous => {
          if (previous?.selectionId !== selectionId) return previous;
          // Avoid a page render for identical status responses. The API is a
          // flat DTO; sentAt is a local deadline, never replaced by polling.
          if (Object.keys(result).every(key => result[key] === previous[key])) return previous;
          return { ...result, sentAt: previous.sentAt };
        });
        setRobotMapSelectionError('');
      } catch (cause) {
        if (!active) return;
        setRobotMapSelectionError(cause.status === 404
          ? 'Bản đồ đã bị xóa hoặc lựa chọn không còn hiệu lực. Hãy làm mới danh sách và chọn lại bản đồ.'
          : `Chưa kiểm tra được dữ liệu ROS sau lệnh chọn bản đồ: ${cause.message}`);
        if (cause.code === 'NOT_FOUND' || cause.status === 404) {
          setRobotMapSelection(previous => previous?.selectionId === selectionId
            ? { ...previous, status: 'interrupted' } : previous);
        }
      } finally {
        inFlight = false;
        if (active && visible()) {
          if (status === 'sent') setSelectionClock(Date.now());
          // Keep a bounded check after observed: another browser can supersede
          // this selection. Hidden tabs do no work; focus revalidates at once.
          timer = setTimeout(poll, refreshPending ? 0 : status === 'observed' ? 5000 : 1000);
          refreshPending = false;
        }
      }
    }
    function resume() {
      clearTimeout(timer);
      if (visible()) void poll();
    }
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('focus', resume);
    };
  }, [client, remoteMaps, robotMapSelection?.selectionId, robotMapSelection?.status]);

  useEffect(() => {
    let active = true;
    const request = ++catalogRequest.current;
    const current = () => active && request === catalogRequest.current;
    if (remoteMaps) {
      client.listRobotMaps().then(catalog => {
        if (!current()) return;
        setMaps(catalog.maps);
        setInvalidMapCount(catalog.invalidCount);
        setCandidateMapId(previous => catalog.maps.some(map => map.id === previous) ? previous : '');
        setError(null);
      }).catch(cause => {
        if (!current()) return;
        setMaps([]);
        setInvalidMapCount(0);
        setCandidateMapId('');
        setError(`Không đọc được thư mục bản đồ: ${cause.message}`);
      }).finally(() => { if (current()) setLoading(false); });
      return () => { active = false; };
    }
    client.listMaps().then(catalog => {
      if (!current()) return;
      setMaps(catalog);
      setError(null);
      const store = useNavigationWorkflowStore.getState();
      const selected = catalog.find(map => store.selectedMap && keyOf(map) === keyOf(store.selectedMap))
        || catalog.find(map => map.status === 'ready') || null;
      store.setSelectedMap(selected);
    }).catch(cause => {
      if (current()) setError(cause.message);
    }).finally(() => { if (current()) setLoading(false); });
    return () => { active = false; };
  }, [client, catalogRevision, refresh, remoteMaps]);

  return (
    <PageFrame>
      <Stack spacing={2}>
        <Stack direction="row" spacing={2} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="h6">Điều hướng</Typography>
          {remoteMaps ? <>
            <Select id="map-selector-select" size="small" displayEmpty
              open={mapMenuOpen} onOpen={() => setMapMenuOpen(true)} onClose={() => setMapMenuOpen(false)}
              disabled={mapDeleteBusy || robotMapSelectionBusy}
              value={candidateMapId}
              renderValue={id => maps.find(map => map.id === id)?.name || 'Chọn bản đồ từ thư mục robot'}
              onChange={event => {
                setCandidateMapId(event.target.value);
                selectionIntent.current += 1;
                setSelectionMode(null);
              }}
              inputProps={{ 'aria-label': 'Bản đồ trên robot' }}>
              <MenuItem value="" disabled>Chọn bản đồ từ thư mục robot</MenuItem>
              {maps.map(map => <MenuItem key={map.id} value={map.id} aria-label={map.name}>
                <Typography component="span" sx={{ flexGrow: 1 }}>{map.name}</Typography>
                <IconButton size="small" aria-label={`Xóa map ${map.name}`} sx={{ ml: 2 }}
                  disabled={mappingActive || Boolean(activeMissionId) || poseBusy}
                  onKeyDown={event => event.stopPropagation()}
                  onClick={event => {
                    event.stopPropagation();
                    setMapMenuOpen(false);
                    setMapDeleteError('');
                    setMapToDelete(map);
                  }}>
                  <span aria-hidden="true">×</span>
                </IconButton>
              </MenuItem>)}
            </Select>
            <Button size="small" variant="contained" data-testid="confirm-robot-map"
              disabled={!candidateMapId || mapDeleteBusy || robotMapSelectionBusy || poseBusy || mappingActive || Boolean(activeMissionId)}
              onClick={() => void selectRobotMap()}>
              {robotMapSelectionBusy ? 'Đang gửi…' : 'Xác nhận chọn bản đồ'}
            </Button>
            <Button size="small" variant="outlined" data-testid="refresh-robot-maps"
              disabled={mapDeleteBusy}
              onClick={() => setRefresh(value => value + 1)}>Làm mới danh sách</Button>
          </> : <Select id="map-selector-select" size="small" displayEmpty
            value={showRosSource ? 'ros' : savedMapKey}
            onOpen={() => setRefresh(value => value + 1)}
            onChange={event => {
              if (event.target.value === 'ros') {
                selectionIntent.current += 1;
                setSelectionMode(null);
                setMapSource('ros');
                return;
              }
              const selected = maps.find(map => keyOf(map) === event.target.value);
              if (selected) {
                selectionIntent.current += 1;
                setSelectionMode(null);
                setMapSource('saved');
                useNavigationWorkflowStore.getState().setSelectedMap(selected);
              }
            }}>
            <MenuItem value="" disabled>Chọn bản đồ để xem</MenuItem>
            {supportsRosMap && <MenuItem value="ros">ROS /map (trực tiếp)</MenuItem>}
            {maps.map(map => <MenuItem key={keyOf(map)} value={keyOf(map)}>
              {map.name} ({map.revision})
            </MenuItem>)}
          </Select>}
          {showRosSource && activeRosMapModel && <Chip size="small" color={rosMapError ? 'warning' : 'success'} variant="outlined"
            label={`ROS /map${rosMapError ? ' (kết nối gián đoạn)' : ''} · ${activeRosMapModel.geometry.width}×${activeRosMapModel.geometry.height} · ${activeRosMapModel.geometry.resolution.toFixed(3)} m/ô`} />}
        </Stack>
        {error && <Alert severity="error">{error}</Alert>}
        {remoteMaps && !error && !loading && maps.length === 0 && <Alert severity="info" data-testid="robot-map-empty">
          {invalidMapCount ? `Không có bản đồ hợp lệ; đã bỏ qua ${invalidMapCount} bản đồ thiếu hoặc hỏng file.`
            : 'Thư mục bản đồ hiện chưa có bản đồ nào đã lưu hoàn chỉnh.'}
        </Alert>}
        {remoteMaps && invalidMapCount > 0 && maps.length > 0 && <Alert severity="warning">
          Đã bỏ qua {invalidMapCount} bản đồ thiếu hoặc hỏng file.
        </Alert>}
        {remoteMaps && robotMapSelectionError && <Alert severity="error" data-testid="robot-map-selection-error">
          {robotMapSelectionError}
        </Alert>}
        {remoteMaps && robotMapSelection?.status === 'sent' && <Alert severity={robotMapTimedOut ? 'warning' : 'info'}
          data-testid="robot-map-selection-status">
          Đã gửi lựa chọn {maps.find(map => map.id === robotMapSelection.mapId)?.name || robotMapSelection.mapId}
          {' '}qua /selected_map. Đang chờ dữ liệu ROS mới: /map {robotMapSelection.mapMatched
            ? 'khớp bản đồ đã chọn' : robotMapSelection.mapObserved ? 'đã nhận nhưng chưa khớp bản đồ đã chọn' : '…'},
          {' '}/odom {robotMapSelection.odomObserved ? '✓' : '…'}.
          {robotMapTimedOut && ' Quá 30 giây chưa nhận đủ dữ liệu; kiểm tra node tải bản đồ và kết nối ROS.'}
        </Alert>}
        {remoteMaps && robotMapSelection?.status === 'observed' && <Alert severity="info"
          data-testid="robot-map-selection-status">
          Đã nhận /map và /odom mới sau khi gửi /selected_map. Robot chưa có ACK xác nhận đã tải đúng bản đồ.
        </Alert>}
        {remoteMaps && robotMapSelection?.status === 'interrupted' && <Alert severity="warning"
          data-testid="robot-map-selection-status">
          Kết nối ROS hoặc backend bị gián đoạn khi chờ dữ liệu bản đồ. Kiểm tra robot rồi chọn lại bản đồ.
        </Alert>}
        {remoteMaps && robotMapSelection?.status === 'superseded' && <Alert severity="warning"
          data-testid="robot-map-selection-status">
          Có lựa chọn bản đồ mới hơn từ một cửa sổ khác. Làm mới danh sách và chọn lại nếu cần.
        </Alert>}
        {remoteMaps && robotMapSelection?.status === 'observed' && !robotMapObserved && <Alert severity="warning">
          {maps.some(map => map.id === robotMapSelection.mapId)
            ? 'Bản đồ đang xem khác lựa chọn trong danh sách. Bản đồ mới chưa được gửi; hãy bấm Xác nhận chọn bản đồ.'
            : 'Bản đồ đã chọn không còn trong thư mục; hãy làm mới danh sách và chọn bản đồ khác.'}
        </Alert>}
        {showRosSource && rosMapError && <Alert severity="warning">Không đọc được ROS /map: {rosMapError.message}</Alert>}
        {/* Camera và lease owner giữ cùng vị trí qua loading/chọn map.
            Chỉ vùng bản đồ thay đổi; không dựng lại video khi catalog cập nhật. */}
        <NavigationControlProvider>
          <Grid container spacing={2}>
            <Grid size={{ xs: 12, md: 8 }}>
              <Stack spacing={1.5}>
                <NavigationControlToolbar selectionMode={selectionMode}
                  onSelectMode={selectPoseMode}
                  canSelectInitial={!poseBusy && originalPosition !== undefined && !activeMissionId &&
                    !mappingActive && (remoteMaps ? robotMapCommandReady : showRosSource || showSavedMap)}
                  canSelectGoal={!poseBusy && !activeMissionId && !mappingActive &&
                    (showRosSource ? Boolean(activeRosMapModel) && (!remoteMaps || Boolean(originalPosition))
                      : showSavedMap)}
                  initialPoseBlockReason={initialPoseBlockReason}
                  selectionStatus={selectionStatus} />
                {showRosSource
                  ? remoteMaps && !robotMapObserved
                    ? <Typography>{robotMapSelection?.status === 'sent'
                      ? 'Đang chờ /map và /odom mới của bản đồ vừa chọn…'
                      : 'Chọn và xác nhận một bản đồ để robot phát /map và /odom.'}</Typography>
                    : activeRosMapModel
                    ? <RosNavigationWorkspace model={activeRosMapModel} selectionMode={selectionMode}
                      hideRobotPose={!robotPoseFreshForSelection}
                      initialPosition={originalPosition}
                      onInitialPoseSelect={selectInitialPose} onGoalSelected={selectGoalPose} />
                    : <Typography>{rosMapMetadata?.status === 'waiting'
                      ? 'Đang chờ dữ liệu ROS /map…'
                      : 'Nguồn ROS /map chưa sẵn sàng. Kiểm tra node map và backend.'}</Typography>
                  : showSavedMap
                    ? <NavigationWorkspace currentMap={selectedMap} selectionMode={selectionMode}
                      initialPosition={originalPosition}
                      onSelectMode={mode => { selectionIntent.current += 1; setSelectionMode(mode); }} onInitialPoseSelect={selectInitialPose}
                      onGoalSelected={selectGoalPose} />
                    : loading ? <CircularProgress /> : <Typography>Không có bản đồ sẵn sàng.</Typography>}
                {showRosSource && !remoteMaps && <Alert severity="info">
                  Có thể chọn điểm đích trên ROS /map để cập nhật /cmd_in. Chọn bản đồ đã lưu để tạo tuyến và quản lý nhiệm vụ.
                </Alert>}
              </Stack>
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <Stack spacing={2}>
                <NavigationDriveCamera />
                <NavigationControlPanel />
                <RobotStatusCard hidePose={remoteMaps && !robotPoseFreshForSelection} />
                {showSavedMap && <MissionPanel selectedMap={selectedMap}
                  originalPosition={originalPosition} onOriginalPositionChange={setOriginalPosition} />}
                {showSavedMap && <WaypointEditor currentMap={selectedMap} />}
              </Stack>
            </Grid>
          </Grid>
        </NavigationControlProvider>
      </Stack>
      <Dialog open={Boolean(mapToDelete)} onClose={() => { if (!deleteLock.current) setMapToDelete(null); }}
        aria-labelledby="delete-map-title" aria-describedby="delete-map-description">
        <DialogTitle id="delete-map-title">Xóa bản đồ</DialogTitle>
        <DialogContent>
          <DialogContentText id="delete-map-description">
            Bạn có chắc muốn xóa map {mapToDelete?.name} không?
          </DialogContentText>
          {mapDeleteError && <Alert severity="error" sx={{ mt: 2 }}>{mapDeleteError}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button autoFocus variant="outlined" disabled={mapDeleteBusy}
            sx={{ bgcolor: '#fff', color: '#222', borderColor: '#ccc', '&:hover': { bgcolor: '#f5f5f5', borderColor: '#999' } }}
            onClick={() => setMapToDelete(null)}>Hủy</Button>
          <Button variant="contained" color="error" disabled={mapDeleteBusy || mappingActive || Boolean(activeMissionId)}
            onClick={() => void deleteRobotMap()}>{mapDeleteBusy ? 'Đang xóa…' : 'Đồng ý'}</Button>
        </DialogActions>
      </Dialog>
    </PageFrame>
  );
}
