//go:build !windows

package operations

// IsFileLocked reports whether another program keeps name open in a way that blocks replacing it.
func IsFileLocked(name string) bool { return isFileLocked(name) }

func isFileLocked(string) bool { return false }
