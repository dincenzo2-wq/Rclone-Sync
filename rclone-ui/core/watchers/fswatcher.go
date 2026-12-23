package watchers

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
	rfs "github.com/rclone/rclone/fs"
	"github.com/rclone/rclone/fs/cache"
)

const (
	defaultDebounce    = 2 * time.Second
	defaultMaxDebounce = 8 * time.Second
	suppressTTL        = 5 * time.Second
	remoteSuppressTTL  = 2 * time.Minute
	changeNotifyPoll   = 30 * time.Second
)

type watchTarget struct {
	watcherID string
	side      string
	root      string
}

type dirtyBatch struct {
	side  string
	full  bool
	paths map[string]struct{}
	first time.Time
	timer *time.Timer
}

// monitor watches local watcher folders via OS notifications (fsnotify) and remote folders via
// rclone ChangeNotify, debouncing bursts so edits (e.g. pressing Save in DaVinci Resolve) trigger
// a targeted delta sync within seconds instead of waiting for a periodic full scan.
type monitor struct {
	s           *Service
	debounce    time.Duration
	maxDebounce time.Duration

	mu          sync.Mutex
	fsw         *fsnotify.Watcher
	ctx         context.Context
	cancel      context.CancelFunc
	dirTargets  map[string][]watchTarget // cleaned OS dir -> targets watching that dir
	remoteStops map[string][]func()
	dirty       map[string]*dirtyBatch
	suppressed  map[string]time.Time // "id\x00side\x00rel" -> expiresAt
}

func newMonitor(s *Service, debounce time.Duration) *monitor {
	if debounce <= 0 {
		debounce = defaultDebounce
	}
	maxDeb := defaultMaxDebounce
	if debounce < defaultDebounce {
		maxDeb = debounce * 4
	}
	return &monitor{
		s:           s,
		debounce:    debounce,
		maxDebounce: maxDeb,
		dirTargets:  map[string][]watchTarget{},
		remoteStops: map[string][]func(){},
		dirty:       map[string]*dirtyBatch{},
		suppressed:  map[string]time.Time{},
	}
}

func (m *monitor) start(ctx context.Context) {
	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		m.s.log.WarnContext(ctx, "starting local filesystem watcher", "error", err)
		return
	}
	mctx, cancel := context.WithCancel(ctx)
	m.mu.Lock()
	m.fsw = fsw
	m.ctx = mctx
	m.cancel = cancel
	m.mu.Unlock()

	m.sync(mctx)
	go m.loop(mctx, fsw)
}

func (m *monitor) stop() {
	m.mu.Lock()
	cancel := m.cancel
	fsw := m.fsw
	m.fsw = nil
	m.cancel = nil
	for _, stops := range m.remoteStops {
		for _, fn := range stops {
			fn()
		}
	}
	m.remoteStops = map[string][]func(){}
	for _, b := range m.dirty {
		if b.timer != nil {
			b.timer.Stop()
		}
	}
	m.dirty = map[string]*dirtyBatch{}
	m.dirTargets = map[string][]watchTarget{}
	m.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if fsw != nil {
		_ = fsw.Close()
	}
}

func (m *monitor) suppress(watcherID, side, rel string) {
	m.suppressFor(watcherID, side, rel, suppressTTL)
}

func (m *monitor) suppressFor(watcherID, side, rel string, ttl time.Duration) {
	key := watcherID + "\x00" + side + "\x00" + rel
	now := time.Now()
	m.mu.Lock()
	if len(m.suppressed) > 512 {
		for k, exp := range m.suppressed {
			if now.After(exp) {
				delete(m.suppressed, k)
			}
		}
	}
	m.suppressed[key] = now.Add(ttl)
	m.mu.Unlock()
}

func (m *monitor) isSuppressed(watcherID, side, rel string) bool {
	key := watcherID + "\x00" + side + "\x00" + rel
	m.mu.Lock()
	exp, ok := m.suppressed[key]
	if ok && time.Now().After(exp) {
		delete(m.suppressed, key)
		ok = false
	}
	m.mu.Unlock()
	return ok
}

// sync reconciles fsnotify directories and remote ChangeNotify subscriptions with the active watchers.
func (m *monitor) sync(ctx context.Context) {
	m.mu.Lock()
	fsw := m.fsw
	mctx := m.ctx
	m.mu.Unlock()
	if fsw == nil || mctx == nil {
		return
	}
	ws, err := m.s.readAll(ctx)
	if err != nil {
		return
	}

	desiredDirs := map[string][]watchTarget{}
	desiredRemotes := map[string][]struct{ side, p string }{}
	for _, w := range ws {
		if w.Paused || w.Attention != "" {
			continue
		}
		for _, pair := range []struct{ side, p string }{{SideA, w.PathA}, {SideB, w.PathB}} {
			if root, ok := localDir(pair.p); ok {
				addTree(root, watchTarget{watcherID: w.ID, side: pair.side, root: root}, desiredDirs)
			} else {
				desiredRemotes[w.ID] = append(desiredRemotes[w.ID], struct{ side, p string }{pair.side, pair.p})
			}
		}
	}

	m.mu.Lock()
	// Remove directories no longer needed.
	for dir := range m.dirTargets {
		if _, keep := desiredDirs[dir]; !keep {
			_ = fsw.Remove(dir)
		}
	}
	// Add new directories.
	for dir := range desiredDirs {
		if _, had := m.dirTargets[dir]; !had {
			if err := fsw.Add(dir); err != nil {
				m.s.log.DebugContext(ctx, "watching local folder", "dir", dir, "error", err)
			}
		}
	}
	m.dirTargets = desiredDirs
	prevRemotes := m.remoteStops
	m.remoteStops = map[string][]func(){}
	m.mu.Unlock()

	for _, stops := range prevRemotes {
		for _, fn := range stops {
			fn()
		}
	}
	for id, pairs := range desiredRemotes {
		for _, pair := range pairs {
			m.startRemoteNotify(mctx, id, pair.side, pair.p)
		}
	}
}

func addTree(root string, tgt watchTarget, out map[string][]watchTarget) {
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil
		}
		clean := filepath.Clean(p)
		out[clean] = append(out[clean], tgt)
		return nil
	})
}

func (m *monitor) startRemoteNotify(ctx context.Context, watcherID, side, remotePath string) {
	nctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	stop := func() {
		cancel()
		<-done
	}
	m.mu.Lock()
	if m.ctx == nil {
		cancel()
		m.mu.Unlock()
		return
	}
	m.remoteStops[watcherID] = append(m.remoteStops[watcherID], stop)
	m.mu.Unlock()

	go func() {
		defer close(done)
		f, err := cache.Get(nctx, remotePath)
		if err != nil || nctx.Err() != nil {
			return
		}
		ft := f.Features()
		if ft == nil || ft.ChangeNotify == nil {
			return
		}
		poll := make(chan time.Duration, 1)
		poll <- changeNotifyPoll
		defer close(poll)
		ft.ChangeNotify(nctx, func(rel string, _ rfs.EntryType) {
			if isIgnoredRel(rel) || m.isSuppressed(watcherID, side, rel) {
				return
			}
			m.scheduleFull(watcherID)
		}, poll)
		<-nctx.Done()
	}()
}

func (m *monitor) loop(ctx context.Context, fsw *fsnotify.Watcher) {
	for {
		select {
		case <-ctx.Done():
			return
		case ev, ok := <-fsw.Events:
			if !ok {
				return
			}
			m.handleEvent(ev)
		case err, ok := <-fsw.Errors:
			if !ok {
				return
			}
			m.s.log.DebugContext(ctx, "filesystem watcher error", "error", err)
		}
	}
}

func (m *monitor) handleEvent(ev fsnotify.Event) {
	if ev.Op == fsnotify.Chmod {
		return
	}
	cleaned := filepath.Clean(ev.Name)
	parent := filepath.Dir(cleaned)

	m.mu.Lock()
	targets := append([]watchTarget(nil), m.dirTargets[parent]...)
	if len(targets) == 0 {
		targets = append([]watchTarget(nil), m.dirTargets[cleaned]...)
	}
	fsw := m.fsw
	m.mu.Unlock()

	if len(targets) == 0 {
		return
	}

	isNewDir := false
	if ev.Has(fsnotify.Create) {
		if st, err := os.Stat(cleaned); err == nil && st.IsDir() {
			isNewDir = true
		}
	}

	for _, tgt := range targets {
		rel, err := filepath.Rel(tgt.root, cleaned)
		if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
			continue
		}
		relSlash := filepath.ToSlash(rel)
		if isIgnoredRel(relSlash) {
			continue
		}
		if m.isSuppressed(tgt.watcherID, tgt.side, relSlash) {
			continue
		}
		if isNewDir && fsw != nil {
			m.watchSubtree(fsw, cleaned, tgt)
			m.scheduleFull(tgt.watcherID)
			continue
		}
		if ev.Has(fsnotify.Remove) || ev.Has(fsnotify.Rename) {
			m.mu.Lock()
			_, wasDir := m.dirTargets[cleaned]
			m.mu.Unlock()
			if wasDir {
				m.scheduleFull(tgt.watcherID)
				continue
			}
		}
		m.scheduleLocal(tgt.watcherID, tgt.side, relSlash)
	}
}

func (m *monitor) watchSubtree(fsw *fsnotify.Watcher, dir string, tgt watchTarget) {
	extra := map[string][]watchTarget{}
	addTree(dir, tgt, extra)
	m.mu.Lock()
	for d, tgts := range extra {
		if _, had := m.dirTargets[d]; !had {
			_ = fsw.Add(d)
		}
		m.dirTargets[d] = append(m.dirTargets[d], tgts...)
	}
	m.mu.Unlock()
}

func (m *monitor) scheduleLocal(watcherID, side, rel string) {
	now := time.Now()
	m.mu.Lock()
	defer m.mu.Unlock()
	b := m.dirty[watcherID]
	if b == nil {
		b = &dirtyBatch{side: side, paths: map[string]struct{}{}, first: now}
		m.dirty[watcherID] = b
	}
	if b.side != side {
		b.full = true
	}
	b.paths[rel] = struct{}{}
	if len(b.paths) > maxFastDeltaPaths {
		b.full = true
	}
	m.resetTimerLocked(watcherID, b, now)
}

func (m *monitor) scheduleFull(watcherID string) {
	now := time.Now()
	m.mu.Lock()
	defer m.mu.Unlock()
	b := m.dirty[watcherID]
	if b == nil {
		b = &dirtyBatch{full: true, paths: map[string]struct{}{}, first: now}
		m.dirty[watcherID] = b
	} else {
		b.full = true
	}
	m.resetTimerLocked(watcherID, b, now)
}

func (m *monitor) resetTimerLocked(watcherID string, b *dirtyBatch, now time.Time) {
	wait := m.debounce
	if elapsed := now.Sub(b.first); elapsed+wait > m.maxDebounce {
		wait = max(m.maxDebounce-elapsed, 0)
	}
	if b.timer != nil {
		b.timer.Stop()
	}
	b.timer = time.AfterFunc(wait, func() { m.flush(watcherID) })
}

func (m *monitor) flush(watcherID string) {
	wait := m.s.cooldownLeft(watcherID)
	m.mu.Lock()
	b := m.dirty[watcherID]
	if b == nil {
		m.mu.Unlock()
		return
	}
	if wait > 0 {
		if b.timer != nil {
			b.timer.Stop()
		}
		b.first = time.Now()
		b.timer = time.AfterFunc(wait, func() { m.flush(watcherID) })
		m.mu.Unlock()
		return
	}
	delete(m.dirty, watcherID)
	m.mu.Unlock()
	if b.full || len(b.paths) == 0 {
		m.s.kick(watcherID, modeNormal)
		return
	}
	paths := make([]string, 0, len(b.paths))
	for p := range b.paths {
		paths = append(paths, p)
	}
	m.s.kickLocal(watcherID, b.side, paths)
}
