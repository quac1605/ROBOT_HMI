-- Catalog maps are filesystem assets, independent of the legacy SQL maps table.
CREATE TABLE pickup_positions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  map_id text NOT NULL CHECK (length(map_id) BETWEEN 1 AND 1024),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  x double precision NOT NULL CHECK (abs(x) < 'Infinity'::float8),
  y double precision NOT NULL CHECK (abs(y) < 'Infinity'::float8),
  theta double precision NOT NULL CHECK (abs(theta) < 'Infinity'::float8),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX pickup_positions_by_map ON pickup_positions (map_id, content_hash, id);
