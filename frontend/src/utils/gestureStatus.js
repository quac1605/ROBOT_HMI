// Nhãn tiếng Việt cho cử chỉ từ /gesture (khóa = GESTURE_NAMES trong @robot-hmi/contracts/gesture).
// Đây là cử chỉ đã nhận diện, không phải lệnh robot đang thực hiện.
export const GESTURE_LABELS = Object.freeze({
  MoveForward: 'Đi tới',
  Halt: 'Dừng',
  MoveInReverse: 'Đi lùi',
  Left: 'Sang trái',
  Right: 'Sang phải',
});

/**
 * robot.state.gesture -> { label, detected }.
 * telemetryStale: frontend không nhận robot.state mới, nên gesture cuối cũng không còn tin được.
 */
export function describeGesture(gesture, { telemetryStale = false } = {}) {
  if (telemetryStale || !gesture || gesture.status === 'lost') return { label: 'Mất tín hiệu', detected: false };
  if (gesture.status === 'none') return { label: 'Chưa nhận diện', detected: false };
  if (gesture.status === 'detected' && GESTURE_LABELS[gesture.name]) {
    return { label: GESTURE_LABELS[gesture.name], detected: true };
  }
  return { label: 'Không xác định', detected: false };
}
