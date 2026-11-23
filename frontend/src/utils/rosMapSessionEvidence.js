export function rosMapMatchesSession(startEvidence, gridRevision) {
  if (!startEvidence || !gridRevision) return false;
  if (startEvidence.status === 'unknown') return true;
  if (startEvidence.status === 'interrupted') return false;
  if (startEvidence.mapRevision) {
    return startEvidence.mapRevision === gridRevision;
  }
  // Older backend responses did not include mapRevision. Keep their live-map
  // behavior once a post-Start /map observation has been seen.
  return startEvidence.mapRevision === undefined && startEvidence.mapSeen === true;
}
