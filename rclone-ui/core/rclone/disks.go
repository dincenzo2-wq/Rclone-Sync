package rclone

import (
	"context"
	"fmt"
	"runtime"
)

// The list is only available through rclone's core/disks rc function, because it has no Go API.
func Disks(ctx context.Context) ([]string, error) {
	out, _, err := Call(ctx, "core/disks", nil, CallOpts{})
	if err != nil {
		return nil, err
	}
	disks, ok := out["disks"].([]string)
	if !ok {
		return nil, fmt.Errorf("core/disks: unexpected answer %T", out["disks"])
	}
	return normalizeDisks(disks, runtime.GOOS), nil
}

func normalizeDisks(disks []string, goos string) []string {
	if goos != "windows" {
		return disks
	}
	out := make([]string, len(disks))
	for i, d := range disks {
		if len(d) == 2 && d[1] == ':' && ((d[0] >= 'a' && d[0] <= 'z') || (d[0] >= 'A' && d[0] <= 'Z')) {
			d += `\`
		}
		out[i] = d
	}
	return out
}
