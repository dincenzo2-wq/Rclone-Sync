package mounts

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/rclone/rclone/fs/cache"

	"github.com/rclone/rclone-ui/core/rclone"
)

const (
	dirtyGuardTimeout = 8 * time.Second
	dirtyModTimeSlack = 2 * time.Second
)

type dirtyMetaEntry struct {
	relPath  string
	metaPath string
	dataPath string
	modTime  time.Time
}

// guardStaleDirtyCacheBeforeMount scans rclone's vfsMeta directory for any leftover
// Dirty:true files before starting a WinFsp mount. By default, rclone's VFS reload
// blindly uploads any local Dirty cache file even if another computer uploaded a newer
// version to the cloud in the meantime. If the cloud version is strictly newer than the
// local dirty ModTime, we back up the stale local copy under <cacheDir>/conflicts and
// remove the stale cache+meta so rclone fetches the latest version from the cloud.
func (s *Service) guardStaleDirtyCacheBeforeMount(ctx context.Context, cacheDir, source string) int {
	if cacheDir == "" || source == "" {
		return 0
	}
	vfsRoot, metaRoot := vfsCacheTargets(cacheDir, source, "")
	if metaRoot == "" {
		return 0
	}
	dirty := findDirtyMetaEntries(vfsRoot, metaRoot)
	if len(dirty) == 0 {
		return 0
	}

	qctx, cancel := context.WithTimeout(ctx, dirtyGuardTimeout)
	defer cancel()

	remoteModTime := func(rel string) (time.Time, bool) {
		var mt time.Time
		var ok bool
		_, err := rclone.Run(qctx, rclone.CallOpts{}, func(ctx context.Context) error {
			f, err := cache.Get(ctx, source)
			if err != nil {
				return err
			}
			obj, err := f.NewObject(ctx, rel)
			if err != nil {
				return err
			}
			mt = obj.ModTime(ctx)
			ok = !mt.IsZero()
			return nil
		})
		if err != nil {
			return time.Time{}, false
		}
		return mt, ok
	}

	resolved := resolveStaleDirtyEntries(cacheDir, dirty, remoteModTime, s.o.Now())
	for _, r := range resolved {
		if s.log != nil {
			s.log.Warn("skipped stale dirty VFS cache file because cloud has a newer version",
				"source", source,
				"path", r.entry.relPath,
				"local_mod_time", r.entry.modTime.UTC().Format(time.RFC3339),
				"remote_mod_time", r.remoteModTime.UTC().Format(time.RFC3339),
				"backup", r.backupPath,
			)
		}
	}
	return len(dirty) - len(resolved)
}

type staleResolved struct {
	entry         dirtyMetaEntry
	remoteModTime time.Time
	backupPath    string
}

func findDirtyMetaEntries(vfsRoot, metaRoot string) []dirtyMetaEntry {
	info, err := os.Stat(metaRoot)
	if err != nil || !info.IsDir() {
		return nil
	}
	var out []dirtyMetaEntry
	_ = filepath.WalkDir(metaRoot, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		raw, err := os.ReadFile(p)
		if err != nil || !bytes.Contains(raw, []byte(`"Dirty"`)) {
			return nil
		}
		var doc struct {
			Dirty   bool      `json:"Dirty"`
			ModTime time.Time `json:"ModTime"`
		}
		if err := json.Unmarshal(raw, &doc); err != nil || !doc.Dirty || doc.ModTime.IsZero() {
			return nil
		}
		rel, err := filepath.Rel(metaRoot, p)
		if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
			return nil
		}
		dataPath := ""
		if vfsRoot != "" {
			dataPath = filepath.Join(vfsRoot, rel)
		}
		out = append(out, dirtyMetaEntry{
			relPath:  filepath.ToSlash(rel),
			metaPath: p,
			dataPath: dataPath,
			modTime:  doc.ModTime,
		})
		return nil
	})
	return out
}

func resolveStaleDirtyEntries(
	cacheDir string,
	dirty []dirtyMetaEntry,
	remoteModTime func(rel string) (time.Time, bool),
	now time.Time,
) []staleResolved {
	var resolved []staleResolved
	for _, entry := range dirty {
		rmt, ok := remoteModTime(entry.relPath)
		if !ok {
			continue
		}
		if !rmt.After(entry.modTime.Add(dirtyModTimeSlack)) {
			// Local dirty file is newer than or equal to cloud -> let rclone upload it.
			continue
		}
		backup := backupStaleDirtyFile(cacheDir, entry.dataPath, entry.relPath, now)
		_ = os.Remove(entry.metaPath)
		if entry.dataPath != "" {
			_ = os.Remove(entry.dataPath)
		}
		resolved = append(resolved, staleResolved{
			entry:         entry,
			remoteModTime: rmt,
			backupPath:    backup,
		})
	}
	return resolved
}

func backupStaleDirtyFile(cacheDir, dataPath, relPath string, now time.Time) string {
	if dataPath == "" {
		return ""
	}
	src, err := os.Open(dataPath)
	if err != nil {
		return ""
	}
	defer func() { _ = src.Close() }()

	conflictDir := filepath.Join(cacheDir, "conflicts")
	if err := os.MkdirAll(conflictDir, 0o700); err != nil {
		return ""
	}
	base := filepath.Base(filepath.FromSlash(relPath))
	if base == "" || base == "." {
		base = "file"
	}
	dstPath := filepath.Join(conflictDir, now.UTC().Format("20060102-150405")+"-"+base)
	dst, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return ""
	}
	defer func() { _ = dst.Close() }()
	if _, err := io.Copy(dst, src); err != nil {
		return ""
	}
	return dstPath
}
