package operations

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestMountCommandCloudFiles(t *testing.T) {
	env := MountEnv{OS: "windows", Exe: "rclone.exe", CacheRoot: `C:\Cache`, Config: `C:\rclone.conf`}

	for _, bad := range []string{"*", "F:", `F:\`} {
		_, err := MountCommand(MountArgs{
			Source:      "gdrive:",
			Destination: bad,
			Options:     Groups{CloudFiles: true},
		}, env)
		if err == nil {
			t.Errorf("MountCommand(CloudFiles, dest=%q) succeeded, expected refusal", bad)
		}
	}

	m, err := MountCommand(MountArgs{
		Source:      "gdrive:Video",
		Destination: `F:\CloudDrive`,
		Options:     Groups{CloudFiles: true},
	}, env)
	if err != nil {
		t.Fatalf("MountCommand(CloudFiles) error: %v", err)
	}
	if !m.CloudFiles {
		t.Fatal("expected CloudFiles = true")
	}
	if m.MountPoint != filepath.FromSlash("F:/CloudDrive") {
		t.Errorf("MountPoint = %q, want %q", m.MountPoint, filepath.FromSlash("F:/CloudDrive"))
	}
	if !strings.Contains(m.CacheDir, "cloudfiles") {
		t.Errorf("CacheDir = %q, expected cloudfiles folder", m.CacheDir)
	}
}
