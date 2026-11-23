import { useRobotStore } from '../stores/robotStore.js';
import { describeGesture } from '../utils/gestureStatus.js';
import { useRobotFreshness } from './useRobotFreshness.js';

// Trạng thái cử chỉ cho UI: robot.state.gesture kèm kiểm tra robot.state còn tươi.
export function useGestureStatus() {
  const gesture = useRobotStore(state => state.snapshot?.gesture ?? null);
  const { stale } = useRobotFreshness();
  return describeGesture(gesture, { telemetryStale: stale });
}
