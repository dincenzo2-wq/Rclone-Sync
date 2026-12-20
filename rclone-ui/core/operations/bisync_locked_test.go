package operations

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/rclone/rclone/fs"
)

func TestLockedTargets(t *testing.T) {
	text := `bisync aborted: rename \\?\C:\Users\PC\AppData\Roaming\Blackmagic Design\DaVinci Resolve\Support\Resolve Project Library\Resolve Projects\Users\Lotus Wedding House\User.db.2047c319.partial \\?\C:\Users\PC\AppData\Roaming\Blackmagic Design\DaVinci Resolve\Support\Resolve Project Library\Resolve Projects\Users\Lotus Wedding House\User.db: Access is denied.`
	want := "\\\\?\\C:\\Users\\PC\\AppData\\Roaming\\Blackmagic Design\\DaVinci Resolve\\Support\\Resolve Project Library\\Resolve Projects\\Users\\Lotus Wedding House\\User.db"
	got := lockedTargets(text)
	if len(got) != 1 || got[0] != want {
		t.Fatalf("lockedTargets = %q, want %q", got, want)
	}
	if !isLockedError(text) {
		t.Fatal("not seen as a locked-file error")
	}
	if isLockedError("bisync aborted: path1 and path2 are out of sync") {
		t.Fatal("an out-of-sync abort was seen as a locked file")
	}
}

func TestRepairMismatchedModtimes(t *testing.T) {
	a, b := t.TempDir(), t.TempDir()
	old := time.Unix(1000, 0)
	recent := time.Unix(2000, 0)
	testutil := func(dir string, at time.Time) {
		t.Helper()
		p := filepath.Join(dir, "User.db")
		if err := os.WriteFile(p, []byte("same"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, at, at); err != nil {
			t.Fatal(err)
		}
	}
	testutil(a, old)
	testutil(b, recent)
	f1, err := fs.NewFs(t.Context(), a)
	if err != nil {
		t.Fatal(err)
	}
	f2, err := fs.NewFs(t.Context(), b)
	if err != nil {
		t.Fatal(err)
	}
	if !repairMismatchedModtimes(t.Context(), f1, f2, []string{"User.db"}) {
		t.Fatal("mismatch was not repaired")
	}
	if o, err := f1.NewObject(t.Context(), "User.db"); err != nil || !o.ModTime(t.Context()).Equal(recent) {
		t.Fatalf("time after repair: %v %v", o, err)
	}
}

func TestLockedRelatives(t *testing.T) {
	a, b := t.TempDir(), t.TempDir()
	f1, err := fs.NewFs(t.Context(), a)
	if err != nil {
		t.Fatal(err)
	}
	f2, err := fs.NewFs(t.Context(), b)
	if err != nil {
		t.Fatal(err)
	}
	partial := filepath.Join(b, "sub", "User.db.2047.partial")
	target := filepath.Join(b, "sub", "User.db")
	text := fmt.Sprintf("rename %s %s: Access is denied.", partial, target)
	if got := lockedRelatives(text, text, f1, f2); !reflect.DeepEqual(got, []string{"sub/User.db"}) {
		t.Fatalf("lockedRelatives = %v, want sub/User.db", got)
	}
	// The real Windows error has the long-path prefix and spaces in its folders.
	partial = filepath.Join(b, "Resolve Projects", "User.db.123.partial")
	target = filepath.Join(b, "Resolve Projects", "User.db")
	text = fmt.Sprintf(`rename \\?\%s \\?\%s: Access is denied.`, partial, target)
	if got := lockedRelatives(text, text, f1, f2); !reflect.DeepEqual(got, []string{"Resolve Projects/User.db"}) {
		t.Fatalf("long path: %v", got)
	}
}
