-- Studio documents: one row per document, the same collection/doc shape the claude.ai artifact database used.
-- version: the writer's batch version (or the tap time for the creator's writes); a write with a lower version never lands.
-- seq: a global change counter, so the app pulls only what changed since its last look. Deleted documents stay as
-- tombstones (deleted = 1) so the app learns about deletes too.
CREATE TABLE docs (
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  body TEXT,
  version INTEGER NOT NULL,
  writer TEXT NOT NULL,
  seq INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (collection, id)
);
CREATE INDEX docs_seq ON docs (seq);

-- One row per machine writer (the Mac's sync, the ideas run, cloud routines). Freshness reads last_seen against
-- max_silence_s; last_version refuses an older batch arriving after a newer one.
CREATE TABLE writers (
  writer TEXT NOT NULL PRIMARY KEY,
  last_version INTEGER NOT NULL,
  last_seen TEXT NOT NULL,
  max_silence_s INTEGER NOT NULL,
  last_batch TEXT
);

-- Append-only decision log entries from sessions (#48), stored once by id.
CREATE TABLE decision_log (
  id TEXT NOT NULL PRIMARY KEY,
  writer TEXT NOT NULL,
  at TEXT NOT NULL,
  body TEXT NOT NULL,
  received_at TEXT NOT NULL
);
