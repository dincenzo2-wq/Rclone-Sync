package mounts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/rclone/rclone-ui/core/children"
	"github.com/rclone/rclone/fs/rc"
)

// OfflinePin represents a file or folder pinned for permanent offline availability
// inside a WinFsp mount's VFS cache.
type OfflinePin struct {
	Path       string    `json:"path"`
	Name       string    `json:"name"`
	MountPoint string    `json:"mountPoint"`
	Source     string    `json:"source"`
	RelPath    string    `json:"relPath"`
	Files      int       `json:"files"`
	Bytes      int64     `json:"bytes"`
	TotalFiles int       `json:"totalFiles,omitempty"`
	TotalBytes int64     `json:"totalBytes,omitempty"`
	State      string    `json:"state"` // "downloading" | "offline"
	PinnedAt   time.Time `json:"pinnedAt"`
	UpdatedAt  time.Time `json:"updatedAt,omitempty"`
}

// OfflineResult summarizes a PinOffline or UnpinOffline operation.
type OfflineResult struct {
	Path   string `json:"path"`
	Name   string `json:"name"`
	Files  int    `json:"files"`
	Bytes  int64  `json:"bytes"`
	Pinned bool   `json:"pinned"`
}

type offlineManager struct {
	storePath string

	mu     sync.Mutex
	pins   []OfflinePin
	active map[string]bool // normalized paths with a PinOffline download in flight

	stopOnce  sync.Once
	stopCh    chan struct{}
	refreshCh chan struct{}
}

func newOfflineManager(cacheRoot string) *offlineManager {
	storePath := ""
	if cacheRoot != "" {
		// Store alongside app.db in the parent of CacheRoot (%LOCALAPPDATA%\org.rclone.ui).
		storePath = filepath.Join(filepath.Dir(cacheRoot), "offline_pins.json")
	}
	m := &offlineManager{
		storePath: storePath,
		active:    make(map[string]bool),
		stopCh:    make(chan struct{}),
		refreshCh: make(chan struct{}, 1),
	}
	m.load()
	return m
}

// beginDownload marks localPath as having an active PinOffline run. It returns
// false when one is already in flight so resume callbacks cannot start a second
// concurrent download of the same tree.
func (m *offlineManager) beginDownload(localPath string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.active == nil {
		m.active = make(map[string]bool)
	}
	key := normalizeOfflinePath(localPath)
	if m.active[key] {
		return false
	}
	m.active[key] = true
	return true
}

func (m *offlineManager) endDownload(localPath string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.active, normalizeOfflinePath(localPath))
}

func (m *offlineManager) downloadActive(localPath string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.active[normalizeOfflinePath(localPath)]
}

func (m *offlineManager) stop() {
	m.stopOnce.Do(func() { close(m.stopCh) })
}

func (m *offlineManager) load() {
	if m.storePath == "" {
		return
	}
	raw, err := os.ReadFile(m.storePath)
	if err != nil {
		return
	}
	var pins []OfflinePin
	if err := json.Unmarshal(raw, &pins); err == nil {
		for i := range pins {
			if pins[i].Name == "" {
				pins[i].Name = displayBaseName(pins[i].Path)
			}
			if pins[i].State == "" {
				pins[i].State = "offline"
			}
		}
		m.pins = pins
	}
}

func (m *offlineManager) saveLocked() {
	if m.storePath == "" {
		return
	}
	_ = os.MkdirAll(filepath.Dir(m.storePath), 0o700)
	data, err := json.MarshalIndent(m.pins, "", "  ")
	if err != nil {
		return
	}
	tmp := m.storePath + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err == nil {
		_ = os.Rename(tmp, m.storePath)
	}
}

func (m *offlineManager) list() []OfflinePin {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]OfflinePin, len(m.pins))
	copy(out, m.pins)
	return out
}

func (m *offlineManager) add(pin OfflinePin) {
	m.mu.Lock()
	defer m.mu.Unlock()
	normNew := normalizeOfflinePath(pin.Path)
	kept := make([]OfflinePin, 0, len(m.pins)+1)
	for _, existing := range m.pins {
		normEx := normalizeOfflinePath(existing.Path)
		if normEx == normNew {
			// Replace with refreshed metadata.
			continue
		}
		// If the new pin is a parent folder of an existing pin, fold child into parent.
		if isPathUnder(normEx, normNew) {
			continue
		}
		kept = append(kept, existing)
	}
	kept = append(kept, pin)
	m.pins = kept
	m.saveLocked()
}

func (m *offlineManager) updateProgress(localPath string, files int, bytes int64, totalFiles int, totalBytes int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	norm := normalizeOfflinePath(localPath)
	for i := range m.pins {
		if normalizeOfflinePath(m.pins[i].Path) != norm {
			continue
		}
		if m.pins[i].State != "downloading" {
			return
		}
		if m.pins[i].Files == files && m.pins[i].Bytes == bytes &&
			m.pins[i].TotalFiles == totalFiles && m.pins[i].TotalBytes == totalBytes {
			return
		}
		m.pins[i].Files = files
		m.pins[i].Bytes = bytes
		m.pins[i].TotalFiles = totalFiles
		m.pins[i].TotalBytes = totalBytes
		m.pins[i].UpdatedAt = time.Now()
		m.saveLocked()
		return
	}
}

func (m *offlineManager) remove(localPath string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	normTarget := normalizeOfflinePath(localPath)
	kept := make([]OfflinePin, 0, len(m.pins))
	removed := false
	for _, existing := range m.pins {
		normEx := normalizeOfflinePath(existing.Path)
		if normEx == normTarget || isPathUnder(normEx, normTarget) {
			removed = true
			continue
		}
		kept = append(kept, existing)
	}
	if removed {
		m.pins = kept
		m.saveLocked()
	}
	return removed
}

const keepAliveInterval = 20 * time.Minute

func (s *Service) triggerOfflineRefresh() {
	if s.offline == nil || s.offline.refreshCh == nil {
		return
	}
	select {
	case s.offline.refreshCh <- struct{}{}:
	default:
	}
}

// startOfflineKeeper keeps pinned WinFsp files warm in rclone's VFS cache so
// rclone does not evict them after vfs_cache_max_age, while non-pinned online
// files continue to expire and free disk space automatically.
func (s *Service) startOfflineKeeper() {
	if s.offline == nil {
		return
	}
	go func() {
		initial := time.NewTimer(3 * time.Second)
		defer initial.Stop()
		ticker := time.NewTicker(keepAliveInterval)
		defer ticker.Stop()
		var refreshing atomic.Bool
		launchRefresh := func() {
			if !refreshing.CompareAndSwap(false, true) {
				return
			}
			go func() {
				defer refreshing.Store(false)
				s.refreshPinnedOffline()
			}()
		}
		for {
			select {
			case <-s.offline.stopCh:
				return
			case <-initial.C:
				// Resume interrupted downloads first: the keep-alive pass walks and
				// heals every other pin, which can take minutes and must not delay them.
				s.resumeDownloadingPins()
				launchRefresh()
			case <-s.offline.refreshCh:
				s.resumeDownloadingPins()
				launchRefresh()
			case <-ticker.C:
				s.resumeDownloadingPins()
				launchRefresh()
			}
		}
	}()
}

// resumeDownloadingPins restarts pins that were interrupted by an app restart or a
// previous stall, instead of silently treating their partial cache as offline.
func (s *Service) resumeDownloadingPins() {
	if s.offline == nil || s.migrating.Load() {
		return
	}
	for _, pin := range s.offline.list() {
		if pin.State != "downloading" {
			continue
		}
		if s.offline.downloadActive(pin.Path) {
			continue
		}
		c, _ := s.findWinFspMountForPath(pin.Path)
		if c == nil || c.Own.isPaused() {
			continue
		}
		if s.log != nil {
			s.log.Info("resuming interrupted offline download", "path", pin.Path)
		}
		go func(localPath string) {
			_, _ = s.PinOffline(context.Background(), localPath)
		}(pin.Path)
	}
}

func (s *Service) reconcilePinsWithActiveMounts() {
	if s.offline == nil {
		return
	}
	// Map normalized Source -> active WinFsp mount point (e.g. "dincenzo2:" -> "H:")
	activeBySource := make(map[string]string)
	for _, c := range s.reg.All() {
		r, own := s.reg.View(c)
		if own.cloudFiles || r.Status != children.StatusRunning || own.mountPoint == "" {
			continue
		}
		activeBySource[strings.ToLower(strings.TrimSpace(c.Source))] = own.mountPoint
	}
	if len(activeBySource) == 0 {
		return
	}

	s.offline.mu.Lock()
	defer s.offline.mu.Unlock()
	changed := false
	for i := range s.offline.pins {
		pin := &s.offline.pins[i]
		if pin.Source == "" {
			continue
		}
		newMP, ok := activeBySource[strings.ToLower(strings.TrimSpace(pin.Source))]
		if !ok {
			continue
		}
		if normalizeMountRoot(pin.MountPoint) == normalizeMountRoot(newMP) {
			continue
		}
		// Remap drive letter / mount point while preserving RelPath.
		pin.MountPoint = newMP
		pin.Path = joinMountRelPath(newMP, pin.RelPath)
		changed = true
	}
	if changed {
		s.offline.saveLocked()
	}
}

func joinMountRelPath(mountPoint, relPath string) string {
	base := strings.TrimRight(mountPoint, `\/`)
	rel := strings.Trim(strings.ReplaceAll(relPath, `\`, "/"), "/")
	if rel == "" {
		if strings.HasSuffix(base, ":") {
			return base + string(filepath.Separator)
		}
		return base
	}
	return filepath.Join(base+string(filepath.Separator), filepath.FromSlash(rel))
}

func (s *Service) refreshPinnedOffline() {
	if s.migrating.Load() {
		return
	}
	s.reconcilePinsWithActiveMounts()
	pins := s.offline.list()
	if len(pins) == 0 {
		return
	}
	syncedMounts := make(map[string]bool)
	for _, pin := range pins {
		// A pin still downloading is already being streamed by PinOffline;
		// walking it here would duplicate work over WinFsp.
		if pin.State == "downloading" {
			continue
		}
		// Older pins could be stored with no files recorded and no update time, often
		// for a folder that is now a watcher's sync target. Walking it opens every file
		// through the mount while bisync may be replacing them, and on Windows an open
		// cache file makes the replacement fail silently. There is nothing to keep warm
		// in a pin that recorded no files.
		if pin.Files == 0 && pin.Bytes == 0 && pin.UpdatedAt.IsZero() {
			continue
		}
		select {
		case <-s.offline.stopCh:
			return
		default:
		}
		c, _ := s.findWinFspMountForPath(pin.Path)
		if c == nil || c.Own.isPaused() {
			continue
		}
		if !syncedMounts[c.ID] {
			syncedMounts[c.ID] = true
			s.syncOfflineCacheMaxSize(context.Background(), c, 0)
		}
		_, own := s.reg.View(c)
		keepAliveOrHealPinnedPath(pin.Path, own.folder, c.Source, own.mountPoint, s.offline.stopCh)
	}
}

// OfflinePins returns all currently pinned offline files and folders.
func (s *Service) OfflinePins() []OfflinePin {
	if s.offline == nil {
		return []OfflinePin{}
	}
	s.reconcilePinsWithActiveMounts()
	return s.offline.list()
}

// PinOffline pins localPath (file or directory inside an active WinFsp mount)
// and preloads all its files into the mount's VFS cache so they stay available
// offline permanently (exempt from vfs_cache_max_age and vfs_cache_max_size eviction).
func (s *Service) PinOffline(ctx context.Context, localPath string) (OfflineResult, error) {
	if s.migrating.Load() {
		return OfflineResult{}, errors.New("Thư mục bộ nhớ đệm đang được di chuyển, vui lòng thử lại sau.")
	}
	cleaned := cleanLocalPath(localPath)
	if cleaned == "" {
		return OfflineResult{}, errors.New("Đường dẫn không hợp lệ.")
	}
	if s.offline != nil {
		if !s.offline.beginDownload(cleaned) {
			return OfflineResult{}, errors.New("Mục này đang được tải offline.")
		}
		defer s.offline.endDownload(cleaned)
	}
	c, rel := s.findWinFspMountForPath(cleaned)
	if c == nil {
		return OfflineResult{}, errors.New("Đường dẫn này không nằm trong ổ đĩa WinFsp đang gắn kết.")
	}
	if c.Own.isPaused() {
		return OfflineResult{}, errors.New("Ổ đĩa đang tạm dừng. Tiếp tục ổ đĩa rồi thử lại.")
	}
	info, err := os.Stat(cleaned)
	if err != nil {
		return OfflineResult{}, fmt.Errorf("Không thể đọc đường dẫn: %w", err)
	}

	name := displayBaseName(cleaned)
	// Register the pin immediately (state "downloading") so the app shows it right
	// away and starts streaming without a blocking size-estimate walk first.
	pin := OfflinePin{
		Path:       cleaned,
		Name:       name,
		MountPoint: c.Own.mountPoint,
		Source:     c.Source,
		RelPath:    rel,
		State:      "downloading",
		PinnedAt:   s.o.Now(),
		UpdatedAt:  s.o.Now(),
	}
	if s.offline != nil {
		s.offline.add(pin)
	}
	// Expand rclone's live vfs_cache_max_size before streaming when pins already
	// need headroom; it is refreshed as progress grows below.
	s.syncOfflineCacheMaxSize(ctx, c, 0)

	var (
		doneFiles      atomic.Int64
		doneBytes      atomic.Int64
		totalFiles     atomic.Int64
		totalBytesDisc atomic.Int64
		progMu         sync.Mutex
	)
	onProgress := func(files int, bytes int64) {
		progMu.Lock()
		defer progMu.Unlock()
		if int64(files) > doneFiles.Load() || bytes > doneBytes.Load() {
			doneFiles.Store(int64(files))
			doneBytes.Store(bytes)
		}
	}
	onTotals := func(files int, bytes int64) {
		totalFiles.Store(int64(files))
		totalBytesDisc.Store(bytes)
	}
	// Files already complete in the local VFS cache do not need to be read back
	// through WinFsp/FUSE on resume; count them instantly from rclone's metadata.
	var cachedSize func(string) (int64, bool)
	if c.Own.folder != "" && c.Source != "" {
		cacheDir := c.Own.folder
		mountPoint := c.Own.mountPoint
		cachedSize = func(p string) (int64, bool) {
			rel, ok := matchMountRoot(p, mountPoint)
			if !ok {
				return 0, false
			}
			return vfsFileCachedSize(cacheDir, c.Source, rel)
		}
	}
	progressDone := make(chan struct{})
	var progressWG sync.WaitGroup
	progressWG.Add(1)
	go func() {
		defer progressWG.Done()
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		lastQuotaSync := time.Now()
		for {
			select {
			case <-progressDone:
				return
			case <-ticker.C:
				if s.offline != nil {
					s.offline.updateProgress(
						cleaned,
						int(doneFiles.Load()),
						doneBytes.Load(),
						int(totalFiles.Load()),
						totalBytesDisc.Load(),
					)
				}
				if time.Since(lastQuotaSync) >= 15*time.Second {
					s.syncOfflineCacheMaxSize(context.Background(), c, 0)
					lastQuotaSync = time.Now()
				}
			}
		}
	}()

	gateCtx := withOfflineGate(ctx, func(gctx context.Context) error {
		return waitMountResumed(gctx, c)
	})
	files, totalBytes, err := preloadPathCached(gateCtx, cleaned, info.IsDir(), cachedSize, onTotals, onProgress)
	close(progressDone)
	progressWG.Wait()
	if err != nil {
		if s.migrating.Load() {
			// The mount was stopped to move its cache folder. Keep the pin as downloading so
			// it resumes once the mount is back on the new folder.
			return OfflineResult{}, err
		}
		if s.offline != nil {
			s.offline.remove(cleaned)
		}
		s.syncOfflineCacheMaxSize(context.Background(), c, 0)
		return OfflineResult{}, err
	}
	pin.Files = files
	pin.Bytes = totalBytes
	totFiles := int(totalFiles.Load())
	if totFiles < files {
		totFiles = files
	}
	totBytes := totalBytesDisc.Load()
	if totBytes < totalBytes {
		totBytes = totalBytes
	}
	pin.TotalFiles = totFiles
	pin.TotalBytes = totBytes
	pin.State = "offline"
	pin.UpdatedAt = time.Now()
	if s.offline != nil {
		s.offline.add(pin)
	}
	s.syncOfflineCacheMaxSize(ctx, c, 0)
	return OfflineResult{
		Path:   cleaned,
		Name:   name,
		Files:  files,
		Bytes:  totalBytes,
		Pinned: true,
	}, nil
}

// UnpinOffline removes localPath from the offline pin list and frees its local
// VFS cache files immediately (turning it back into online-only).
func (s *Service) UnpinOffline(ctx context.Context, localPath string) (OfflineResult, error) {
	cleaned := cleanLocalPath(localPath)
	if cleaned == "" {
		return OfflineResult{}, errors.New("Đường dẫn không hợp lệ.")
	}
	c, rel := s.findWinFspMountForPath(cleaned)
	if c == nil {
		if s.offline != nil {
			s.offline.remove(cleaned)
		}
		return OfflineResult{}, errors.New("Đường dẫn này không nằm trong ổ đĩa WinFsp đang gắn kết.")
	}
	if s.offline != nil {
		s.offline.remove(cleaned)
	}

	files, freedBytes := purgeVfsCachePath(c.Own.folder, c.Source, rel)
	s.syncOfflineCacheMaxSize(ctx, c, 0)
	return OfflineResult{
		Path:   cleaned,
		Name:   displayBaseName(cleaned),
		Files:  files,
		Bytes:  freedBytes,
		Pinned: false,
	}, nil
}

// FastDelete deletes a file or folder on an active WinFsp mount directly via
// rclone's RC (operations/purge or operations/deletefile) instead of Explorer's
// slow file-by-file FUSE removal, clears any local VFS cache/pin, and forgets
// the directory in VFS so Explorer refreshes immediately.
func (s *Service) FastDelete(ctx context.Context, localPath string) (OfflineResult, error) {
	cleaned := cleanLocalPath(localPath)
	if cleaned == "" {
		return OfflineResult{}, errors.New("Đường dẫn không hợp lệ.")
	}
	c, rel := s.findWinFspMountForPath(cleaned)
	if c == nil {
		return OfflineResult{}, errors.New("Đường dẫn này không nằm trong ổ đĩa WinFsp đang gắn kết.")
	}
	if rel == "" {
		return OfflineResult{}, errors.New("Không thể xóa thư mục gốc của ổ đĩa.")
	}
	u := c.Unit()
	if u == nil || u.Process() == nil {
		return OfflineResult{}, errors.New("Tiến trình ổ đĩa WinFsp chưa sẵn sàng.")
	}
	taskID := s.startDeleteTask(c, rel)
	var taskErr error
	defer func() { s.finishDeleteTask(taskID, taskErr) }()

	info, err := os.Stat(cleaned)
	if err != nil {
		taskErr = fmt.Errorf("Không thể đọc đường dẫn: %w", err)
		return OfflineResult{}, taskErr
	}

	op := "operations/deletefile"
	if info.IsDir() {
		op = "operations/purge"
	}
	if _, err := u.RC().Call(ctx, op, rc.Params{
		"fs":     c.Source,
		"remote": rel,
	}); err != nil {
		taskErr = err
		return OfflineResult{}, err
	}

	if s.offline != nil {
		s.offline.remove(cleaned)
	}
	files, freedBytes := purgeVfsCachePath(c.Own.folder, c.Source, rel)

	// Refresh VFS directory cache so Windows Explorer hides the deleted item immediately.
	parentRel := ""
	if idx := strings.LastIndex(rel, "/"); idx > 0 {
		parentRel = rel[:idx]
	}
	if parentRel != "" {
		_, _ = u.RC().Call(ctx, "vfs/forget", rc.Params{"dir": parentRel})
	} else {
		_, _ = u.RC().Call(ctx, "vfs/forget", nil)
	}

	return OfflineResult{
		Path:   cleaned,
		Name:   displayBaseName(cleaned),
		Files:  files,
		Bytes:  freedBytes,
		Pinned: false,
	}, nil
}

func (s *Service) findWinFspMountForPath(localPath string) (*child, string) {
	var best *child
	bestLen := -1
	bestRel := ""
	for _, c := range s.reg.All() {
		r, own := s.reg.View(c)
		if own.cloudFiles || r.Status != children.StatusRunning {
			continue
		}
		rel, ok := matchMountRoot(localPath, own.mountPoint)
		if !ok {
			continue
		}
		mpLen := len(normalizeMountRoot(own.mountPoint))
		if mpLen > bestLen {
			best = c
			bestLen = mpLen
			bestRel = rel
		}
	}
	return best, bestRel
}

// matchMountRoot matches localPath against mountPoint (case-insensitively on Windows)
// and returns the relative path preserving the original casing of localPath.
func matchMountRoot(localPath, mountPoint string) (string, bool) {
	origSlash := strings.TrimRight(strings.ReplaceAll(strings.TrimSpace(localPath), `\`, "/"), "/")
	normPath := normalizeOfflinePath(localPath)
	mp := normalizeMountRoot(mountPoint)
	if mp == "" {
		return "", false
	}
	rel, ok := relativeToMount(normPath, mp)
	if !ok {
		return "", false
	}
	origRoot := strings.TrimRight(strings.ReplaceAll(strings.TrimSpace(mountPoint), `\`, "/"), "/")
	if rel != "" && len(origSlash) > len(origRoot) && strings.EqualFold(origSlash[:len(origRoot)], origRoot) && origSlash[len(origRoot)] == '/' {
		rel = origSlash[len(origRoot)+1:]
	}
	return rel, true
}

// preloadPath streams a file or every file under target into rclone's VFS cache.
// Directory discovery and downloads run concurrently, so large folders begin
// downloading immediately instead of waiting for a full tree walk first.
// onProgress, when non-nil, is called while files are being read and after each
// completed file with the number of completed files and bytes read so far.
func preloadPath(ctx context.Context, target string, isDir bool, onProgress func(files int, bytes int64)) (int, int64, error) {
	return preloadPathCached(ctx, target, isDir, nil, nil, onProgress)
}

// preloadPathCached is preloadPath with two optional hooks:
//   - cachedSize counts a file that is already complete in the local VFS cache
//     immediately, without reading it back through WinFsp.
//   - onTotals receives the cumulative number of discovered files and their
//     known total size while the directory tree is being scanned.
func preloadPathCached(
	ctx context.Context,
	target string,
	isDir bool,
	cachedSize func(path string) (int64, bool),
	onTotals func(totalFiles int, totalBytes int64),
	onProgress func(files int, bytes int64),
) (int, int64, error) {
	// A large queue lets directory discovery stay well ahead of the download
	// workers, so the total number of files is known early.
	const fileQueueSize = 1 << 17
	files := make(chan string, fileQueueSize)
	var discoveredFiles atomic.Int64
	var discoveredBytes atomic.Int64
	if !isDir {
		if fi, err := os.Stat(target); err == nil {
			discoveredFiles.Store(1)
			discoveredBytes.Store(fi.Size())
			if onTotals != nil {
				onTotals(1, fi.Size())
			}
		}
		files <- target
		close(files)
	} else {
		const dirReaders = 8
		sem := make(chan struct{}, dirReaders)
		var walkWG sync.WaitGroup
		var walkDir func(string)
		walkDir = func(dir string) {
			defer walkWG.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			if err := waitOfflineGate(ctx); err != nil {
				<-sem
				return
			}
			entries, err := os.ReadDir(dir)
			<-sem
			if err != nil {
				return
			}
			for _, entry := range entries {
				if ctx.Err() != nil {
					return
				}
				if err := waitOfflineGate(ctx); err != nil {
					return
				}
				p := filepath.Join(dir, entry.Name())
				if entry.IsDir() {
					walkWG.Add(1)
					go walkDir(p)
					continue
				}
				var size int64
				if info, infoErr := entry.Info(); infoErr == nil {
					size = info.Size()
				}
				df := discoveredFiles.Add(1)
				db := discoveredBytes.Add(size)
				if onTotals != nil {
					onTotals(int(df), db)
				}
				select {
				case files <- p:
				case <-ctx.Done():
					return
				}
			}
		}
		walkWG.Add(1)
		go func() {
			walkDir(target)
			walkWG.Wait()
			close(files)
		}()
	}

	const workers = 8
	var (
		totalFiles atomic.Int64
		totalBytes atomic.Int64
		readBytes  atomic.Int64
		firstErr   error
		errOnce    sync.Once
		wg         sync.WaitGroup
	)
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			buf := make([]byte, 1024*1024)
			for p := range files {
				if ctx.Err() != nil {
					return
				}
				if err := waitOfflineGate(ctx); err != nil {
					return
				}
				if cachedSize != nil {
					if size, ok := cachedSize(p); ok {
						totalFiles.Add(1)
						totalBytes.Add(size)
						b := readBytes.Add(size)
						if onProgress != nil {
							onProgress(int(totalFiles.Load()), b)
						}
						continue
					}
				}
				n, err := streamFileWithBufProgress(ctx, p, buf, func(read int64) {
					b := readBytes.Add(read)
					if onProgress != nil {
						onProgress(int(totalFiles.Load()), b)
					}
				})
				if err != nil {
					errOnce.Do(func() { firstErr = err })
					continue
				}
				totalFiles.Add(1)
				totalBytes.Add(n)
				if onProgress != nil {
					onProgress(int(totalFiles.Load()), readBytes.Load())
				}
			}
		}()
	}
	wg.Wait()
	if firstErr != nil && totalFiles.Load() == 0 {
		return 0, 0, firstErr
	}
	return int(totalFiles.Load()), totalBytes.Load(), nil
}

func streamFileToCache(ctx context.Context, path string) (int64, error) {
	buf := make([]byte, 1024*1024)
	return streamFileWithBuf(ctx, path, buf)
}

func streamFileWithBuf(ctx context.Context, path string, buf []byte) (int64, error) {
	return streamFileWithBufProgress(ctx, path, buf, nil)
}

func streamFileWithBufProgress(ctx context.Context, path string, buf []byte, onRead func(int64)) (int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer func() { _ = f.Close() }()
	var total int64
	for {
		if ctx.Err() != nil {
			return total, ctx.Err()
		}
		if err := waitOfflineGate(ctx); err != nil {
			return total, err
		}
		n, rerr := f.Read(buf)
		if n > 0 {
			total += int64(n)
			if onRead != nil {
				onRead(int64(n))
			}
		}
		if rerr == io.EOF {
			return total, nil
		}
		if rerr != nil {
			return total, rerr
		}
	}
}

type offlineGateFunc func(context.Context) error

type offlineGateKey struct{}

func withOfflineGate(ctx context.Context, gate offlineGateFunc) context.Context {
	return context.WithValue(ctx, offlineGateKey{}, gate)
}

func waitOfflineGate(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if gate, ok := ctx.Value(offlineGateKey{}).(offlineGateFunc); ok && gate != nil {
		return gate(ctx)
	}
	return nil
}

// waitMountResumed blocks offline preloads while a mount is paused, then lets them continue.
func waitMountResumed(ctx context.Context, c *child) error {
	for c != nil && c.Own.isPaused() {
		if u := c.Unit(); u == nil || u.Process() == nil {
			return errors.New("Ổ đĩa đã dừng.")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(150 * time.Millisecond):
		}
	}
	return ctx.Err()
}

func normalizeSourceKey(source string) string {
	s := strings.ToLower(strings.TrimSpace(source))
	if remote, sub, ok := strings.Cut(s, ":"); ok {
		sub = strings.Trim(strings.ReplaceAll(sub, `\`, "/"), "/")
		if sub == "" {
			return remote + ":"
		}
		return remote + ":" + sub
	}
	return s
}

func (s *Service) hasOfflinePinsForMount(source, mountPoint string) bool {
	if s.offline == nil {
		return false
	}
	pins := s.offline.list()
	if len(pins) == 0 {
		return false
	}
	srcNorm := normalizeSourceKey(source)
	mpNorm := normalizeMountRoot(mountPoint)
	for _, pin := range pins {
		if pinSrc := normalizeSourceKey(pin.Source); pinSrc != "" && pinSrc == srcNorm {
			return true
		}
		if mpNorm != "" {
			if _, ok := matchMountRoot(pin.Path, mountPoint); ok {
				return true
			}
		}
	}
	return false
}

// isVfsFileFullyCached checks rclone's vfsMeta JSON ("Size" and "Rs" byte ranges)
// plus the presence of the cached data file under <cacheDir>/vfs/... to determine
// whether the entire file is genuinely present locally (not evicted or 128 B sparse).
func isVfsFileFullyCached(cacheDir, source, relPath string) bool {
	_, ok := vfsFileCachedSize(cacheDir, source, relPath)
	return ok
}

// vfsFileCachedSize reports whether the file is genuinely fully cached and, if
// so, returns its size from rclone's vfsMeta JSON.
func vfsFileCachedSize(cacheDir, source, relPath string) (int64, bool) {
	vfsFile, metaFile := vfsCacheTargets(cacheDir, source, relPath)
	if vfsFile == "" || metaFile == "" {
		return 0, false
	}
	if _, err := os.Stat(vfsFile); err != nil {
		return 0, false
	}
	raw, err := os.ReadFile(metaFile)
	if err != nil {
		return 0, false
	}
	var meta struct {
		Size int64 `json:"Size"`
		Rs   []struct {
			Pos  int64 `json:"Pos"`
			Size int64 `json:"Size"`
		} `json:"Rs"`
	}
	if err := json.Unmarshal(raw, &meta); err != nil {
		return 0, false
	}
	if meta.Size <= 0 {
		return meta.Size, true
	}
	var cached int64
	for _, r := range meta.Rs {
		if r.Size > 0 {
			cached += r.Size
		}
	}
	if cached < meta.Size {
		return 0, false
	}
	return meta.Size, true
}

// keepAliveOrHealPinnedPath keeps every file under a pinned WinFsp path warm in
// rclone's VFS cache. If a file is already 100% cached locally, it reads 1 byte
// (0 network traffic) to refresh rclone's in-memory ATime so 24h cleanup skips it.
// If a pinned file was evicted or reduced to a sparse 128 B stub, it streams the
// full file back into cache so the pin stays genuinely offline.
func keepAliveOrHealPinnedPath(target, cacheDir, source, mountPoint string, stopCh <-chan struct{}) {
	info, err := os.Stat(target)
	if err != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		select {
		case <-stopCh:
			cancel()
		case <-ctx.Done():
		}
	}()

	touchOrHeal := func(p string, one []byte, healBuf *[]byte) {
		rel, ok := matchMountRoot(p, mountPoint)
		if ok && cacheDir != "" && source != "" && !isVfsFileFullyCached(cacheDir, source, rel) {
			if *healBuf == nil {
				*healBuf = make([]byte, 1024*1024)
			}
			_, _ = streamFileWithBuf(ctx, p, *healBuf)
			return
		}
		f, err := os.Open(p)
		if err != nil {
			return
		}
		_, _ = f.Read(one)
		_ = f.Close()
	}

	if !info.IsDir() {
		var one [1]byte
		var healBuf []byte
		touchOrHeal(target, one[:], &healBuf)
		return
	}

	const workers = 4
	paths := make(chan string, 256)
	var wg sync.WaitGroup
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var one [1]byte
			var healBuf []byte
			for p := range paths {
				if ctx.Err() != nil {
					return
				}
				touchOrHeal(p, one[:], &healBuf)
			}
		}()
	}

	_ = filepath.WalkDir(target, func(p string, d fs.DirEntry, walkErr error) error {
		select {
		case <-stopCh:
			return filepath.SkipAll
		default:
		}
		if walkErr != nil || d.IsDir() {
			return nil
		}
		select {
		case paths <- p:
		case <-ctx.Done():
			return filepath.SkipAll
		}
		return nil
	})
	close(paths)
	wg.Wait()
}

func vfsCacheTargets(cacheDir, source, relPath string) (string, string) {
	if cacheDir == "" {
		return "", ""
	}
	remoteName, remoteSub, hasColon := strings.Cut(source, ":")
	if !hasColon || remoteName == "" {
		return "", ""
	}
	parts := []string{remoteName}
	if sub := strings.Trim(strings.ReplaceAll(remoteSub, `\`, "/"), "/"); sub != "" {
		parts = append(parts, strings.Split(sub, "/")...)
	}
	if rel := strings.Trim(strings.ReplaceAll(relPath, `\`, "/"), "/"); rel != "" {
		parts = append(parts, strings.Split(rel, "/")...)
	}
	vfsTarget := filepath.Join(append([]string{cacheDir, "vfs"}, parts...)...)
	metaTarget := filepath.Join(append([]string{cacheDir, "vfsMeta"}, parts...)...)
	return vfsTarget, metaTarget
}

// purgeVfsCachePath removes cached files and metadata under rclone's VFS cache
// directory (<cacheDir>/vfs/<remote>/<subpath>/<rel> and vfsMeta/...) so disk
// space is freed immediately without touching remote files on the cloud.
func purgeVfsCachePath(cacheDir, source, relPath string) (int, int64) {
	vfsTarget, metaTarget := vfsCacheTargets(cacheDir, source, relPath)
	if vfsTarget == "" {
		return 0, 0
	}

	files, freed := removeTreeCountingBytes(vfsTarget)
	_, _ = removeTreeCountingBytes(metaTarget)
	return files, freed
}

// preservePinnedCacheBeforeMount updates the ATime inside rclone's vfsMeta JSON
// files (and OS timestamps on cached data files) for all offline-pinned paths
// belonging to this mount before rclone cmount starts. Without this, shutting down
// a PC longer than vfs_cache_max_age causes rclone's startup cache cleaner to evict
// pinned files while non-pinned online files continue to expire normally.
func (s *Service) preservePinnedCacheBeforeMount(cacheDir, source, mountPoint string) {
	if s.offline == nil || cacheDir == "" {
		return
	}
	pins := s.offline.list()
	if len(pins) == 0 {
		return
	}
	now := s.o.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	srcNorm := normalizeSourceKey(source)
	mpNorm := normalizeMountRoot(mountPoint)

	for _, pin := range pins {
		pinSrc := normalizeSourceKey(pin.Source)
		if pinSrc != "" && pinSrc != srcNorm {
			continue
		}
		rel := pin.RelPath
		if rel == "" && mpNorm != "" {
			if r, ok := matchMountRoot(pin.Path, mountPoint); ok {
				rel = r
			}
		}
		if pinSrc == "" && rel == "" {
			continue
		}
		vfsTarget, metaTarget := vfsCacheTargets(cacheDir, source, rel)
		if metaTarget != "" {
			refreshVfsMetaATime(metaTarget, nowStr, now)
		}
		if vfsTarget != "" {
			touchTreeTimes(vfsTarget, now)
		}
	}
}

func touchTreeTimes(target string, now time.Time) {
	info, err := os.Stat(target)
	if err != nil {
		return
	}
	if !info.IsDir() {
		_ = os.Chtimes(target, now, now)
		return
	}
	_ = filepath.WalkDir(target, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		_ = os.Chtimes(p, now, now)
		return nil
	})
}

func refreshVfsMetaATime(metaTarget, nowStr string, now time.Time) {
	info, err := os.Stat(metaTarget)
	if err != nil {
		return
	}
	updateOne := func(p string) {
		raw, err := os.ReadFile(p)
		if err != nil {
			return
		}
		var doc map[string]any
		if err := json.Unmarshal(raw, &doc); err != nil || doc == nil {
			return
		}
		doc["ATime"] = nowStr
		out, err := json.Marshal(doc)
		if err != nil {
			return
		}
		if err := os.WriteFile(p, out, 0o600); err == nil {
			_ = os.Chtimes(p, now, now)
		}
	}
	if !info.IsDir() {
		updateOne(metaTarget)
		return
	}
	_ = filepath.WalkDir(metaTarget, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		updateOne(p)
		return nil
	})
}

func removeTreeCountingBytes(target string) (int, int64) {
	info, err := os.Lstat(target)
	if err != nil {
		return 0, 0
	}
	if !info.IsDir() {
		size := info.Size()
		if err := os.Remove(target); err == nil {
			return 1, size
		}
		return 0, 0
	}

	files := 0
	var freed int64
	_ = filepath.WalkDir(target, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		fi, err := d.Info()
		size := int64(0)
		if err == nil {
			size = fi.Size()
		}
		if err := os.Remove(p); err == nil {
			files++
			freed += size
		}
		return nil
	})
	_ = os.RemoveAll(target)
	return files, freed
}

func cleanLocalPath(p string) string {
	p = strings.TrimSpace(strings.Trim(p, `"`))
	if p == "" {
		return ""
	}
	return filepath.Clean(p)
}

func normalizeOfflinePath(p string) string {
	p = strings.ReplaceAll(strings.TrimSpace(p), `\`, "/")
	p = strings.TrimRight(p, "/")
	if runtime.GOOS == "windows" {
		p = strings.ToLower(p)
	}
	return p
}

func normalizeMountRoot(mp string) string {
	mp = strings.ReplaceAll(strings.TrimSpace(mp), `\`, "/")
	mp = strings.TrimRight(mp, "/")
	if runtime.GOOS == "windows" {
		mp = strings.ToLower(mp)
	}
	return mp
}

func relativeToMount(normPath, normMountRoot string) (string, bool) {
	if normPath == normMountRoot {
		return "", true
	}
	prefix := normMountRoot + "/"
	if strings.HasPrefix(normPath, prefix) {
		return strings.TrimPrefix(normPath, prefix), true
	}
	return "", false
}

func isPathUnder(childPath, parentPath string) bool {
	if parentPath == "" {
		return false
	}
	return strings.HasPrefix(childPath, parentPath+"/")
}

func displayBaseName(p string) string {
	cleaned := strings.TrimRight(p, `\/`)
	base := filepath.Base(cleaned)
	if base == "" || base == "." || base == string(filepath.Separator) {
		return p
	}
	return base
}

type winfspPauseKeeper struct {
	mu     sync.Mutex
	cancel context.CancelFunc
}

func newWinFspPauseKeeper() *winfspPauseKeeper {
	return &winfspPauseKeeper{}
}

func (k *winfspPauseKeeper) start(c *child) {
	if k == nil || c == nil {
		return
	}
	k.mu.Lock()
	if k.cancel != nil {
		k.cancel()
	}
	ctx, cancel := context.WithCancel(context.Background())
	k.cancel = cancel
	k.mu.Unlock()

	go func() {
		ticker := time.NewTicker(600 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				u := c.Unit()
				if u == nil || u.Process() == nil {
					return
				}
				qctx, qcancel := context.WithTimeout(ctx, 1500*time.Millisecond)
				_ = holdWinFspQueue(qctx, u.RC())
				qcancel()
			}
		}
	}()
}

func (k *winfspPauseKeeper) stop() {
	if k == nil {
		return
	}
	k.mu.Lock()
	if k.cancel != nil {
		k.cancel()
		k.cancel = nil
	}
	k.mu.Unlock()
}

func holdWinFspQueue(ctx context.Context, rcClient *children.RC) error {
	queue, err := rcClient.VFSQueue(ctx)
	if err != nil {
		return err
	}
	for _, q := range queue {
		if q.Uploading || q.Expiry >= 3600 {
			continue
		}
		_, _ = rcClient.Call(ctx, "vfs/queue-set-expiry", rc.Params{
			"id":     int64(q.ID),
			"expiry": 8640000.0,
		})
	}
	return nil
}

// winfspPause pauses or resumes background VFS write-back uploads on a running
// WinFsp mount without unmounting it. While paused, a background keeper holds
// every queued write-back item in the local VFS cache (via vfs/queue-set-expiry)
// so newly saved/modified files do not upload until resumed.
func winfspPause(ctx context.Context, c *child, paused bool) error {
	u := c.Unit()
	if u == nil || u.Process() == nil {
		return errors.New("Tiến trình ổ đĩa WinFsp chưa sẵn sàng.")
	}
	rcClient := u.RC()

	if paused {
		if err := holdWinFspQueue(ctx, rcClient); err != nil {
			return fmt.Errorf("Không thể tạm dừng đồng bộ WinFsp: %w", err)
		}
		if c.Own.pauseKeeper != nil {
			c.Own.pauseKeeper.start(c)
		}
		return nil
	}

	if c.Own.pauseKeeper != nil {
		c.Own.pauseKeeper.stop()
	}
	if queue, err := rcClient.VFSQueue(ctx); err == nil {
		for _, q := range queue {
			if q.Uploading {
				continue
			}
			_, _ = rcClient.Call(ctx, "vfs/queue-set-expiry", rc.Params{
				"id":     int64(q.ID),
				"expiry": 1.0,
			})
		}
	}
	return nil
}
