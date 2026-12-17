package app

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"
)

func (u *ui) trayOpen(_ context.Context) {
	if err := u.windows.Open("/studio"); err != nil {
		u.log.Error("could not open the studio window", "error", err)
	}
}

func shortcutLabel(shortcut, goos string) string {
	keys := strings.Split(shortcut, "+")
	for i, k := range keys {
		switch strings.ToLower(k) {
		case "cmdorctrl", "commandorcontrol":
			keys[i] = "Control"
			if goos == "darwin" {
				keys[i] = "Command"
			}
		case "cmd", "command", "super", "meta":
			keys[i] = "Command"
		case "ctrl", "control":
			keys[i] = "Control"
		case "alt", "option":
			keys[i] = "Alt"
			if goos == "darwin" {
				keys[i] = "Option"
			}
		}
	}
	return strings.Join(keys, " + ")
}

func (u *ui) acknowledgements(ctx context.Context) ([]string, bool) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	values, err := u.apis.Prefs.Get(ctx, []string{"acknowledgements"})
	if err != nil {
		u.log.Warn("could not read the acknowledgements", "error", err)
		return nil, false
	}
	var list []string
	if raw := values["acknowledgements"]; raw != "" {
		_ = json.Unmarshal([]byte(raw), &list)
	}
	return list, true
}

func (u *ui) acknowledged(ctx context.Context, key string) bool {
	list, ok := u.acknowledgements(ctx)
	return !ok || slices.Contains(list, key)
}

func (u *ui) acknowledge(ctx context.Context, key string) {
	list, ok := u.acknowledgements(ctx)
	if !ok || slices.Contains(list, key) {
		return
	}
	raw, _ := json.Marshal(append(list, key))
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := u.apis.Prefs.Set(ctx, "acknowledgements", string(raw)); err != nil {
		u.log.Warn("could not record an acknowledgement", "key", key, "error", err)
	}
}
