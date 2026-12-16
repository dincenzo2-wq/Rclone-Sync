package mounts

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/rclone/rclone-ui/core/catalog"
	"github.com/rclone/rclone-ui/core/operations"
)

func TestParseVFSCacheMaxSize(t *testing.T) {
	mk := func(val string) operations.MountArgs {
		return operations.MountArgs{
			Options: operations.Groups{
				VFS: catalog.Group{"vfs_cache_max_size": json.RawMessage(val)},
			},
		}
	}
	const gi = int64(1024 * 1024 * 1024)
	if got := parseVFSCacheMaxSize(mk(`"50G"`)); got != 50*gi {
		t.Fatalf("50G = %d, want %d", got, 50*gi)
	}
	if got := parseVFSCacheMaxSize(mk(`"off"`)); got != 0 {
		t.Fatalf("off = %d, want 0", got)
	}
	if got := parseVFSCacheMaxSize(operations.MountArgs{}); got != 0 {
		t.Fatalf("empty = %d, want 0", got)
	}
}

func TestAdjustMountForOfflinePinsSharedCache(t *testing.T) {
	const gi = int64(1024 * 1024 * 1024)
	s := New(Options{CacheRoot: t.TempDir()})
	s.offline.add(OfflinePin{
		Path:       `H:\Fly Cam`,
		MountPoint: `H:`,
		Source:     "dincenzo2:",
		RelPath:    "Fly Cam",
		Bytes:      60 * gi,
	})
	env := operations.MountEnv{
		OS: "windows", Exe: "rclone.exe", CacheRoot: t.TempDir(), Config: `C:\rclone.conf`,
		Cache: operations.MountCache{Dir: t.TempDir(), Mode: "full", MaxSize: "50G", MaxAge: "24h"},
	}
	args := operations.MountArgs{Source: "dincenzo2:", Destination: "H:"}
	m, err := operations.MountCommand(args, env)
	if err != nil {
		t.Fatalf("MountCommand: %v", err)
	}
	if got := parseVFSCacheMaxSizeFlags(m.Args); got != 50*gi {
		t.Fatalf("resolved cache max size = %d, want %d", got, 50*gi)
	}

	got := s.adjustMountForOfflinePins(m, args, "H:")
	want := 50*gi + offlineHeadroom(60*gi)
	if got := parseVFSCacheMaxSizeFlags(got.Args); got != want {
		t.Fatalf("adjusted cache max size = %d, want %d", got, want)
	}
}

func TestAdjustMountForOfflinePins(t *testing.T) {
	const gi = int64(1024 * 1024 * 1024)
	s := New(Options{CacheRoot: t.TempDir()})
	s.offline.add(OfflinePin{
		Path:       `H:\Fly Cam`,
		MountPoint: `H:`,
		Source:     "dincenzo2:",
		RelPath:    "Fly Cam",
		Bytes:      60 * gi,
	})
	args := operations.MountArgs{
		Source:      "dincenzo2:",
		Destination: "H:",
		Options: operations.Groups{
			VFS: catalog.Group{"vfs_cache_max_size": json.RawMessage(`"50G"`)},
		},
	}
	m := operations.Mount{
		Source:     "dincenzo2:",
		MountPoint: "H:",
		CacheDir:   t.TempDir(),
		Args:       []string{"cmount", "dincenzo2:", "H:", "--vfs-cache-max-size=50G"},
	}

	got := s.adjustMountForOfflinePins(m, args, "H:")
	want := 50*gi + offlineHeadroom(60*gi)
	wantFlag := "--vfs-cache-max-size=" + json.Number(string(mustJSON(want))).String() + "b"
	if !slices.Contains(got.Args, wantFlag) {
		t.Fatalf("adjusted args = %v, want %s", got.Args, wantFlag)
	}
	if parsed := parseVFSCacheMaxSizeFlags(got.Args); parsed != want {
		t.Fatalf("adjusted cache max size = %d, want %d", parsed, want)
	}
}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}
