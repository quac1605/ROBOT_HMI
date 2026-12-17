import { useLayoutEffect, useRef, useState } from 'react';
import { isInsideMap } from '../utils/mapCoordinates.js';
import { resolveRosMapPose } from '../utils/rosMapPose.js';
import { useMappingWorkflowStore } from '../state/mappingWorkflowStore.js';
import { useMissionStore } from '../state/missionStore.js';
import { useControlStore } from '../state/controlStore.js';
import { useRobotStore } from '../stores/robotStore.js';

const MAP_CHANGED = 'Bản đồ hoặc phiên chọn đã thay đổi. Hãy xác nhận lại bản đồ.';
const BLOCKED = 'Hãy tắt manual, chờ xác nhận dừng và kiểm tra trạng thái robot.';
const ROS = 'Kiểm tra rosbridge và chờ /odom mới. Nếu vừa kết nối lại, hãy chọn lại bản đồ.';
const LOCALIZATION = 'Chờ vị trí robot hợp lệ trên bản đồ. Kiểm tra /odom và TF sang hệ map.';
const INITIAL = 'Hãy chọn điểm hiện tại và hướng robot trước khi gửi đích.';
const messages = {
  MAP_SELECTION_NOT_FOUND: MAP_CHANGED, MAP_CONTEXT_MISMATCH: MAP_CHANGED,
  MAP_NOT_FOUND: MAP_CHANGED, MAP_INVALID: MAP_CHANGED,
  CONTROL_BUSY: BLOCKED, MODE_NOT_ALLOWED: BLOCKED, MOTION_ADMISSION_BLOCKED: BLOCKED,
  POSE_OUTSIDE_MAP: 'Tâm vị trí nằm ngoài bản đồ. Hãy kiểm tra X và Y.',
  ROS_UNAVAILABLE: ROS, LOCALIZATION_UNAVAILABLE: LOCALIZATION, ORIGINAL_POSITION_REQUIRED: INITIAL,
  PICKUP_NOT_FOUND: 'Vị trí đã bị xóa. Hãy tải lại danh sách.',
  PICKUP_CHANGED: 'Tọa độ đã thay đổi. Hãy tải lại danh sách và chọn lại điểm.',
  PICKUP_ALREADY_SENT: 'Yêu cầu đã được xử lý. Hãy kiểm tra robot trước khi chọn lại.',
  MAPPING_ACTIVE_OR_UNKNOWN: 'Hãy dừng phiên SLAM trước khi gửi đích.',
  MISSION_ACTIVE_OR_UNKNOWN: 'Hãy chờ nhiệm vụ đang chạy kết thúc hoặc dừng nhiệm vụ.',
  VALIDATION_ERROR: 'Dữ liệu không hợp lệ. Kiểm tra tọa độ và phiên bản ứng dụng.',
};

function parsePose(values, geometry) {
  const numbers = values.map(value => {
    const raw = value.trim().replace(',', '.');
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) ? Number(raw) : NaN;
  });
  if (!numbers.every(Number.isFinite)) throw new Error('Nhập đủ ba số hữu hạn cho X, Y và góc quay.');
  const [x, y, degrees] = numbers;
  const pose = { x, y, theta: degrees * (Math.PI / 180) };
  if (!isInsideMap(pose, geometry)) throw new Error(messages.POSE_OUTSIDE_MAP);
  return pose;
}

function dispatchBlocker({ originalPosition, poseBusy, selectionMode, poseReady, geometry }) {
  if (!originalPosition || poseBusy || selectionMode) return INITIAL;
  const { snapshot, lastReceivedAt, error } = useRobotStore.getState();
  if (useMappingWorkflowStore.getState().session || snapshot?.activeMappingSessionId ||
      snapshot?.mode === 'mapping') return messages.MAPPING_ACTIVE_OR_UNKNOWN;
  if (useMissionStore.getState().activeMissionId || snapshot?.activeMissionId ||
      snapshot?.mode === 'navigating') return messages.MISSION_ACTIVE_OR_UNKNOWN;
  if (!poseReady || error || !Number.isFinite(lastReceivedAt) ||
      performance.now() - lastReceivedAt > 2000 || !snapshot?.rosConnected) return ROS;
  const control = useControlStore.getState();
  if (!control.ready || control.lease || control.stopUnconfirmed || control.phase === 'acquiring' ||
      snapshot.mode !== 'idle' || snapshot.motionInhibited || snapshot.physicalEstopActive) return BLOCKED;
  if (snapshot.localization.status === 'lost' || !resolveRosMapPose(snapshot, geometry).pose) return LOCALIZATION;
  return null;
}

export function usePickupPositions({ client, scope, geometry, ...navigation }) {
  const [positions, setPositions] = useState([]);
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [loadedScope, setLoadedScope] = useState(null);
  const current = useRef(null);

  // Key requests by the live selection, even when A → B → A has the same mapId.
  useLayoutEffect(() => {
    if (!scope) return;
    const session = { busy: true };
    current.current = session;
    setDialog(null);
    setBusy('load');
    setFeedback(null);
    client.listPickupPositions(scope).then(result => {
      if (current.current !== session) return;
      setPositions(result.positions);
      setLoadedScope(scope);
    }).catch(error => {
      if (current.current === session) setFeedback({ severity: 'error', message:
        messages[error.code] || 'Không tải được vị trí. Kiểm tra kết nối và migration 004 rồi tải lại.' });
    }).finally(() => {
      if (current.current !== session) return;
      session.busy = false;
      setBusy('');
    });
    return () => { current.current = null; };
  }, [client, scope, refresh]);

  async function run(action, work) {
    const session = current.current;
    if (!session || session.busy) return;
    session.busy = true;
    setBusy(action);
    setFeedback(null);
    try {
      const result = await work();
      if (current.current !== session) return;
      if (action === 'save') setPositions(old => [...old, result]);
      if (action === 'delete') setPositions(old => old.filter(p => p.id !== result.id));
      if (action === 'send') setFeedback({ dispatch: true, severity: 'success', message:
        'Đã gửi lệnh đến P' + dialog.point.id + '. Chưa có xác nhận robot đã đến đích.' });
    } catch (error) {
      if (current.current !== session) return;
      const fallback = action === 'send'
        ? 'Chưa rõ lệnh đã được gửi hay chưa. Kiểm tra robot trước khi chọn lại.'
        : 'Không xác nhận được thay đổi. Kiểm tra kết nối rồi tải lại danh sách.';
      setFeedback({ dispatch: action === 'send', severity: 'error', message: messages[error.code] || fallback });
    } finally {
      if (current.current === session) {
        session.busy = false;
        setBusy('');
        setDialog(null);
      }
    }
  }

  function save(values) {
    let pose;
    try { pose = parsePose(values, geometry); }
    catch (error) { setFeedback({ severity: 'error', message: error.message }); return; }
    return run('save', () => client.createPickupPosition({ ...scope, pose }));
  }

  function select(hits) {
    if (!scope || loadedScope !== scope || busy || dialog || navigation.selectionMode) return;
    setDialog(hits.length === 1 ? { action: 'send', point: hits[0] } : { action: 'choose', hits });
  }

  function confirm() {
    if (!dialog || !scope || busy) return;
    const { point, action } = dialog;
    if (action === 'delete') {
      return run(action, () => client.deletePickupPosition({ ...scope, id: point.id }));
    }
    if (action !== 'send') return;
    const reason = dispatchBlocker({ ...navigation, geometry });
    if (reason) {
      setDialog(null);
      setFeedback({ dispatch: true, severity: 'warning', message: reason });
      return;
    }
    const { id, x, y, theta } = point;
    return run(action, () => client.setTarget({
      target: [{ x, y, theta }],
      pickup: { ...scope, id, confirmationId: crypto.randomUUID() },
    }));
  }

  return {
    ready: Boolean(scope), loaded: Boolean(scope && loadedScope === scope),
    positions: scope && loadedScope === scope ? positions : [], busy: scope ? busy : '',
    feedback: scope ? feedback : null, dialog: scope ? dialog : null, save, select, confirm,
    reload: () => setRefresh(n => n + 1),
    remove: point => setDialog({ action: 'delete', point }),
    choose: point => setDialog({ action: 'send', point }),
    cancel: () => { if (!busy) setDialog(null); },
  };
}
