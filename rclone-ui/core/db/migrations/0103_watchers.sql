CREATE TABLE watchers (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL COLLATE NOCASE UNIQUE,
  path_a           TEXT NOT NULL,
  path_b           TEXT NOT NULL,
  paused           INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  baselined        INTEGER NOT NULL DEFAULT 0,
  last_run_at      INTEGER,
  last_result      TEXT NOT NULL DEFAULT '',
  last_error       TEXT NOT NULL DEFAULT '',
  last_change_at   INTEGER,
  last_change_id   TEXT NOT NULL DEFAULT '',
  last_transfer_id TEXT NOT NULL DEFAULT '',
  attention        TEXT NOT NULL DEFAULT '',
  deleted_side     TEXT NOT NULL DEFAULT '',
  deferred         TEXT NOT NULL DEFAULT ''
);

CREATE TABLE watcher_entries (
  watcher_id TEXT NOT NULL REFERENCES watchers(id) ON DELETE CASCADE,
  path       TEXT NOT NULL,
  size_a     INTEGER NOT NULL,
  mtime_a    INTEGER NOT NULL,
  hash_a     TEXT NOT NULL DEFAULT '',
  size_b     INTEGER NOT NULL,
  mtime_b    INTEGER NOT NULL,
  hash_b     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (watcher_id, path)
);
