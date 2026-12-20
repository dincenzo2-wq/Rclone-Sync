//go:build !windows

package operations

func isFileLocked(string) bool { return false }
