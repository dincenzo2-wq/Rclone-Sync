//go:build windows

package watchers

import (
	"testing"

	"golang.org/x/sys/windows"
)

// lockFile opens path the way a program such as DaVinci Resolve keeps its database open:
// it allows reading and writing, but not deleting or renaming over the file.
func lockFile(t *testing.T, path string) func() {
	t.Helper()
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		t.Fatal(err)
	}
	h, err := windows.CreateFile(p, windows.GENERIC_READ|windows.GENERIC_WRITE,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING,
		windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatalf("locking %s: %v", path, err)
	}
	return func() {
		if err := windows.CloseHandle(h); err != nil {
			t.Fatalf("unlocking %s: %v", path, err)
		}
	}
}
