-- A stop-only mapping session is closed without creating a saved map revision.
ALTER TABLE mapping_sessions DROP CONSTRAINT mapping_sessions_status_check;
ALTER TABLE mapping_sessions ADD CONSTRAINT mapping_sessions_status_check
  CHECK (status IN ('starting', 'mapping', 'finishing', 'save_failed', 'stopped'));
