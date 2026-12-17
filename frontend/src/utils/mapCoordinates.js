export * from '@robot-hmi/contracts/mapCoordinates';

export function resolveVisiblePose(snapshot, mapContext) {
  if (!snapshot?.pose || !mapContext) return null;
  if (snapshot.pose.frameId !== mapContext.frameId) return null;

  // Trường hợp 1: Ngữ cảnh bản đồ đã lưu (Saved map context)
  const mapId = mapContext.mapId || mapContext.id;
  const mapRevision = mapContext.mapRevision || mapContext.revision;

  if (mapId) {
    if (snapshot.activeMappingSessionId) return null;
    if (snapshot.activeMap?.id !== mapId || snapshot.activeMap?.revision !== mapRevision) {
      return null;
    }
    return snapshot.pose;
  }

  // Trường hợp 2: Ngữ cảnh bản đồ đang tạo live (Live mapping context)
  const sessionId = mapContext.mappingSessionId;
  if (sessionId) {
    if (snapshot.activeMap) return null;
    if (snapshot.activeMappingSessionId !== sessionId) return null;
    return snapshot.pose;
  }

  return null;
}