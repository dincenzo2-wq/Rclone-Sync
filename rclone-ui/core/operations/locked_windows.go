//go:build windows

package operations

import (
	"errors"

	"golang.org/x/sys/windows"
)

// IsFileLocked reports whether another program keeps name open in a way that blocks replacing it.
func IsFileLocked(name string) bool { return isFileLocked(name) }

// isFileLocked reports whether the file can't be opened for deletion, which is what a rename
// over it needs. A program such as DaVinci Resolve keeps its database open without sharing
// delete, so the rename fails with Access is denied even though the file can still be read.
func isFileLocked(name string) bool {
	p, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return false
	}
	h, err := windows.CreateFile(p, windows.DELETE,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		switch {
		case errors.Is(err, windows.ERROR_FILE_NOT_FOUND), errors.Is(err, windows.ERROR_PATH_NOT_FOUND):
			return false
		case errors.Is(err, windows.ERROR_SHARING_VIOLATION),
			errors.Is(err, windows.ERROR_LOCK_VIOLATION),
			errors.Is(err, windows.ERROR_ACCESS_DENIED):
			return true
		}
		return false
	}
	_ = windows.CloseHandle(h)
	return false
}
