package mounts

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	iofs "io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/rclone/rclone-ui/core/errs"
	"github.com/rclone/rclone-ui/core/operations"
	"github.com/rclone/rclone-ui/core/settings"
)

// sharedCacheItems are the folders rclone keeps inside its --cache-dir. Other files a user may
// have in the same folder are left alone.
var sharedCacheItems = []string{"vfs", "vfsMeta", "conflicts"}

// cacheCopyMargin is kept free on the destination drive besides the size of the files being
// copied, so a full disk doesn't stop the app or rclone.
const cacheCopyMargin = 64 << 20

type restartMount struct {
	id        string
	oldArgs   operations.MountArgs
	newArgs   operations.MountArgs
	automount bool
}

type movedCacheItem struct {
	name   string
	copied bool
}

type cacheMove struct {
	s      *Service
	oldDir string
	newDir string

	sourceNames []string
	items       []movedCacheItem
	pending     []restartMount
	stopped     []restartMount
	createdDest bool
	emptyDest   map[string]bool
	removedDest []string

	automountsChanged bool
	releaseOnce       sync.Once
}

// PrepareCacheDirChange prepares moving the shared mount cache folder from oldDir to newDir.
// It validates the destination, stops the mounts that use the old folder, and moves the cache
// folders. The settings service calls ApplyTx, Commit or Rollback to finish the change.
func (s *Service) PrepareCacheDirChange(ctx context.Context, oldDir, newDir string) (*settings.CacheDirChange, error) {
	oldRaw, newRaw := strings.TrimSpace(oldDir), strings.TrimSpace(newDir)
	if oldRaw == "" {
		// No shared folder existed before, so there is no cache to move.
		return nil, nil
	}
	oldPath := filepath.Clean(oldRaw)
	newPath := ""
	if newRaw != "" {
		newPath = filepath.Clean(newRaw)
		if samePath(oldPath, newPath, s.o.goos) {
			// Same folder with different spelling; nothing to move.
			return nil, nil
		}
	}

	s.migrateMu.Lock()
	s.migrating.Store(true)
	m := &cacheMove{s: s, oldDir: oldPath, newDir: newPath}
	release := func() {
		m.releaseOnce.Do(func() {
			s.migrating.Store(false)
			s.migrateMu.Unlock()
		})
	}

	if newPath != "" {
		if err := m.prepareDestination(ctx); err != nil {
			m.removeCreatedDest()
			release()
			return nil, err
		}
	}

	m.collectAffected()
	if err := m.stopMounts(ctx); err != nil {
		m.restartStopped(context.WithoutCancel(ctx), false)
		m.removeCreatedDest()
		release()
		m.s.triggerOfflineRefresh()
		return nil, err
	}

	if err := m.moveFiles(ctx); err != nil {
		m.rollbackFiles()
		m.restartStopped(context.WithoutCancel(ctx), false)
		release()
		m.s.triggerOfflineRefresh()
		return nil, err
	}

	return &settings.CacheDirChange{
		ApplyTx: m.applyTx,
		Commit: func(ctx context.Context) {
			m.finishCopied()
			m.restartStopped(ctx, true)
			if m.automountsChanged {
				m.s.automountsChanged()
			}
			release()
			m.s.triggerOfflineRefresh()
		},
		Rollback: func(ctx context.Context) {
			m.rollbackFiles()
			m.restartStopped(ctx, false)
			release()
			m.s.triggerOfflineRefresh()
		},
	}, nil
}

func (m *cacheMove) prepareDestination(ctx context.Context) error {
	if m.newDir == "" {
		return nil
	}
	if !filepath.IsAbs(m.newDir) {
		return errs.Field("mounts.cache_dir", "The new cache folder must be a full path.")
	}
	if filepath.Dir(m.newDir) == m.newDir {
		return errs.Field("mounts.cache_dir", "The cache folder cannot be the root of a drive.")
	}
	if inside(m.newDir, m.oldDir, m.s.o.goos) || inside(m.oldDir, m.newDir, m.s.o.goos) {
		return errs.Field("mounts.cache_dir", "The new cache folder cannot be inside the old cache folder, or contain it.")
	}

	for _, name := range sharedCacheItems {
		info, err := os.Lstat(filepath.Join(m.oldDir, name))
		switch {
		case errors.Is(err, iofs.ErrNotExist):
			continue
		case err != nil:
			return errs.Field("mounts.cache_dir", "Could not read the old cache folder: %v", err)
		case !info.IsDir():
			continue
		}
		m.sourceNames = append(m.sourceNames, name)
	}

	info, err := os.Stat(m.newDir)
	switch {
	case errors.Is(err, iofs.ErrNotExist):
		if err := os.MkdirAll(m.newDir, 0o700); err != nil {
			return errs.Field("mounts.cache_dir", "Could not create the new cache folder: %v", err)
		}
		m.createdDest = true
	case err != nil:
		return errs.Field("mounts.cache_dir", "Could not read the new cache folder: %v", err)
	case !info.IsDir():
		return errs.Field("mounts.cache_dir", "The new cache folder is not a folder.")
	}

	for _, name := range m.sourceNames {
		dst := filepath.Join(m.newDir, name)
		di, err := os.Lstat(dst)
		switch {
		case errors.Is(err, iofs.ErrNotExist):
			continue
		case err != nil:
			return errs.Field("mounts.cache_dir", "Could not read the new cache folder: %v", err)
		case !di.IsDir():
			return errs.Field("mounts.cache_dir", "The new cache folder already has cache data (%s). Choose an empty folder, or remove that data first.", dst)
		}
		entries, err := os.ReadDir(dst)
		if err != nil {
			return errs.Field("mounts.cache_dir", "Could not read the new cache folder: %v", err)
		}
		if len(entries) > 0 {
			return errs.Field("mounts.cache_dir", "The new cache folder already has cache data (%s). Choose an empty folder, or remove that data first.", dst)
		}
		if m.emptyDest == nil {
			m.emptyDest = map[string]bool{}
		}
		m.emptyDest[name] = true
	}

	f, err := os.CreateTemp(m.newDir, ".z-cloud-cache-check-*")
	if err != nil {
		return errs.Field("mounts.cache_dir", "Could not write to the new cache folder: %v", err)
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)

	if len(m.sourceNames) > 0 && !sameFilesystem(m.oldDir, m.newDir) {
		var need int64
		for _, n := range m.sourceNames {
			stats, err := cacheTreeStats(ctx, filepath.Join(m.oldDir, n))
			if err != nil {
				return errs.Field("mounts.cache_dir", "Could not read the old cache folder: %v", err)
			}
			need += stats.bytes
		}
		free, ok, err := diskFree(m.newDir)
		if err == nil && ok && free < need+cacheCopyMargin {
			return errs.Field("mounts.cache_dir", "The new cache folder is on another drive and does not have enough free space: %s needed, %s free.", humanBytes(need), humanBytes(free))
		}
	}
	return nil
}

// collectAffected records the running mounts that use the old shared folder and works out the
// arguments to restart them with on the new folder.
func (m *cacheMove) collectAffected() {
	for _, c := range m.s.reg.All() {
		if c.Own.cloudFiles || c.Unit() == nil || !samePath(c.Own.folder, m.oldDir, m.s.o.goos) {
			continue
		}
		oldArgs := c.Own.args
		newArgs := c.Own.args
		if custom := strings.TrimSpace(newArgs.Options.CacheDir); custom != "" &&
			samePath(filepath.Clean(custom), m.oldDir, m.s.o.goos) {
			// This mount carried its own copy of the shared folder. Clear it so it follows the
			// new shared folder, or falls back to a folder per drive when the shared folder is
			// turned off.
			newArgs.Options.CacheDir = ""
		}
		m.pending = append(m.pending, restartMount{
			id: c.ID, oldArgs: oldArgs, newArgs: newArgs, automount: c.Own.automount,
		})
	}
}

func (m *cacheMove) stopMounts(ctx context.Context) error {
	for _, r := range m.pending {
		if err := ctx.Err(); err != nil {
			return errs.Field("mounts.cache_dir", "Could not stop a mount to move its cache: %v", err)
		}
		err := m.s.Stop(ctx, r.id)
		switch {
		case err == nil:
			m.stopped = append(m.stopped, r)
		case errors.Is(err, ErrNotFound):
			// The mount was already stopped, or another stop is still finishing. Wait until it
			// has left the registry so nothing is still writing to the old cache folder.
			if err := m.waitGone(ctx, r.id); err != nil {
				return errs.Field("mounts.cache_dir", "Could not stop a mount to move its cache: %v", err)
			}
		default:
			return errs.Field("mounts.cache_dir", "Could not stop a mount to move its cache: %v", err)
		}
	}
	m.pending = nil
	return nil
}

func (m *cacheMove) waitGone(ctx context.Context, id string) error {
	waitCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	for {
		found := false
		for _, c := range m.s.reg.All() {
			if c.ID == id && c.Unit() != nil {
				found = true
				break
			}
		}
		if !found {
			return nil
		}
		select {
		case <-waitCtx.Done():
			return waitCtx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func (m *cacheMove) restartStopped(ctx context.Context, useNew bool) {
	stopped := m.stopped
	m.stopped = nil
	for _, r := range stopped {
		args := r.oldArgs
		if useNew {
			args = r.newArgs
		}
		if _, err := m.s.startLocked(ctx, args, startOpts{automount: r.automount}); err != nil {
			m.s.log.ErrorContext(ctx, "could not restart a mount after moving the cache folder",
				"source", args.Source, "error", err)
		}
	}
}

func (m *cacheMove) moveFiles(ctx context.Context) error {
	if m.newDir == "" {
		return nil
	}
	for _, name := range m.sourceNames {
		if err := ctx.Err(); err != nil {
			return errs.Field("mounts.cache_dir", "Could not move the cache folder: %v", err)
		}
		src := filepath.Join(m.oldDir, name)
		dst := filepath.Join(m.newDir, name)
		if _, err := os.Lstat(dst); err == nil {
			// Only an empty folder that was already checked before stopping the mounts may be
			// replaced. Anything else means something wrote to the destination in between.
			if !m.emptyDest[name] {
				return errs.Field("mounts.cache_dir", "The new cache folder already has cache data (%s). Choose an empty folder, or remove that data first.", dst)
			}
			entries, rerr := os.ReadDir(dst)
			if rerr != nil {
				return errs.Field("mounts.cache_dir", "Could not read the new cache folder: %v", rerr)
			}
			if len(entries) > 0 {
				return errs.Field("mounts.cache_dir", "The new cache folder already has cache data (%s). Choose an empty folder, or remove that data first.", dst)
			}
			if err := os.Remove(dst); err != nil {
				return errs.Field("mounts.cache_dir", "Could not prepare the new cache folder: %v", err)
			}
			m.removedDest = append(m.removedDest, name)
		} else if !errors.Is(err, iofs.ErrNotExist) {
			return errs.Field("mounts.cache_dir", "Could not read the new cache folder: %v", err)
		}
		if err := os.Rename(src, dst); err == nil {
			m.items = append(m.items, movedCacheItem{name: name})
			continue
		}
		if _, err := os.Lstat(dst); err == nil {
			return errs.Field("mounts.cache_dir", "The new cache folder already has cache data (%s). Choose an empty folder, or remove that data first.", dst)
		} else if !errors.Is(err, iofs.ErrNotExist) {
			return errs.Field("mounts.cache_dir", "Could not read the new cache folder: %v", err)
		}
		if err := copyCacheTree(ctx, src, dst); err != nil {
			_ = os.RemoveAll(dst)
			return errs.Field("mounts.cache_dir", "Could not move the cache data from %s to %s: %v", src, dst, err)
		}
		if err := verifyCacheCopy(ctx, src, dst); err != nil {
			_ = os.RemoveAll(dst)
			return errs.Field("mounts.cache_dir", "Could not verify the moved cache data in %s: %v", dst, err)
		}
		m.items = append(m.items, movedCacheItem{name: name, copied: true})
	}
	return nil
}

func (m *cacheMove) finishCopied() {
	if m.newDir == "" {
		return
	}
	for _, it := range m.items {
		if !it.copied {
			continue
		}
		src := filepath.Join(m.oldDir, it.name)
		if err := os.RemoveAll(src); err != nil {
			m.s.log.WarnContext(context.Background(), "could not remove the old cache folder after moving it",
				"folder", src, "error", err)
		}
	}
}

func (m *cacheMove) rollbackFiles() {
	if m.newDir == "" {
		m.items = nil
		return
	}
	ctx := context.Background()
	for i := len(m.items) - 1; i >= 0; i-- {
		it := m.items[i]
		src := filepath.Join(m.oldDir, it.name)
		dst := filepath.Join(m.newDir, it.name)
		if it.copied {
			if err := os.RemoveAll(dst); err != nil {
				m.s.log.ErrorContext(ctx, "could not remove the copied cache folder while undoing the move",
					"folder", dst, "error", err)
			}
			continue
		}
		if err := os.Rename(dst, src); err != nil {
			if cerr := copyCacheTree(ctx, dst, src); cerr == nil {
				_ = os.RemoveAll(dst)
				continue
			}
			m.s.log.ErrorContext(ctx, "could not move the cache folder back after the settings change failed",
				"from", dst, "to", src, "error", err)
		}
	}
	for _, name := range m.removedDest {
		dst := filepath.Join(m.newDir, name)
		if _, err := os.Lstat(dst); errors.Is(err, iofs.ErrNotExist) {
			if err := os.MkdirAll(dst, 0o700); err != nil {
				m.s.log.ErrorContext(ctx, "could not restore an empty destination cache folder while undoing the move",
					"folder", dst, "error", err)
			}
		}
	}
	m.removedDest = nil
	m.items = nil
	m.removeCreatedDest()
}

func (m *cacheMove) removeCreatedDest() {
	if !m.createdDest || m.newDir == "" {
		return
	}
	_ = os.Remove(m.newDir)
	m.createdDest = false
}

func (m *cacheMove) applyTx(ctx context.Context, tx *sql.Tx) error {
	if m.oldDir == "" {
		return nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, options FROM automounts`)
	if err != nil {
		return err
	}
	type entry struct {
		id  string
		raw string
	}
	var all []entry
	for rows.Next() {
		var e entry
		var raw sql.NullString
		if err := rows.Scan(&e.id, &raw); err != nil {
			_ = rows.Close()
			return err
		}
		e.raw = raw.String
		all = append(all, e)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}

	for _, e := range all {
		if strings.TrimSpace(e.raw) == "" || strings.TrimSpace(e.raw) == "null" {
			continue
		}
		var obj map[string]json.RawMessage
		if err := json.Unmarshal([]byte(e.raw), &obj); err != nil {
			return fmt.Errorf("the automount %s: %w", e.id, err)
		}
		var cacheDir string
		if raw, ok := obj["cacheDir"]; ok {
			_ = json.Unmarshal(raw, &cacheDir)
		}
		if strings.TrimSpace(cacheDir) == "" || !samePath(filepath.Clean(strings.TrimSpace(cacheDir)), m.oldDir, m.s.o.goos) {
			continue
		}
		delete(obj, "cacheDir")
		if obj == nil {
			obj = map[string]json.RawMessage{}
		}
		raw, err := json.Marshal(obj)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE automounts SET options = ? WHERE id = ?`, string(raw), e.id); err != nil {
			return err
		}
		m.automountsChanged = true
	}
	return nil
}

type treeStats struct {
	files int64
	bytes int64
}

func cacheTreeStats(ctx context.Context, root string) (treeStats, error) {
	var out treeStats
	err := filepath.WalkDir(root, func(path string, d iofs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		out.files++
		out.bytes += info.Size()
		return nil
	})
	return out, err
}

func copyCacheTree(ctx context.Context, src, dst string) error {
	return filepath.WalkDir(src, func(path string, d iofs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		info, err := d.Info()
		if err != nil {
			return err
		}
		if d.IsDir() {
			if rel == "." {
				return os.MkdirAll(dst, info.Mode().Perm())
			}
			return os.MkdirAll(target, info.Mode().Perm())
		}
		if !info.Mode().IsRegular() {
			// rclone's cache holds only folders and regular files.
			return fmt.Errorf("unexpected file %s", path)
		}
		return copyCacheFile(ctx, path, target, info)
	})
}

func copyCacheFile(ctx context.Context, src, dst string, info iofs.FileInfo) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode().Perm())
	if err != nil {
		return err
	}
	buf := make([]byte, 1<<20)
	_, err = copyWithContext(ctx, out, in, buf)
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(dst)
		return err
	}
	if !info.ModTime().IsZero() {
		if err := os.Chtimes(dst, info.ModTime(), info.ModTime()); err != nil {
			return err
		}
	}
	return nil
}

func copyWithContext(ctx context.Context, dst io.Writer, src io.Reader, buf []byte) (int64, error) {
	var written int64
	for {
		if err := ctx.Err(); err != nil {
			return written, err
		}
		nr, rerr := src.Read(buf)
		if nr > 0 {
			nw, werr := dst.Write(buf[:nr])
			written += int64(nw)
			if werr != nil {
				return written, werr
			}
			if nw != nr {
				return written, io.ErrShortWrite
			}
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				return written, nil
			}
			return written, rerr
		}
	}
}

type cacheFileStat struct {
	size  int64
	mtime time.Time
}

func cacheTreeFiles(ctx context.Context, root string) (map[string]cacheFileStat, error) {
	out := map[string]cacheFileStat{}
	err := filepath.WalkDir(root, func(path string, d iofs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		if !d.Type().IsRegular() {
			return fmt.Errorf("unexpected file %s", path)
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		out[rel] = cacheFileStat{size: info.Size(), mtime: info.ModTime()}
		return nil
	})
	return out, err
}

func verifyCacheCopy(ctx context.Context, src, dst string) error {
	want, err := cacheTreeFiles(ctx, src)
	if err != nil {
		return err
	}
	got, err := cacheTreeFiles(ctx, dst)
	if err != nil {
		return err
	}
	if len(got) != len(want) {
		return fmt.Errorf("copied %d files, want %d", len(got), len(want))
	}
	for rel, w := range want {
		g, ok := got[rel]
		if !ok {
			return fmt.Errorf("%s was not copied", rel)
		}
		if g.size != w.size {
			return fmt.Errorf("%s is %d bytes, want %d", rel, g.size, w.size)
		}
		if diff := g.mtime.Sub(w.mtime); diff < -2*time.Second || diff > 2*time.Second {
			return fmt.Errorf("%s has a different modification time", rel)
		}
	}
	return nil
}

func humanBytes(n int64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for v := n / unit; v >= unit; v /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %ciB", float64(n)/float64(div), "KMGTPE"[exp])
}
