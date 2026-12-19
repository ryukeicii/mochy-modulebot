-- key-value entries (index, chart, collections, commands_hash, listings, zip picks and sign-in sessions)
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_kv_expires ON kv(expires_at) WHERE expires_at IS NOT NULL;

-- per-post download totals, flushed in coalesced batches so bursts never flood d1
CREATE TABLE IF NOT EXISTS module_downloads (
  post_id TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);

-- the same downloads by day (days since 1970), two weeks and a day kept, for this week against last week in trending
CREATE TABLE IF NOT EXISTS module_downloads_daily (
  post_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, day)
);

-- who saved which module with the heart in the store, for their favourites and the most favourited chart
CREATE TABLE IF NOT EXISTS favourites (
  user_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);
CREATE INDEX IF NOT EXISTS idx_favourites_post ON favourites(post_id);

-- binary assets (module icons and store pictures), chunked so pictures up to 8 MB stay under d1's 2 MB row limit
CREATE TABLE IF NOT EXISTS blobs (
  key TEXT PRIMARY KEY,
  content_type TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blob_chunks (
  key TEXT NOT NULL,
  idx INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (key, idx)
);
