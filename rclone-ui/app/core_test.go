package app

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/rclone/rclone-ui/core/db"
)

func TestSchemaChangeOffersTheDataFolder(t *testing.T) {
	path := filepath.Join(t.TempDir(), "app.db")
	d, err := db.Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.W.Exec(`DELETE FROM meta WHERE key = 'schema'`); err != nil {
		t.Fatal(err)
	}
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}
	d, err = db.Open(context.Background(), path)
	if err != nil {
		t.Fatalf("a changed schema should be rebuilt: %v", err)
	}
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path + ".bak"); err != nil {
		t.Fatalf("the old database was not kept: %v", err)
	}
	if got := failedChoice(fmt.Errorf("database: %w", db.ErrSchemaChanged)); got != showDataFolder {
		t.Fatalf("a changed schema offers %q", got)
	}
	if got := failedChoice(fmt.Errorf("database: %w", db.ErrNotWAL)); got != tryAgain {
		t.Fatalf("another failure offers %q", got)
	}
	if got := failedChoice(errors.New("run directory: denied")); got != tryAgain {
		t.Fatalf("another failure offers %q", got)
	}
}
