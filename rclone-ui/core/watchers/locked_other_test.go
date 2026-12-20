//go:build !windows

package watchers

import "testing"

func lockFile(t *testing.T, _ string) func() {
	t.Helper()
	t.Skip("locking a file is only tested on Windows")
	return func() {}
}
