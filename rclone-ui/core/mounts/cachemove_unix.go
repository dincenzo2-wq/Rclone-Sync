//go:build !windows

package mounts

import (
	"os"
	"syscall"
)

func sameFilesystem(a, b string) bool {
	ai, err := os.Stat(a)
	if err != nil {
		return true
	}
	bi, err := os.Stat(b)
	if err != nil {
		return true
	}
	as, ok1 := ai.Sys().(*syscall.Stat_t)
	bs, ok2 := bi.Sys().(*syscall.Stat_t)
	if !ok1 || !ok2 {
		return true
	}
	return as.Dev == bs.Dev
}

func diskFree(path string) (int64, bool, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, false, err
	}
	return int64(uint64(st.Bavail) * uint64(st.Bsize)), true, nil
}
