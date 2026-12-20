package watchers

import (
	"context"
	"database/sql"
)

// entry is the last-synced state of one relative file path on both sides of a watcher.
// Keeping each side's own size, mtime (ms), and optional hash avoids false changes from
// differing timestamp precision (e.g. NTFS 100 ns vs WinFsp / cloud 1 ms) or clock skew.
type entry struct {
	Path   string
	SizeA  int64
	MtimeA int64
	HashA  string
	SizeB  int64
	MtimeB int64
	HashB  string
}

func (s *Service) loadEntries(ctx context.Context, watcherID string) (map[string]entry, error) {
	out := map[string]entry{}
	err := s.o.DB.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT path, size_a, mtime_a, hash_a, size_b, mtime_b, hash_b
			FROM watcher_entries WHERE watcher_id = ?`, watcherID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var e entry
			if err := rows.Scan(&e.Path, &e.SizeA, &e.MtimeA, &e.HashA, &e.SizeB, &e.MtimeB, &e.HashB); err != nil {
				return err
			}
			out[e.Path] = e
		}
		return rows.Err()
	})
	return out, err
}

func (s *Service) upsertEntry(ctx context.Context, watcherID string, e entry) error {
	return s.o.DB.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO watcher_entries
			(watcher_id, path, size_a, mtime_a, hash_a, size_b, mtime_b, hash_b)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(watcher_id, path) DO UPDATE SET
				size_a = excluded.size_a,
				mtime_a = excluded.mtime_a,
				hash_a = excluded.hash_a,
				size_b = excluded.size_b,
				mtime_b = excluded.mtime_b,
				hash_b = excluded.hash_b`,
			watcherID, e.Path, e.SizeA, e.MtimeA, e.HashA, e.SizeB, e.MtimeB, e.HashB)
		return err
	})
}

func (s *Service) deleteEntry(ctx context.Context, watcherID, rel string) error {
	return s.o.DB.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM watcher_entries WHERE watcher_id = ? AND path = ?`, watcherID, rel)
		return err
	})
}

func (s *Service) countEntries(ctx context.Context, watcherID string) (int, error) {
	var n int
	err := s.o.DB.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM watcher_entries WHERE watcher_id = ?`, watcherID).Scan(&n)
	})
	return n, err
}

func clearEntriesTx(ctx context.Context, tx *sql.Tx, watcherID string) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM watcher_entries WHERE watcher_id = ?`, watcherID)
	return err
}
