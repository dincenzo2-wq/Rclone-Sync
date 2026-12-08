package app

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/rclone/rclone-ui/app/interaction"
	"github.com/rclone/rclone-ui/app/launcher/engine"
	"github.com/rclone/rclone-ui/app/tray"
	"github.com/rclone/rclone-ui/core/children"
	"github.com/rclone/rclone-ui/core/errs"
	"github.com/rclone/rclone-ui/core/i18n"
	"github.com/rclone/rclone-ui/core/mounts"
	"github.com/rclone/rclone-ui/core/rclone"
	"github.com/rclone/rclone-ui/core/serves"
	"github.com/rclone/rclone-ui/core/watchers"
)

type runningAction func(ctx context.Context, c runningClients) error

func runningItems(ms []mounts.MountRow, ss []serves.ServeRow, ws []watchers.Watcher, do func(name string, a runningAction)) []tray.Item {
	var items []tray.Item
	if syncItem, ok := syncToggleItem(ms, ws, do); ok {
		items = append(items, syncItem)
	}
	if len(ms) > 0 {
		var sub []tray.Item
		for _, m := range ms {
			label := m.Source + " → " + m.MountPoint
			running := m.State == string(children.StatusRunning)
			switch {
			case !running:
				// i18n: A mount or a serve in the tray menu that is still starting, as in "gdrive: → M: (starting)".
				label = i18n.T("%s (starting)", label)
			case m.CloudFiles && m.Paused:
				// i18n: A Cloud Files mount or folder sync in the tray menu that is paused, as in "gdrive: → F:\Drive (paused)".
				label = i18n.T("%s (paused)", label)
			}
			id, point := m.ID, m.MountPoint
			childrenItems := []tray.Item{
				{Label: i18n.T("Open"), Disabled: !running, OnClick: func() {
					do("open "+id, func(_ context.Context, c runningClients) error { return c.reveal(point) })
				}},
			}
			if m.CloudFiles {
				if m.Paused {
					childrenItems = append(childrenItems, tray.Item{Label: i18n.T("Resume Sync"), Disabled: !running, OnClick: func() {
						do("resume mount "+id, func(ctx context.Context, c runningClients) error { return c.mounts.Resume(ctx, id) })
					}})
				} else {
					childrenItems = append(childrenItems, tray.Item{Label: i18n.T("Pause Sync"), Disabled: !running, OnClick: func() {
						do("pause mount "+id, func(ctx context.Context, c runningClients) error { return c.mounts.Pause(ctx, id) })
					}})
				}
			}
			childrenItems = append(childrenItems, tray.Item{Label: i18n.T("Unmount"), OnClick: func() {
				do("unmount "+id, func(ctx context.Context, c runningClients) error { return c.mounts.Stop(ctx, id) })
			}})
			sub = append(sub, tray.Item{Label: label, Children: childrenItems})
		}
		if len(ms) > 1 {
			sub = append(sub, tray.Item{Separator: true}, tray.Item{Label: i18n.T("Unmount All"), OnClick: func() {
				do("unmount all", func(ctx context.Context, c runningClients) error { return c.mounts.StopAll(ctx) })
			}})
		}
		// i18n: The tray menu's submenu of running mounts, with their number.
		items = append(items, tray.Item{Label: i18n.T("Mounts (%d)", len(ms)), Children: sub})
	}
	if len(ws) > 0 {
		var sub []tray.Item
		for _, w := range ws {
			label := w.Name
			if label == "" {
				label = w.PathA + " ↔ " + w.PathB
			}
			if w.Paused {
				label = i18n.T("%s (paused)", label)
			}
			id := w.ID
			var toggle tray.Item
			if w.Paused {
				toggle = tray.Item{Label: i18n.T("Resume Sync"), OnClick: func() {
					do("resume watcher "+id, func(ctx context.Context, c runningClients) error { return c.watchers.Resume(ctx, id) })
				}}
			} else {
				toggle = tray.Item{Label: i18n.T("Pause Sync"), OnClick: func() {
					do("pause watcher "+id, func(ctx context.Context, c runningClients) error { return c.watchers.Pause(ctx, id) })
				}}
			}
			sub = append(sub, tray.Item{Label: label, Children: []tray.Item{
				toggle,
				{Label: i18n.T("Sync Now"), Disabled: w.Paused, OnClick: func() {
					do("sync watcher "+id, func(ctx context.Context, c runningClients) error { return c.watchers.SyncNow(ctx, id) })
				}},
			}})
		}
		// i18n: The tray menu's submenu of folder sync watchers, with their number.
		items = append(items, tray.Item{Label: i18n.T("Folder Syncs (%d)", len(ws)), Children: sub})
	}
	if len(ss) > 0 {
		var sub []tray.Item
		for _, v := range ss {
			label := strings.ToUpper(v.Type) + " " + v.Addr
			if v.State != string(children.StatusRunning) {
				label = i18n.T("%s (starting)", label)
			}
			id, addr := v.ID, v.Addr
			sub = append(sub, tray.Item{Label: label, Children: []tray.Item{
				{Label: i18n.T("Copy Address"), OnClick: func() {
					do("copy "+id, func(_ context.Context, c runningClients) error { c.copy(addr); return nil })
				}},
				{Label: i18n.T("Stop"), OnClick: func() {
					do("stop "+id, func(ctx context.Context, c runningClients) error { return c.serves.Stop(ctx, id) })
				}},
			}})
		}
		if len(ss) > 1 {
			sub = append(sub, tray.Item{Separator: true}, tray.Item{Label: i18n.T("Stop All"), OnClick: func() {
				do("stop all", func(ctx context.Context, c runningClients) error { return c.serves.StopAll(ctx) })
			}})
		}
		// i18n: The tray menu's submenu of running serves, with their number.
		items = append(items, tray.Item{Label: i18n.T("Serves (%d)", len(ss)), Children: sub})
	}
	return items
}

type mountClient interface {
	engine.Stopper
	Pause(ctx context.Context, id string) error
	Resume(ctx context.Context, id string) error
}

type watcherClient interface {
	Pause(ctx context.Context, id string) error
	Resume(ctx context.Context, id string) error
	SyncNow(ctx context.Context, id string) error
}

type runningClients struct {
	mounts   mountClient
	serves   engine.Stopper
	watchers watcherClient
	reveal   func(path string) error
	copy     func(text string)
}

func syncToggleItem(ms []mounts.MountRow, ws []watchers.Watcher, do func(name string, a runningAction)) (tray.Item, bool) {
	var anySync bool
	var activeMountIDs, pausedMountIDs []string
	for _, m := range ms {
		if !m.CloudFiles {
			continue
		}
		anySync = true
		if m.State != string(children.StatusRunning) {
			continue
		}
		if m.Paused {
			pausedMountIDs = append(pausedMountIDs, m.ID)
		} else {
			activeMountIDs = append(activeMountIDs, m.ID)
		}
	}
	var activeWatcherIDs, pausedWatcherIDs []string
	for _, w := range ws {
		anySync = true
		if w.Paused {
			pausedWatcherIDs = append(pausedWatcherIDs, w.ID)
		} else {
			activeWatcherIDs = append(activeWatcherIDs, w.ID)
		}
	}
	if !anySync {
		return tray.Item{}, false
	}
	if len(activeMountIDs) > 0 || len(activeWatcherIDs) > 0 {
		return tray.Item{Label: i18n.T("Pause Sync"), OnClick: func() {
			do("pause sync", func(ctx context.Context, c runningClients) error {
				var errsList []error
				for _, id := range activeMountIDs {
					if err := c.mounts.Pause(ctx, id); err != nil {
						errsList = append(errsList, err)
					}
				}
				for _, id := range activeWatcherIDs {
					if err := c.watchers.Pause(ctx, id); err != nil {
						errsList = append(errsList, err)
					}
				}
				return errors.Join(errsList...)
			})
		}}, true
	}
	disabled := len(pausedMountIDs) == 0 && len(pausedWatcherIDs) == 0
	return tray.Item{Label: i18n.T("Resume Sync"), Disabled: disabled, OnClick: func() {
		do("resume sync", func(ctx context.Context, c runningClients) error {
			var errsList []error
			for _, id := range pausedMountIDs {
				if err := c.mounts.Resume(ctx, id); err != nil {
					errsList = append(errsList, err)
				}
			}
			for _, id := range pausedWatcherIDs {
				if err := c.watchers.Resume(ctx, id); err != nil {
					errsList = append(errsList, err)
				}
			}
			return errors.Join(errsList...)
		})
	}}, true
}

func (u *ui) runningAction(name string, a runningAction) {
	go func() {
		err := func() error {
			if u.theCore() == nil {
				return errs.New("the core is not ready")
			}
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			defer cancel()
			return a(ctx, runningClients{
				mounts:   u.apis.Mounts,
				serves:   u.apis.Serves,
				watchers: u.apis.Watchers,
				reveal:   func(path string) error { return u.reveal(path, false) },
				copy: func(text string) {
					u.app.Clipboard.SetText(text)
					u.notifier.send(i18n.T("Address Copied"), i18n.T("%s copied to clipboard", text))
				},
			})
		}()
		if err != nil {
			u.log.Error("tray action", "item", name, "error", err)
			interaction.Message(interaction.Error, "Rclone UI", rclone.ErrorOf(err).Localized().Message)
		}
	}()
}
