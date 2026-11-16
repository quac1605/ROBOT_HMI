import { z } from 'zod';
import { GestureStateSchema } from './gesture.js';

const finite = z.number().finite();
const PoseSchema = z.object({
  frameId: z.string().trim().min(1).max(128),
  x: finite,
  y: finite,
  yaw: finite,
}).strict();
export const RobotStateSchema = z.object({
  robotId: z.string(),
  mode: z.enum(['idle', 'mapping', 'localizing', 'navigating', 'teleop', 'fault']),
  rosConnected: z.boolean(),
  localization: z.object({
    status: z.enum(['tracking', 'lost', 'unknown']),
    reason: z.string().nullable(),
  }).strict(),
  pose: PoseSchema.nullable(),
  // Pose in the active ROS /map frame after TF. Null until /odom and TF are fresh.
  mapPose: PoseSchema.nullable().default(null),
  poseSourceUpdateAgeMs: finite.nonnegative().nullable(),
  // Increments for each valid /odom message; lets a new map hide older poses.
  poseObservationSequence: z.number().int().nonnegative().default(0),
  velocity: z.object({ linearX: finite, angularZ: finite }).strict().nullable(),
  batteryPercent: finite.min(0).max(100).nullable(),
  physicalEstopActive: z.boolean().nullable(),
  motionInhibited: z.boolean(),
  motionInhibitReason: z.string().nullable(),
  receivedAt: z.string(),
  activeMap: z.object({
    id: z.string().min(1),
    revision: z.string().min(1),
  }).strict().nullable(),
  activeMappingSessionId: z.string().min(1).nullable(),
  activeMissionId: z.string().min(1).max(128).nullable(),
  // Cử chỉ đã lọc từ /gesture (chỉ cam trước). Null khi backend không bật nguồn gesture.
  gesture: GestureStateSchema.nullable().default(null),
}).strict();
