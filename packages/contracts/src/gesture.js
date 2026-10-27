import { z } from 'zod';

// Bảng số hiệu của gesture_node (std_msgs/Int32 trên /gesture), theo INTERFACE.md của team gesture.
// Thứ tự cố định, trùng GESTURE_IDS trong human_detection/gesture/command_filter.py. Thêm cử chỉ thì thêm cuối.
export const GESTURE_NAMES = Object.freeze(['MoveForward', 'Halt', 'MoveInReverse', 'Left', 'Right', 'None']);
export const GESTURE_NONE_CODE = 5;

// detected: mã 0..4; none: mã 5; unknown: mã ngoài bảng; lost: quá timeout hoặc mất rosbridge.
export const GestureStateSchema = z.object({
  status: z.enum(['detected', 'none', 'unknown', 'lost']),
  code: z.number().int().nullable(),
  name: z.enum(GESTURE_NAMES).nullable(),
}).strict();

export const GESTURE_LOST = Object.freeze({ status: 'lost', code: null, name: null });

/** Mã Int32 đã nhận -> GestureState. Mã không phải số nguyên trả về null để caller bỏ qua. */
export function gestureFromCode(code) {
  if (!Number.isInteger(code)) return null;
  if (code === GESTURE_NONE_CODE) return { status: 'none', code, name: GESTURE_NAMES[code] };
  if (code >= 0 && code < GESTURE_NAMES.length) return { status: 'detected', code, name: GESTURE_NAMES[code] };
  return { status: 'unknown', code, name: null };
}
