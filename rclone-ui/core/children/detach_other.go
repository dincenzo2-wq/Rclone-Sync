//go:build !windows

package children

func detachedMountExe(_, exe string) string { return exe }
