package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"strings"
)

// recoverSchema moves a database made with another schema aside as a backup, creates a fresh one
// with this build's schema, and copies every row that fits the new tables. Before the first
// release the schema is edited in place instead of migrated, so a development build can meet a
// file from an older edit; the old file is kept next to it as app.db.bak (or app.db.bak.2, ...).
func recoverSchema(ctx context.Context, path string, o options) (*DB, error) {
	backup := backupPath(path)
	if err := os.Rename(path, backup); err != nil {
		return nil, err
	}
	var moved []string
	for _, suffix := range []string{"-wal", "-shm"} {
		err := os.Rename(path+suffix, backup+suffix)
		if err == nil {
			moved = append(moved, suffix)
		} else if !errors.Is(err, os.ErrNotExist) {
			restoreDatabase(path, backup, moved)
			return nil, err
		}
	}

	fresh, err := open(ctx, path, o)
	if err != nil {
		_ = os.Remove(path)
		for _, suffix := range []string{"-wal", "-shm"} {
			_ = os.Remove(path + suffix)
		}
		restoreDatabase(path, backup, moved)
		return nil, err
	}

	copyLegacyRows(ctx, fresh, backup)
	return fresh, nil
}

func restoreDatabase(path, backup string, suffixes []string) {
	_ = os.Rename(backup, path)
	for _, suffix := range suffixes {
		_ = os.Rename(backup+suffix, path+suffix)
	}
}

func backupPath(path string) string {
	candidate := path + ".bak"
	if _, err := os.Stat(candidate); err != nil {
		return candidate
	}
	for n := 2; ; n++ {
		candidate = fmt.Sprintf("%s.bak.%d", path, n)
		if _, err := os.Stat(candidate); err != nil {
			return candidate
		}
	}
}

// copyLegacyRows copies the rows of the old database that fit the new schema. It is best effort:
// a table that cannot be read or whose rows break a new constraint is skipped, so that a damaged
// old file never keeps the app from starting. The old file stays in place as the backup.
func copyLegacyRows(ctx context.Context, d *DB, backup string) {
	if _, err := d.W.ExecContext(ctx, "ATTACH DATABASE "+sqlString(backup)+" AS legacy"); err != nil {
		return
	}
	defer func() {
		_, _ = d.W.ExecContext(context.Background(), "DETACH DATABASE legacy")
	}()
	_ = d.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT name FROM main.sqlite_master
			WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid`)
		if err != nil {
			return err
		}
		var tables []string
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				_ = rows.Close()
				return err
			}
			tables = append(tables, name)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		for _, table := range tables {
			if table == "meta" {
				continue
			}
			copyLegacyTable(ctx, tx, table)
		}
		return nil
	})
}

func copyLegacyTable(ctx context.Context, tx *sql.Tx, table string) {
	var found int
	if err := tx.QueryRowContext(ctx,
		`SELECT count(*) FROM legacy.sqlite_master WHERE type = 'table' AND name = ?`, table,
	).Scan(&found); err != nil || found == 0 {
		return
	}
	legacyCols, err := tableColumns(ctx, tx, "legacy", table)
	if err != nil {
		return
	}
	currentCols, err := tableColumns(ctx, tx, "main", table)
	if err != nil {
		return
	}
	inLegacy := make(map[string]bool, len(legacyCols))
	for _, c := range legacyCols {
		inLegacy[c] = true
	}
	var shared []string
	for _, c := range currentCols {
		if inLegacy[c] {
			shared = append(shared, quoteIdent(c))
		}
	}
	if len(shared) == 0 {
		return
	}
	cols := strings.Join(shared, ", ")
	quotedTable := quoteIdent(table)
	if _, err := tx.ExecContext(ctx, "SAVEPOINT legacy_copy"); err != nil {
		return
	}
	_, err = tx.ExecContext(ctx, fmt.Sprintf(
		`INSERT OR IGNORE INTO main.%s (%s) SELECT %s FROM legacy.%s`,
		quotedTable, cols, cols, quotedTable,
	))
	if err != nil {
		_, _ = tx.ExecContext(ctx, "ROLLBACK TO legacy_copy")
		_, _ = tx.ExecContext(ctx, "RELEASE legacy_copy")
		return
	}
	_, _ = tx.ExecContext(ctx, "RELEASE legacy_copy")
}

func tableColumns(ctx context.Context, tx *sql.Tx, schemaName, table string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, fmt.Sprintf(
		`SELECT * FROM %s.%s LIMIT 0`, schemaName, quoteIdent(table),
	))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	return rows.Columns()
}

func quoteIdent(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func sqlString(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "''") + "'"
}
