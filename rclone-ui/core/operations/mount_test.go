package operations

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/rclone/rclone-ui/core/catalog"
)

func TestMountSharedCache(t *testing.T) {
	env := MountEnv{
		OS: "windows", Exe: "rclone.exe", CacheRoot: `C:\Cache`, Config: `C:\rclone.conf`,
		Cache: MountCache{Dir: `F:\Shares\Cache`, Mode: "full", MaxSize: "50G", MaxAge: "24h"},
	}

	m, err := MountCommand(MountArgs{Source: "gdrive:", Destination: "Z:"}, env)
	if err != nil {
		t.Fatalf("MountCommand: %v", err)
	}
	if want := filepath.Clean(`F:\Shares\Cache`); m.CacheDir != want {
		t.Errorf("CacheDir = %q, want %q", m.CacheDir, want)
	}
	for _, flag := range []string{"--vfs-cache-mode=full", "--vfs-cache-max-size=50G", "--vfs-cache-max-age=24h"} {
		if !slices.Contains(m.Flags, flag) {
			t.Errorf("Flags %v do not have %q", m.Flags, flag)
		}
	}

	// A mount's own cache folder and VFS options win over the shared ones.
	m, err = MountCommand(MountArgs{
		Source: "gdrive:", Destination: "Z:",
		Options: Groups{
			CacheDir: `D:\Mine`,
			VFS: catalog.Group{
				"vfs_cache_mode":     json.RawMessage(`"writes"`),
				"vfs_cache_max_size": json.RawMessage(`"10G"`),
			},
		},
	}, env)
	if err != nil {
		t.Fatalf("MountCommand(own cache): %v", err)
	}
	if want := filepath.Clean(`D:\Mine`); m.CacheDir != want {
		t.Errorf("CacheDir = %q, want %q", m.CacheDir, want)
	}
	if !slices.Contains(m.Flags, "--vfs-cache-mode=writes") || !slices.Contains(m.Flags, "--vfs-cache-max-size=10G") {
		t.Errorf("Flags %v do not use the mount's own values", m.Flags)
	}
	if slices.Contains(m.Flags, "--vfs-cache-mode=full") {
		t.Errorf("Flags %v kept the shared cache mode", m.Flags)
	}
	if !slices.Contains(m.Flags, "--vfs-cache-max-age=24h") {
		t.Errorf("Flags %v do not keep the shared max age", m.Flags)
	}
}

func TestMountWithoutSharedCache(t *testing.T) {
	env := MountEnv{OS: "windows", Exe: "rclone.exe", CacheRoot: `C:\Cache`, Config: `C:\rclone.conf`}

	m, err := MountCommand(MountArgs{Source: "gdrive:", Destination: "Z:"}, env)
	if err != nil {
		t.Fatalf("MountCommand: %v", err)
	}
	if !strings.HasPrefix(m.CacheDir, filepath.Join(env.CacheRoot, "vfs")+string(filepath.Separator)) {
		t.Errorf("CacheDir = %q, want a folder under %q", m.CacheDir, filepath.Join(env.CacheRoot, "vfs"))
	}
	for _, flag := range m.Flags {
		if strings.HasPrefix(flag, "--vfs-cache-max-") {
			t.Errorf("Flags %v have %q without a shared cache", m.Flags, flag)
		}
	}
	if !slices.Contains(m.Flags, "--vfs-cache-mode=writes") {
		t.Errorf("Flags %v do not use the app's default cache mode", m.Flags)
	}
}
