import test from 'node:test';
import assert from 'node:assert/strict';
import { gestureFromCode } from '@robot-hmi/contracts/gesture';
import { describeGesture } from '../src/utils/gestureStatus.js';

test('describeGesture: mã 0..4 hiện tên cử chỉ tiếng Việt', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(code => describeGesture(gestureFromCode(code)).label),
    ['Đi tới', 'Dừng', 'Đi lùi', 'Sang trái', 'Sang phải']);
  assert.equal(describeGesture(gestureFromCode(1)).detected, true);
});

test('describeGesture: None, mã lạ, mất tín hiệu', () => {
  assert.deepEqual(describeGesture(gestureFromCode(5)), { label: 'Chưa nhận diện', detected: false });
  assert.deepEqual(describeGesture(gestureFromCode(9)), { label: 'Không xác định', detected: false });
  assert.equal(describeGesture({ status: 'lost', code: null, name: null }).label, 'Mất tín hiệu');
  assert.equal(describeGesture(null).label, 'Mất tín hiệu', 'backend không bật nguồn gesture');
  assert.equal(describeGesture(gestureFromCode(0), { telemetryStale: true }).label, 'Mất tín hiệu',
    'robot.state cũ thì không tin cử chỉ cuối');
});
