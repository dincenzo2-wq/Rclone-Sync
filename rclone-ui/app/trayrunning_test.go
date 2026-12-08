package app

import (
	"context"
	"strings"
	"testing"

	"github.com/rclone/rclone-ui/core/mounts"
	"github.com/rclone/rclone-ui/core/serves"
	"github.com/rclone/rclone-ui/core/watchers"
)

type fakeMountClient struct {
	paused  []string
	resumed []string
}

func (f *fakeMountClient) Stop(context.Context, string) error { return nil }
func (f *fakeMountClient) StopAll(context.Context) error      { return nil }
func (f *fakeMountClient) Pause(_ context.Context, id string) error {
	f.paused = append(f.paused, id)
	return nil
}
func (f *fakeMountClient) Resume(_ context.Context, id string) error {
	f.resumed = append(f.resumed, id)
	return nil
}

type fakeWatcherClient struct {
	paused  []string
	resumed []string
	synced  []string
}

func (f *fakeWatcherClient) Pause(_ context.Context, id string) error {
	f.paused = append(f.paused, id)
	return nil
}
func (f *fakeWatcherClient) Resume(_ context.Context, id string) error {
	f.resumed = append(f.resumed, id)
	return nil
}
func (f *fakeWatcherClient) SyncNow(_ context.Context, id string) error {
	f.synced = append(f.synced, id)
	return nil
}

func TestRunningItems(t *testing.T) {
	none := func(string, runningAction) {}
	if items := runningItems(nil, nil, nil, none); len(items) != 0 {
		t.Fatalf("nothing runs: %+v", items)
	}
	ms := []mounts.MountRow{
		{ID: "m1", Source: "gdrive:Photos", MountPoint: "/Volumes/Photos", State: "running"},
		{ID: "m2", Source: "box:", MountPoint: "/Volumes/box", State: "starting"},
	}
	ss := []serves.ServeRow{{ID: "s1", Type: "webdav", Addr: "127.0.0.1:8080", State: "running"}}
	var ran []string
	items := runningItems(ms, ss, nil, func(name string, _ runningAction) { ran = append(ran, name) })
	if len(items) != 2 || items[0].Label != "Mounts (2)" || items[1].Label != "Serves (1)" {
		t.Fatalf("items %+v", items)
	}
	m := items[0].Children
	if len(m) != 4 || m[0].Label != "gdrive:Photos → /Volumes/Photos" || m[1].Label != "box: → /Volumes/box (starting)" ||
		!m[2].Separator || m[3].Label != "Unmount All" {
		t.Fatalf("mounts %+v", m)
	}
	if open := m[1].Children[0]; open.Label != "Open" || !open.Disabled {
		t.Fatalf("a starting mount's Open %+v", open)
	}
	if m[0].Children[0].Disabled || m[0].Children[1].Label != "Unmount" {
		t.Fatalf("a running mount's items %+v", m[0].Children)
	}
	var action runningAction
	runningItems(ms, ss, nil, func(_ string, a runningAction) { action = a })[0].Children[1].Children[0].OnClick()
	var revealed string
	_ = action(context.Background(), runningClients{reveal: func(p string) error { revealed = p; return nil }})
	if revealed != "/Volumes/box" {
		t.Fatalf("Open revealed %q", revealed)
	}
	m[1].Children[0].OnClick()
	m[3].OnClick()
	s := items[1].Children
	if len(s) != 1 || s[0].Label != "WEBDAV 127.0.0.1:8080" || s[0].Children[0].Label != "Copy Address" || s[0].Children[1].Label != "Stop" {
		t.Fatalf("serves %+v", s)
	}
	s[0].Children[1].OnClick()
	if got := strings.Join(ran, ","); got != "open m2,unmount all,stop s1" {
		t.Fatalf("actions %s", got)
	}
}

func TestRunningItemsSyncPauseResume(t *testing.T) {
	ms := []mounts.MountRow{
		{ID: "cf1", Source: "gdrive:", MountPoint: "F:\\Drive", State: "running", CloudFiles: true, Paused: false},
		{ID: "cf2", Source: "onedrive:", MountPoint: "F:\\OneDrive", State: "running", CloudFiles: true, Paused: true},
	}
	ws := []watchers.Watcher{
		{ID: "w1", Name: "Docs", PathA: "F:\\Docs", PathB: "gdrive:Docs", Paused: false},
		{ID: "w2", Name: "Photos", PathA: "F:\\Photos", PathB: "gdrive:Photos", Paused: true},
	}

	var ranName string
	var ranAct runningAction
	items := runningItems(ms, nil, ws, func(name string, a runningAction) {
		ranName, ranAct = name, a
	})
	if len(items) != 3 || items[0].Label != "Pause Sync" || items[1].Label != "Mounts (2)" || items[2].Label != "Folder Syncs (2)" {
		t.Fatalf("items: %+v", items)
	}
	if items[1].Children[1].Label != "onedrive: → F:\\OneDrive (paused)" {
		t.Fatalf("paused mount label: %q", items[1].Children[1].Label)
	}
	if items[1].Children[0].Children[1].Label != "Pause Sync" || items[1].Children[1].Children[1].Label != "Resume Sync" {
		t.Fatalf("mount toggle labels: %+v / %+v", items[1].Children[0].Children, items[1].Children[1].Children)
	}
	if items[2].Children[1].Label != "Photos (paused)" || !items[2].Children[1].Children[1].Disabled {
		t.Fatalf("paused watcher: %+v", items[2].Children[1])
	}

	mc := &fakeMountClient{}
	wc := &fakeWatcherClient{}
	items[0].OnClick()
	if ranName != "pause sync" {
		t.Fatalf("global toggle name: %s", ranName)
	}
	_ = ranAct(context.Background(), runningClients{mounts: mc, watchers: wc})
	if strings.Join(mc.paused, ",") != "cf1" || strings.Join(wc.paused, ",") != "w1" {
		t.Fatalf("pause sync targets: mounts=%v watchers=%v", mc.paused, wc.paused)
	}

	// When everything is paused, global toggle becomes Resume Sync.
	ms[0].Paused = true
	ws[0].Paused = true
	items = runningItems(ms, nil, ws, func(name string, a runningAction) {
		ranName, ranAct = name, a
	})
	if items[0].Label != "Resume Sync" {
		t.Fatalf("expected Resume Sync, got %+v", items[0])
	}
	mc2, wc2 := &fakeMountClient{}, &fakeWatcherClient{}
	items[0].OnClick()
	if ranName != "resume sync" {
		t.Fatalf("global resume name: %s", ranName)
	}
	_ = ranAct(context.Background(), runningClients{mounts: mc2, watchers: wc2})
	if strings.Join(mc2.resumed, ",") != "cf1,cf2" || strings.Join(wc2.resumed, ",") != "w1,w2" {
		t.Fatalf("resume sync targets: mounts=%v watchers=%v", mc2.resumed, wc2.resumed)
	}
}

func TestShortcutLabel(t *testing.T) {
	for _, c := range []struct{ shortcut, goos, want string }{
		{"CmdOrCtrl+Shift+/", "darwin", "Command + Shift + /"},
		{"CmdOrCtrl+Shift+/", "windows", "Control + Shift + /"},
		{"Command+Shift+/", "darwin", "Command + Shift + /"},
		{"Ctrl+Alt+K", "linux", "Control + Alt + K"},
		{"Alt+Space", "darwin", "Option + Space"},
	} {
		if got := shortcutLabel(c.shortcut, c.goos); got != c.want {
			t.Errorf("%s on %s: %q, want %q", c.shortcut, c.goos, got, c.want)
		}
	}
}
