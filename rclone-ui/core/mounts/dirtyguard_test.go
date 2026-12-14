package mounts

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestResolveStaleDirtyEntries(t *testing.T) {
	cacheDir := t.TempDir()
	vfsRoot, metaRoot := vfsCacheTargets(cacheDir, "dincenzo2:", "")

	rel := "01_Workspace/Z-Station_Studio/sfx-settings-sync.json"
	dataPath := filepath.Join(vfsRoot, filepath.FromSlash(rel))
	metaPath := filepath.Join(metaRoot, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(dataPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(metaPath), 0o755); err != nil {
		t.Fatal(err)
	}

	// Simulate an old dirty file on Machine B from Dec 12 10:00 UTC.
	if err := os.WriteFile(dataPath, []byte(`{"old":"machine-b"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	metaJSON := `{"ModTime":"2026-12-12T10:00:00Z","ATime":"2026-12-12T10:00:00Z","Size":19,"Dirty":true}`
	if err := os.WriteFile(metaPath, []byte(metaJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	// Simulate a second dirty file that IS newer than cloud (Dec 14 02:00 UTC > cloud Dec 13 01:00 UTC).
	relNew := "01_Workspace/local-newer.txt"
	dataNew := filepath.Join(vfsRoot, filepath.FromSlash(relNew))
	metaNew := filepath.Join(metaRoot, filepath.FromSlash(relNew))
	if err := os.WriteFile(dataNew, []byte("newer-local"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(metaNew, []byte(`{"ModTime":"2026-12-14T02:00:00Z","Size":11,"Dirty":true}`), 0o600); err != nil {
		t.Fatal(err)
	}

	dirty := findDirtyMetaEntries(vfsRoot, metaRoot)
	if len(dirty) != 2 {
		t.Fatalf("expected 2 dirty entries, got %d", len(dirty))
	}

	now := time.Date(2026, 12, 14, 3, 30, 0, 0, time.UTC)
	resolved := resolveStaleDirtyEntries(cacheDir, dirty, func(r string) (time.Time, bool) {
		switch r {
		case rel:
			// Machine A uploaded a newer version last night (Dec 13 22:00 UTC).
			return time.Date(2026, 12, 13, 22, 0, 0, 0, time.UTC), true
		case relNew:
			// Cloud is older than local dirty file.
			return time.Date(2026, 12, 13, 1, 0, 0, 0, time.UTC), true
		default:
			return time.Time{}, false
		}
	}, now)

	if len(resolved) != 1 || resolved[0].entry.relPath != rel {
		t.Fatalf("expected only stale file resolved, got %+v", resolved)
	}
	if _, err := os.Stat(metaPath); !os.IsNotExist(err) {
		t.Fatalf("expected stale meta file removed, err=%v", err)
	}
	if _, err := os.Stat(dataPath); !os.IsNotExist(err) {
		t.Fatalf("expected stale data file removed, err=%v", err)
	}
	if resolved[0].backupPath == "" {
		t.Fatal("expected backup path to be created")
	}
	backupData, err := os.ReadFile(resolved[0].backupPath)
	if err != nil || string(backupData) != `{"old":"machine-b"}` {
		t.Fatalf("unexpected backup data: %q (%v)", string(backupData), err)
	}

	// The newer local dirty file must remain untouched so rclone uploads it.
	if _, err := os.Stat(metaNew); err != nil {
		t.Fatalf("expected newer dirty meta preserved, err=%v", err)
	}
	if _, err := os.Stat(dataNew); err != nil {
		t.Fatalf("expected newer dirty data preserved, err=%v", err)
	}
}
