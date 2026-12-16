package app

import (
	"runtime"
	"testing"

	"github.com/rclone/rclone-ui/core/settings"
)

func TestTrayAppearanceDefaults(t *testing.T) {
	wantDefault := "color"
	if runtime.GOOS == "darwin" {
		wantDefault = "system"
	}
	cases := []struct {
		icon settings.TrayIcon
		want string
	}{
		{settings.TrayIconDefault, wantDefault},
		{settings.TrayIconSystem, "system"},
		{settings.TrayIconColor, "color"},
		{settings.TrayIconDark, "dark"},
		{settings.TrayIconLight, "light"},
	}
	for _, c := range cases {
		if got := trayAppearance(c.icon); got != c.want {
			t.Errorf("trayAppearance(%q) on %s = %q, want %q", c.icon, runtime.GOOS, got, c.want)
		}
	}
}
