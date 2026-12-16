//go:build windows

package mounts

import (
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func sameFilesystem(a, b string) bool {
	va, vb := filepath.VolumeName(a), filepath.VolumeName(b)
	if va == "" || vb == "" {
		return true
	}
	return strings.EqualFold(va, vb)
}

func diskFree(path string) (int64, bool, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, false, err
	}
	var free, total, totalFree uint64
	if err := windows.GetDiskFreeSpaceEx(p, &free, &total, &totalFree); err != nil {
		return 0, false, err
	}
	return int64(free), true, nil
}
