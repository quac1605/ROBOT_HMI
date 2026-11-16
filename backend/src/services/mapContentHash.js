import { createHash } from 'node:crypto';

// Keep this byte format in sync with occupancy_map_worker.py. A map revision
// includes map_load_time; this identity only includes what the YAML/PGM can
// determine before the robot publishes its OccupancyGrid.
const PREFIX = Buffer.from('robot-hmi/occupancy/v1\0', 'ascii');

export function hashOccupancyContent(raw, { frameId, width, height, resolution,
    origin: { x, y, yaw } }) {
    const frame = Buffer.from(frameId, 'utf8');
    if (frame.length > 65535) throw new Error('MAP_FRAME_ID_TOO_LONG');
    const geometry = Buffer.allocUnsafe(2 + frame.length + 4 + 4 + 4 + 8 + 8 + 8);
    let offset = 0;
    geometry.writeUInt16BE(frame.length, offset); offset += 2;
    frame.copy(geometry, offset); offset += frame.length;
    geometry.writeUInt32BE(width, offset); offset += 4;
    geometry.writeUInt32BE(height, offset); offset += 4;
    geometry.writeFloatBE(resolution, offset); offset += 4;
    geometry.writeDoubleBE(x, offset); offset += 8;
    geometry.writeDoubleBE(y, offset); offset += 8;
    geometry.writeDoubleBE(yaw, offset);
    return createHash('sha256').update(raw).update(PREFIX).update(geometry).digest('hex');
}
