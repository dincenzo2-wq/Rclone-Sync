package operations

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"strings"

	"github.com/rclone/rclone-ui/core/catalog"
	"github.com/rclone/rclone-ui/core/errs"
	"github.com/rclone/rclone-ui/core/location"
)

type MountEnv struct {
	OS        string
	Exe       string
	CacheRoot string
	// Cache holds the defaults that every mount starts from. They are used only where the
	// mount's own options leave a value unset.
	Cache MountCache
	// The config file is part of the cache folder's name, because rclone keys a cache by the
	// remote's name alone. Two config files may each have a gdrive remote, and without this, one
	// account's queued uploads could go to the other.
	Config  string
	NFSPort int
}

// MountCache is the shared cache of every mount: the folder, plus the VFS cache options that
// decide what it keeps. An empty field leaves rclone's default in place.
type MountCache struct {
	Dir     string
	Mode    string
	MaxSize string
	MaxAge  string
}

// withCacheDefaults starts a mount from the shared cache: the VFS cache options that the mount
// didn't set itself. They are set before the app's own defaults, so a shared value wins over them.
func withCacheDefaults(g Groups, c MountCache) Groups {
	if c.Mode == "" && c.MaxSize == "" && c.MaxAge == "" {
		return g
	}
	out := g.clone()
	named := map[string]bool{}
	for _, group := range out.Named() {
		for key := range group {
			named[catalog.NormalizeOptionName(key)] = true
		}
	}
	for name, value := range map[string]string{
		"vfs_cache_mode":     c.Mode,
		"vfs_cache_max_size": c.MaxSize,
		"vfs_cache_max_age":  c.MaxAge,
	} {
		if value == "" || named[name] {
			continue
		}
		group := out.named(GroupVFS)
		if group == nil {
			group = catalog.Group{}
			out.set(GroupVFS, group)
		}
		raw, err := json.Marshal(value)
		if err != nil {
			continue
		}
		group[name] = raw
	}
	return out
}

const PlaceholderNFSPort = 1

const MountPointArg = 2

type Mount struct {
	Args       []string
	Source     string
	MountPoint string
	CacheDir   string
	Flags      []string
	CloudFiles bool
	own        []blockGroup
	groups     Groups
}

func MountCommand(a MountArgs, env MountEnv) (Mount, error) {
	a.Options = withCacheDefaults(a.Options, env.Cache)
	a.Options = withDefaults(OperationMount, a.Options)
	windows := env.OS == "windows"
	if a.Source == "" || a.Destination == "" {
		return Mount{}, errs.New("Destination and source are required")
	}
	if err := location.Refusal(a.Source); err != nil {
		return Mount{}, err
	}
	wildcard := windows && a.Destination == "*"
	mountPoint, drive := "*", false
	if !wildcard {
		var err error
		if mountPoint, drive, err = mountPointOf(a.Destination); err != nil {
			return Mount{}, err
		}
	}
	remotes, err := a.Options.remotes()
	if err != nil {
		return Mount{}, err
	}
	src := split(a.Source)
	source, err := fsString(src, src.Dir(), remotes[src.Name])
	if err != nil {
		return Mount{}, err
	}
	mountOptions, err := decodeGroup(GroupMount, a.Options.Mount)
	if err != nil {
		return Mount{}, err
	}
	vfsOptions, err := decodeGroup(GroupVFS, a.Options.VFS)
	if err != nil {
		return Mount{}, err
	}
	sum := sha256.Sum256([]byte(env.Config + "\x00" + a.Source + "\x00" + mountPoint))
	if a.Options.CloudFiles {
		if !windows {
			return Mount{}, errs.New("Windows Cloud Files mode is only available on Windows.")
		}
		if wildcard || drive {
			return Mount{}, errs.New(`Windows Cloud Files requires a folder path (such as F:\CloudDrive), not a drive letter.`)
		}
		nativeMountPoint := filepath.FromSlash(mountPoint)
		cacheDir := filepath.Join(env.CacheRoot, "cloudfiles", hex.EncodeToString(sum[:8]))
		return Mount{
			Args:       []string{"opencfdrive", source, nativeMountPoint},
			Source:     source,
			MountPoint: nativeMountPoint,
			CacheDir:   cacheDir,
			CloudFiles: true,
			groups:     a.Options,
		}, nil
	}
	needsVolumeName := env.OS == "darwin" || windows && !wildcard && !drive
	if needsVolumeName && isBlank(mountOptions["volname"]) {
		mountOptions["volname"] = volumeName(a.Source, sum[0])
	}

	var command string
	var args []string
	switch env.OS {
	case "darwin":
		if env.NFSPort <= 0 {
			return Mount{}, errors.New("no port for the NFS mount")
		}
		command = "nfsmount"
		args = append(args, fmt.Sprintf("--addr=127.0.0.1:%d", env.NFSPort))
	case "windows":
		command = "cmount"
	default:
		command = "mount"
	}
	cacheDir := filepath.Join(env.CacheRoot, "vfs", hex.EncodeToString(sum[:8]))
	if custom := strings.TrimSpace(a.Options.CacheDir); custom != "" {
		cacheDir = filepath.Clean(custom)
	} else if shared := strings.TrimSpace(env.Cache.Dir); shared != "" {
		cacheDir = filepath.Clean(shared)
	}
	args = append(args, "--cache-dir="+cacheDir)
	own := []blockGroup{
		{GroupMount, mountOptions, []string{GroupMount}},
		{GroupVFS, vfsOptions, []string{GroupVFS}},
	}
	flags, err := commandFlags(a.Options, env.Exe, own...)
	if err != nil {
		return Mount{}, err
	}
	return Mount{
		Args:       append([]string{command, source, mountPoint}, append(args, flags...)...),
		Source:     source,
		MountPoint: mountPoint,
		CacheDir:   cacheDir,
		Flags:      flags,
		own:        own,
		groups:     a.Options,
	}, nil
}

func mountPointOf(destination string) (mountPoint string, drive bool, err error) {
	// A drive letter alone means the drive that the mount becomes. In any other path, it would
	// mean the folder last used on that drive.
	if vol := filepath.VolumeName(destination); len(vol) == 2 && vol == destination {
		return vol, true, nil
	}
	if err := location.Refusal(destination); err != nil {
		return "", false, err
	}
	at := split(destination)
	if at.Name != ":local" || len(at.Params) > 0 {
		return "", false, errs.New("The mount point must be a folder on this computer")
	}
	root := at.Anchor
	vol := filepath.VolumeName(root)
	if vol != "" {
		root = vol + "/"
	}
	if at.Rel != "" {
		return root + path.Clean(at.Rel), false, nil
	}
	if vol != "" {
		return vol, true, nil
	}
	return root, false, nil
}

func volumeName(source string, b byte) string {
	segments := strings.FieldsFunc(source, func(r rune) bool { return r == '/' || r == '\\' })
	name := ""
	switch len(segments) {
	case 0:
	case 1:
		name = strings.ReplaceAll(segments[0], ":", "")
	default:
		name = segments[len(segments)-1]
	}
	const digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	return name + "-" + string(digits[int(b)%len(digits)])
}
