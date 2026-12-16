package mounts

import (
	"context"
	"encoding/json"
	"fmt"
	iofs "io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	rclonefs "github.com/rclone/rclone/fs"
	"github.com/rclone/rclone/fs/rc"

	"github.com/rclone/rclone-ui/core/operations"
)

const (
	offlineQuotaMinBuffer = 512 * 1024 * 1024 // 512 MiB safety buffer
	offlineQuotaRCTimeout = 5 * time.Second
)

func parseCacheSizeText(s string) int64 {
	s = strings.TrimSpace(s)
	if s == "" || strings.EqualFold(s, "off") {
		return 0
	}
	var sz rclonefs.SizeSuffix
	if err := sz.Set(s); err == nil && int64(sz) > 0 {
		return int64(sz)
	}
	return 0
}

// parseVFSCacheMaxSizeFlags reads the resolved --vfs-cache-max-size flag from a
// mount's command line.
func parseVFSCacheMaxSizeFlags(args []string) int64 {
	for i, arg := range args {
		if v, ok := strings.CutPrefix(arg, "--vfs-cache-max-size="); ok {
			return parseCacheSizeText(v)
		}
		if arg == "--vfs-cache-max-size" && i+1 < len(args) {
			return parseCacheSizeText(args[i+1])
		}
	}
	return 0
}

// parseVFSCacheMaxSize extracts the configured vfs_cache_max_size in bytes from
// MountArgs. Returns 0 when unlimited ("off" / empty / <= 0).
func parseVFSCacheMaxSize(args operations.MountArgs) int64 {
	if args.Options.VFS == nil {
		return 0
	}
	raw, ok := args.Options.VFS["vfs_cache_max_size"]
	if !ok || len(raw) == 0 {
		return 0
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return parseCacheSizeText(s)
	}
	var n int64
	if err := json.Unmarshal(raw, &n); err == nil && n > 0 {
		return n
	}
	return 0
}

// estimatePathBytes sums file sizes under path using stat metadata only (no file reads).
func estimatePathBytes(target string, info os.FileInfo) int64 {
	if info == nil {
		var err error
		info, err = os.Stat(target)
		if err != nil {
			return 0
		}
	}
	if !info.IsDir() {
		if info.Size() > 0 {
			return info.Size()
		}
		return 0
	}
	var total int64
	_ = filepath.WalkDir(target, func(_ string, d iofs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		if fi, err := d.Info(); err == nil && fi.Size() > 0 {
			total += fi.Size()
		}
		return nil
	})
	return total
}

func offlineHeadroom(pinnedBytes int64) int64 {
	if pinnedBytes <= 0 {
		return 0
	}
	buf := pinnedBytes / 20 // +5% buffer
	if buf < offlineQuotaMinBuffer {
		buf = offlineQuotaMinBuffer
	}
	return pinnedBytes + buf
}

// pinnedBytesForMount returns the total bytes required by all offline-pinned paths
// belonging to the given mount. It considers recorded pin.Bytes, on-disk VFS cache
// size, and live stat size (when mounted) so pins with Bytes==0 (e.g. interrupted
// downloads) are still fully accounted for.
func (s *Service) pinnedBytesForMount(cacheDir, source, mountPoint string, includeLiveStat bool) int64 {
	if s.offline == nil {
		return 0
	}
	pins := s.offline.list()
	if len(pins) == 0 {
		return 0
	}
	srcNorm := normalizeSourceKey(source)
	mpNorm := normalizeMountRoot(mountPoint)
	var total int64
	for _, pin := range pins {
		pinSrc := normalizeSourceKey(pin.Source)
		matched := pinSrc != "" && pinSrc == srcNorm
		rel := pin.RelPath
		if !matched && mpNorm != "" {
			if r, ok := matchMountRoot(pin.Path, mountPoint); ok {
				matched = true
				if rel == "" {
					rel = r
				}
			}
		}
		if !matched {
			continue
		}
		sz := pin.Bytes
		if cacheDir != "" {
			if vfsTarget, _ := vfsCacheTargets(cacheDir, source, rel); vfsTarget != "" {
				if diskSz := estimatePathBytes(vfsTarget, nil); diskSz > sz {
					sz = diskSz
				}
			}
		}
		// Actively downloading pins report progress as they stream; never walk
		// their full tree here or it would block/repeat the download's own scan.
		if includeLiveStat && pin.State != "downloading" && pin.Path != "" && sz == 0 {
			if liveSz := estimatePathBytes(pin.Path, nil); liveSz > sz {
				sz = liveSz
			}
		}
		if sz > 0 {
			total += sz
		}
	}
	return total
}

// adjustMountForOfflinePins adds offline-pinned headroom on top of the configured
// --vfs-cache-max-size so online files keep their full configured quota while
// offline-pinned files are never evicted by rclone's cache-size cleaner.
func (s *Service) adjustMountForOfflinePins(m operations.Mount, args operations.MountArgs, mountPoint string) operations.Mount {
	// Prefer the resolved command line: the shared cache settings from Settings may
	// supply vfs_cache_max_size without the mount's own args naming it.
	configured := parseVFSCacheMaxSizeFlags(m.Args)
	if configured <= 0 {
		configured = parseVFSCacheMaxSize(args)
	}
	if configured <= 0 {
		return m
	}
	pinned := s.pinnedBytesForMount(m.CacheDir, args.Source, mountPoint, false)
	if pinned <= 0 {
		return m
	}
	effective := configured + offlineHeadroom(pinned)
	m.Args = replaceCacheMaxSizeArg(m.Args, effective)
	if s.log != nil {
		s.log.Info("expanded vfs_cache_max_size for offline pins on startup",
			"source", args.Source,
			"configured_bytes", configured,
			"pinned_bytes", pinned,
			"effective_bytes", effective,
		)
	}
	return m
}

func replaceCacheMaxSizeArg(args []string, effectiveBytes int64) []string {
	out := slices.Clone(args)
	// rclone reads a bare number as KiB, so the "b" suffix is required for bytes.
	flagVal := fmt.Sprintf("--vfs-cache-max-size=%db", effectiveBytes)
	for i, a := range out {
		if strings.HasPrefix(a, "--vfs-cache-max-size=") {
			out[i] = flagVal
			return out
		}
	}
	return append(out, flagVal)
}

// syncOfflineCacheMaxSize updates the running WinFsp mount's live vfs.CacheMaxSize
// via rclone RC options/set so newly pinned folders immediately receive headroom
// above the user's configured online cache limit.
func (s *Service) syncOfflineCacheMaxSize(ctx context.Context, c *child, extraBytes int64) {
	if c == nil {
		return
	}
	_, own := s.reg.View(c)
	if own.cloudFiles {
		return
	}
	configured := own.cacheMaxSize
	if configured <= 0 {
		return
	}
	u := c.Unit()
	if u == nil || u.Process() == nil {
		return
	}
	pinned := s.pinnedBytesForMount(own.folder, c.Source, own.mountPoint, true)
	if extraBytes > 0 && pinned < extraBytes {
		pinned = extraBytes
	}
	effective := configured
	if pinned > 0 {
		effective = configured + offlineHeadroom(pinned)
	}
	qctx, cancel := context.WithTimeout(ctx, offlineQuotaRCTimeout)
	defer cancel()
	_, err := u.RC().Call(qctx, "options/set", rc.Params{
		"vfs": rc.Params{
			"CacheMaxSize": effective,
		},
	})
	if err != nil && s.log != nil {
		s.log.Warn("could not update live vfs.CacheMaxSize for offline pins",
			"source", c.Source, "effective_bytes", effective, "error", err)
	}
}
