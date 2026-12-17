package mounts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/rclone/rclone-ui/core/bus"
	"github.com/rclone/rclone-ui/core/children"
	"github.com/rclone/rclone-ui/core/db"
	"github.com/rclone/rclone-ui/core/errs"
	"github.com/rclone/rclone-ui/core/i18n"
	"github.com/rclone/rclone-ui/core/internal/freeport"
	"github.com/rclone/rclone-ui/core/logs"
	"github.com/rclone/rclone-ui/core/notifications"
	"github.com/rclone/rclone-ui/core/operations"
)

const (
	// readyTimeout is how long a mount may take to appear. A large VFS cache makes rclone
	// load thousands of entries before it mounts, so the wait is longer than a bare mount needs.
	readyTimeout = 90 * time.Second
	// dirtyReadyTimeout is how long a mount may take when the VFS cache has uploads waiting:
	// rclone sends them before it finishes mounting, and a slow remote takes a while.
	dirtyReadyTimeout = 5 * time.Minute
	queueWait         = 5 * time.Second
	stopWait          = 30 * time.Second
)

// ErrNotFound is returned for a mount that isn't in the registry (stopped, failed, or never
// started).
var ErrNotFound = errs.NotFound("mount", "This mount is not running any more.")

func unsupported(sup Support) error {
	var why any = sup.Reason
	if !sup.reason.IsZero() {
		why = sup.reason
	}
	// i18n: The value is the reason, a sentence such as "WinFsp is not installed."
	return errs.Unsupported("mount", "This computer cannot mount: %s", why)
}

type listFunc func(ctx context.Context, root, dir string) error

type statFunc func(ctx context.Context, root, remote string) (found, isDir bool, err error)

type Options struct {
	DB          *db.DB
	Bus         *bus.Bus
	Notifier    notifications.Notifier
	Children    *children.Supervisor
	Configs     children.Configs
	RemoteNames func() []string
	CacheRoot   string
	// MountCache returns the cache defaults for every mount. Nil means none.
	MountCache func(ctx context.Context) operations.MountCache
	// Executable is the app's own executable ("" means os.Executable()).
	Executable string
	// PointChanged is called with a mount point whose mount started, failed, restarted or
	// stopped, before mounts.changed is published.
	PointChanged func(mountPoint string)
	Now          func() time.Time // default time.Now

	goos         string
	mounted      func(mountPoint string) (bool, error)
	drives       func() uint32 // Windows: the drives in use, bit 0 for A:
	unmount      func(ctx context.Context, mountPoint string) error
	command      func(operations.MountArgs, operations.MountEnv) (operations.Mount, error)
	list         listFunc
	stat         statFunc
	support      func() Support
	readyTimeout time.Duration
	stopWait     time.Duration
	backoff      children.Backoff
	probeDelays  []time.Duration
}

type Service struct {
	o       Options
	log     *slog.Logger
	reg     *children.Registry[mount]
	offline *offlineManager
	recent  *recentStore

	delMu         sync.Mutex
	delSeq        int64
	activeDeletes map[int64]CloudFilesTransfer
	recentDeletes []CloudFilesTransfer

	// migrateMu is held while the shared cache folder is being moved, so a mount cannot start
	// on the old folder halfway through.
	migrateMu sync.Mutex
	migrating atomic.Bool
}

type mount struct {
	args         operations.MountArgs
	cacheMaxSize int64 // resolved --vfs-cache-max-size before offline-pin headroom
	mountPoint   string
	folder       string
	automount    bool
	cloudFiles   bool
	paused       *atomic.Bool
	pauseKeeper  *winfspPauseKeeper
	streak       *notifications.Streak
}

func (m mount) isPaused() bool { return m.paused != nil && m.paused.Load() }

type child = children.Child[mount]

type meta struct {
	Args      operations.MountArgs `json:"args"`
	Automount bool                 `json:"automount,omitempty"`
}

func New(o Options) *Service {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Executable == "" {
		o.Executable, _ = os.Executable()
	}
	if o.goos == "" {
		o.goos = runtime.GOOS
	}
	if o.mounted == nil {
		o.mounted = mounted
	}
	if o.drives == nil {
		o.drives = drivesInUse
	}
	if o.unmount == nil {
		o.unmount = children.Unmount
	}
	if o.command == nil {
		o.command = operations.MountCommand
	}
	if o.list == nil {
		o.list = listFirstPage
	}
	if o.stat == nil {
		o.stat = statEntry
	}
	if o.RemoteNames == nil {
		o.RemoteNames = func() []string { return nil }
	}
	if o.support == nil {
		o.support = CheckSupport
	}
	if o.readyTimeout == 0 {
		o.readyTimeout = readyTimeout
	}
	if o.stopWait == 0 {
		o.stopWait = stopWait
	}
	if o.probeDelays == nil {
		o.probeDelays = []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second,
			15 * time.Second, 15 * time.Second, 15 * time.Second}
	}
	s := &Service{
		o:       o,
		log:     logs.Logger(logs.CompMounts, ""),
		offline: newOfflineManager(o.CacheRoot),
		recent:  newRecentStore(o.CacheRoot),
	}
	s.reg = children.NewRegistry(children.RegistryOptions[mount]{
		Kind: children.KindMount, Component: logs.CompMounts, Children: o.Children, Configs: o.Configs,
		NotFound: ErrNotFound, Now: o.Now,
		ReadyTimeout: o.readyTimeout, StopWait: o.stopWait, Backoff: o.backoff,
		Publish: s.publish, Up: s.up, Down: s.down, OnStop: s.onStop,
	})
	s.startOfflineKeeper()
	return s
}

// Start starts a mount. It returns at once with the mount in the starting state, and
// mounts.changed reports when it runs or fails.
func (s *Service) Start(ctx context.Context, a operations.MountArgs) (Mount, error) {
	return s.start(ctx, a, startOpts{})
}

type startOpts struct {
	id               string
	automount        bool
	attachPID        int
	attachStartTime  int64
	attachRCUser     string
	attachRCPass     string
	attachMountPoint string
}

func (s *Service) start(ctx context.Context, a operations.MountArgs, so startOpts) (Mount, error) {
	s.migrateMu.Lock()
	defer s.migrateMu.Unlock()
	return s.startLocked(ctx, a, so)
}

func (s *Service) startLocked(ctx context.Context, a operations.MountArgs, so startOpts) (Mount, error) {
	if a.Options.CloudFiles {
		if ok, reason := cloudFilesSupported(s.o.Executable); !ok {
			return Mount{}, errs.Unsupported("mount", "Cloud Files isn't supported on this computer: %s", reason.Local())
		}
	} else if sup := s.o.support(); !sup.Supported {
		return Mount{}, unsupported(sup)
	}
	config, password, err := s.reg.Config(ctx)
	if err != nil {
		return Mount{}, err
	}
	port := 0
	if s.o.goos == "darwin" {
		addr, err := freeport.Loopback()
		if err != nil {
			return Mount{}, fmt.Errorf("no free port for the NFS mount: %w", err)
		}
		port = addr.Port
	}
	m, err := s.o.command(a, s.env(ctx, port))
	if err != nil {
		return Mount{}, err
	}
	// Read the resolved cache limit now, before offline-pin headroom is added to m.Args.
	// It includes values inherited from the shared cache settings in Settings.
	cacheMaxSize := parseVFSCacheMaxSizeFlags(m.Args)
	mountPoint := m.MountPoint
	if so.attachPID > 0 && so.attachMountPoint != "" {
		mountPoint = so.attachMountPoint
	}
	c := &child{Source: a.Source, Started: s.o.Now(), Own: mount{
		args: a, cacheMaxSize: cacheMaxSize, mountPoint: mountPoint, folder: m.CacheDir, automount: so.automount, cloudFiles: m.CloudFiles,
		paused:      &atomic.Bool{},
		pauseKeeper: newWinFspPauseKeeper(),
		streak:      notifications.NewStreak(s.o.Notifier, notifications.NotificationEventMountFailed, nil),
	}}
	failed := func(err error) (Mount, error) {
		s.o.Notifier.Notify(ctx, notifications.NotificationEventMountFailed,
			notifications.MountFailed{Source: a.Source, Destination: m.MountPoint, Error: i18n.Localize(err)})
		return Mount{}, notifiedError{err}
	}
	if err := s.reserve(c, so.id); err != nil {
		return failed(err)
	}
	m = onDrive(m, c.Own.mountPoint)
	c.Name, c.Log = m.MountPoint, logs.Logger(logs.CompMounts, m.MountPoint)
	windows := s.o.goos == "windows"
	reattaching := so.attachPID > 0
	if !windows && !m.CloudFiles && !reattaching {
		// Never look inside a mount point that is already mounted, because a dead NFS mount hangs
		// whoever does.
		if ok, err := s.o.mounted(m.MountPoint); err == nil && ok {
			s.reg.Drop(c)
			return failed(errs.Errorf("Something is already mounted at %s.", m.MountPoint))
		}
	}
	var readyWithin time.Duration
	if m.CloudFiles {
		if err := prepareCloudFilesDir(m.MountPoint); err != nil {
			s.reg.Drop(c)
			return failed(err)
		}
	} else if !reattaching {
		if err := prepareMountPoint(m.MountPoint, windows); err != nil {
			s.reg.Drop(c)
			return failed(err)
		}
		s.preservePinnedCacheBeforeMount(m.CacheDir, a.Source, c.Own.mountPoint)
		if dirty := s.guardStaleDirtyCacheBeforeMount(ctx, m.CacheDir, a.Source); dirty > 0 {
			readyWithin = dirtyReadyTimeout
		}
		m = s.adjustMountForOfflinePins(m, a, c.Own.mountPoint)
	}
	raw, err := json.Marshal(meta{Args: a, Automount: so.automount})
	if err != nil {
		s.reg.Drop(c)
		return Mount{}, err
	}
	var spec children.Spec
	readyFn := func(context.Context) (bool, error) {
		ok, err := s.o.mounted(m.MountPoint)
		if err != nil {
			return false, fmt.Errorf("reading the mount table: %w", err)
		}
		return ok, nil
	}
	if m.CloudFiles {
		exe := findOpenCfDriveExe(s.o.Executable)
		env := []string{
			"OPENCFDRIVE_ROOT=" + m.MountPoint,
			"OPENCFDRIVE_REMOTE=" + m.Source,
			"OPENCFDRIVE_RCLONE=" + s.o.Executable,
			"OPENCFDRIVE_RCLONE_CONFIG=" + config,
			"OPENCFDRIVE_SETTINGS=" + filepath.Join(m.CacheDir, "settings.json"),
			"OPENCFDRIVE_DISPLAY_NAME=" + cloudFilesDisplayName(m.Source, m.MountPoint),
			"OPENCFDRIVE_WATCH_STDIN=1",
		}
		if a.Options.CloudFilesPreindex {
			env = append(env, "OPENCFDRIVE_PREINDEX_ON_MOUNT=1")
		}
		if a.Options.CloudFilesPinParallelism > 0 {
			env = append(env, fmt.Sprintf("OPENCFDRIVE_PIN_PARALLELISM=%d", a.Options.CloudFilesPinParallelism))
		}
		if a.Options.CloudFilesParallelUploads > 0 {
			env = append(env, fmt.Sprintf("OPENCFDRIVE_PARALLEL_UPLOADS=%d", a.Options.CloudFilesParallelUploads))
		}
		if a.Options.CloudFilesPollSeconds > 0 {
			env = append(env, fmt.Sprintf("OPENCFDRIVE_REMOTE_POLL_SECONDS=%d", a.Options.CloudFilesPollSeconds))
		}
		if v := strings.TrimSpace(fmt.Sprint(a.Options.Config["transfers"])); a.Options.Config["transfers"] != nil && v != "" && v != "<nil>" {
			env = append(env, "OPENCFDRIVE_RCLONE_TRANSFERS="+v)
		}
		if v := strings.TrimSpace(fmt.Sprint(a.Options.Config["checkers"])); a.Options.Config["checkers"] != nil && v != "" && v != "<nil>" {
			env = append(env, "OPENCFDRIVE_RCLONE_CHECKERS="+v)
		}
		if v := strings.TrimSpace(fmt.Sprint(a.Options.Config["bwlimit"])); a.Options.Config["bwlimit"] != nil && v != "" && v != "<nil>" {
			env = append(env, "OPENCFDRIVE_RCLONE_BWLIMIT="+v)
		}
		var secretEnv []string
		if password != "" {
			secretEnv = []string{"RCLONE_CONFIG_PASS=" + password}
		}
		spec = children.Spec{
			Program:    exe,
			Args:       []string{"--watch-stdin"},
			Env:        env,
			SecretEnv:  secretEnv,
			Rclone:     m.Args,
			MountPoint: m.MountPoint,
			Meta:       raw,
		}
		readyFn = func(ctx context.Context) (bool, error) {
			return cloudFilesReady(ctx, m.MountPoint)
		}
	} else {
		spec = children.Spec{
			Rclone:          m.Args,
			ConfigPassword:  password,
			MountPoint:      m.MountPoint,
			NFSPort:         port,
			Meta:            raw,
			Detached:        windows,
			AttachPID:       so.attachPID,
			AttachStartTime: so.attachStartTime,
			AttachRCUser:    so.attachRCUser,
			AttachRCPass:    so.attachRCPass,
		}
	}
	err = s.reg.Spawn(c, children.Launch{
		Spec:  spec,
		Ready: readyFn,
		// i18n: Why a mount failed to start. The value is how long the app waited, as in "90s".
		Late:         func(d time.Duration) i18n.Text { return i18n.M("it was not mounted within %s", d) },
		ReadyTimeout: readyWithin,
	})
	if err != nil {
		if errors.Is(err, children.ErrClosed) {
			return Mount{}, err
		}
		return failed(err)
	}
	c.Log.InfoContext(ctx, "starting a mount", "source", a.Source, "id", c.ID, "config", config)
	return s.view(c), nil
}

type notifiedError struct{ error }

func (e notifiedError) Unwrap() error { return e.error }

func notified(err error) bool { return errors.As(err, new(notifiedError)) }

func (s *Service) env(ctx context.Context, nfsPort int) operations.MountEnv {
	var cache operations.MountCache
	if s.o.MountCache != nil {
		cache = s.o.MountCache(ctx)
	}
	return operations.MountEnv{
		OS: s.o.goos, Exe: s.o.Executable, CacheRoot: s.o.CacheRoot, Cache: cache,
		Config: s.o.Configs.Path(), NFSPort: nfsPort,
	}
}

func (s *Service) reserve(c *child, id string) error {
	return s.reg.Reserve(c, id, func(others []*child) error {
		if c.Own.mountPoint == "*" {
			// The cache folder is named after `*`, not the drive, because the drive may change
			// when the mount starts again. So a second `*` mount of the same source would share
			// the first one's cache, and two rclones on one VFS cache corrupt it.
			for _, o := range others {
				if o.Source == c.Source && samePath(o.Own.folder, c.Own.folder, s.o.goos) {
					return errs.Errorf("%s is already mounted on a drive Z-Cloud picked. Stop that mount first, or choose a drive letter for this one.", c.Source)
				}
			}
			drive, ok := s.freeDrive(others)
			if !ok {
				return errs.New("No drive letter is free for the mount.")
			}
			c.Own.mountPoint = drive
		}
		for _, o := range others {
			switch at, theirs := c.Own.mountPoint, o.Own.mountPoint; {
			case samePath(theirs, at, s.o.goos):
				return errs.Errorf("%s is already a mount of Z-Cloud.", at)
			case inside(at, theirs, s.o.goos):
				return errs.Errorf("%s is inside %s, a mount of Z-Cloud. Choose a folder outside it.", at, theirs)
			case inside(theirs, at, s.o.goos):
				return errs.Errorf("%s, a mount of Z-Cloud, is inside %s. Stop that mount first, or choose another folder.", theirs, at)
			}
		}
		return nil
	})
}

// freeDrive picks the drive for a Windows `*` mount the way cmount would: the first drive from
// Z: down to D: that isn't in use. The app picks it so that the mount point is known at once,
// instead of being read from cmount's NOTICE line, which a quieter --log-level leaves out. It
// also skips the drives of the app's other mounts that are still starting, because WinFsp only
// creates a drive once it is mounted.
func (s *Service) freeDrive(others []*child) (string, bool) {
	used := s.o.drives()
	ours := map[string]bool{}
	for _, o := range others {
		ours[strings.ToUpper(o.Own.mountPoint)] = true
	}
	for l := 'Z'; l >= 'D'; l-- {
		if drive := string(l) + ":"; used&(1<<(l-'A')) == 0 && !ours[drive] {
			return drive, true
		}
	}
	return "", false
}

func onDrive(m operations.Mount, mountPoint string) operations.Mount {
	if m.MountPoint != "*" || mountPoint == "*" {
		return m
	}
	m.Args = slices.Clone(m.Args)
	if i := operations.MountPointArg; len(m.Args) > i && m.Args[i] == "*" {
		m.Args[i] = mountPoint
	}
	m.MountPoint = mountPoint
	return m
}

func (s *Service) up(c *child) {
	c.Own.streak.Up()
	if err := s.deleteStopped(context.Background(), filepath.Base(c.Own.folder)); err != nil {
		c.Log.Warn("could not forget the stopped mount this one resumes", "error", err)
	}
	c.Log.Info("mounted", "source", c.Source, "id", c.ID)
	if !c.Own.cloudFiles {
		s.triggerOfflineRefresh()
	}
}

func (s *Service) down(c *child, msg error, again bool) {
	ctx := context.Background()
	s.cleanMountPoint(ctx, c)
	if !again && !c.Own.cloudFiles {
		s.settle(ctx, c, -1)
	}
	c.Own.streak.Failed(ctx, notifications.MountFailed{Source: c.Source, Destination: c.Own.mountPoint, Error: i18n.Localize(msg)})
}

func (s *Service) onStop(ctx context.Context, c *child) func(context.Context) {
	if c.Own.pauseKeeper != nil {
		c.Own.pauseKeeper.stop()
	}
	if c.Own.cloudFiles {
		return func(context.Context) {}
	}
	pending := -1
	if u := c.Unit(); u.Process() != nil {
		qctx, cancel := context.WithTimeout(ctx, queueWait)
		queue, err := u.RC().VFSQueue(qctx)
		cancel()
		if err != nil {
			c.Log.WarnContext(ctx, "could not read the mount's upload queue; its cache is looked into after it stops", "error", err)
		} else {
			pending = len(queue)
		}
	}
	return func(ctx context.Context) {
		s.cleanMountPoint(ctx, c)
		s.settle(ctx, c, pending)
	}
}

func (s *Service) cleanMountPoint(ctx context.Context, c *child) {
	if c.Own.cloudFiles {
		return
	}
	mp := c.Own.mountPoint
	if s.o.goos == "windows" { // WinFsp removes the mount when its process ends
		return
	}
	if ok, err := s.o.mounted(mp); err != nil || !ok {
		return
	}
	if err := s.o.unmount(ctx, mp); err != nil {
		c.Log.ErrorContext(ctx, "could not clear the mount point", "error", err)
		return
	}
	c.Log.InfoContext(ctx, "cleared the mount point")
}

// DriveLetters lists Windows drive letters D:..Z: and whether each is currently in use.
func (s *Service) DriveLetters() []DriveLetterInfo {
	used := s.o.drives()
	ours := map[string]bool{}
	for _, o := range s.reg.All() {
		ours[strings.ToUpper(o.Own.mountPoint)] = true
	}
	out := make([]DriveLetterInfo, 0, 'Z'-'D'+1)
	for l := 'D'; l <= 'Z'; l++ {
		drive := string(l) + ":"
		isUsed := (used&(1<<(l-'A')) != 0) || ours[drive]
		out = append(out, DriveLetterInfo{Letter: drive, Used: isUsed})
	}
	return out
}

// List returns the registry, oldest first, without the upload queues.
func (s *Service) List() []Mount {
	all := s.reg.All()
	out := make([]Mount, len(all))
	for i, c := range all {
		out[i] = s.view(c)
	}
	return out
}

func (s *Service) view(c *child) Mount {
	r, own := s.reg.View(c)
	return Mount{
		ID: c.ID, Source: c.Source, MountPoint: own.mountPoint,
		PID: r.PID, State: r.Status, Error: r.Err,
		Automount: own.automount, CloudFiles: own.cloudFiles, Paused: own.isPaused(), Restart: r.Restart,
	}
}

// SetPaused pauses or resumes syncing on a running Cloud Files or WinFsp mount.
func (s *Service) SetPaused(ctx context.Context, id string, paused bool) error {
	c := s.reg.Get(id)
	if c == nil {
		return ErrNotFound
	}
	if c.Own.cloudFiles {
		if err := cloudFilesPause(ctx, c.Own.mountPoint, paused); err != nil {
			return err
		}
	} else {
		if err := winfspPause(ctx, c, paused); err != nil {
			return err
		}
	}
	if c.Own.paused != nil {
		c.Own.paused.Store(paused)
	}
	if !c.Own.cloudFiles && !paused {
		go s.resumeDownloadingPins()
	}
	r, _ := s.reg.View(c)
	s.publish(c, r.Status, nil)
	return nil
}

// CloudFilesTransfers returns active and recent file transfers across all running mounts
// (both Cloud Files / OpenCfDrive and WinFsp / rclone VFS mounts).
func (s *Service) CloudFilesTransfers(ctx context.Context) CloudFilesTransfers {
	allChildren := s.reg.All()
	type target struct {
		c *child
		m Mount
	}
	var targets []target
	for _, c := range allChildren {
		m := s.view(c)
		if m.State == children.StatusRunning {
			targets = append(targets, target{c: c, m: m})
		}
	}
	out := CloudFilesTransfers{
		Active:   []CloudFilesTransfer{},
		Recent:   []CloudFilesTransfer{},
		Preindex: []CloudFilesPreindex{},
	}
	if len(targets) > 0 {
		type result struct {
			m        Mount
			list     CloudFilesTransfers
			preindex *CloudFilesPreindex
			err      error
		}
		results := make([]result, len(targets))
		var wg sync.WaitGroup
		for i, t := range targets {
			wg.Add(1)
			go func(idx int, tgt target) {
				defer wg.Done()
				qctx, cancel := context.WithTimeout(ctx, 2*time.Second)
				defer cancel()
				if tgt.m.CloudFiles {
					tl, err := cloudFilesTransfers(qctx, tgt.m.MountPoint)
					pi := cloudFilesPreindex(qctx, tgt.m.MountPoint)
					results[idx] = result{m: tgt.m, list: tl, preindex: pi, err: err}
					return
				}
				tl := s.winfspTransfers(qctx, tgt.c, tgt.m)
				results[idx] = result{m: tgt.m, list: tl}
			}(i, t)
		}
		wg.Wait()
		for _, res := range results {
			if res.preindex != nil {
				pi := *res.preindex
				pi.MountID = res.m.ID
				pi.Source = res.m.Source
				pi.MountPoint = res.m.MountPoint
				out.Preindex = append(out.Preindex, pi)
			}
			if res.err != nil {
				continue
			}
			for _, item := range res.list.Active {
				item.MountID = res.m.ID
				item.Source = res.m.Source
				item.MountPoint = res.m.MountPoint
				out.Active = append(out.Active, item)
			}
			for _, item := range res.list.Recent {
				item.MountID = res.m.ID
				item.Source = res.m.Source
				item.MountPoint = res.m.MountPoint
				out.Recent = append(out.Recent, item)
			}
		}
	}
	if len(out.Recent) > 0 && s.recent != nil {
		s.recent.record(out.Recent)
	}
	s.appendDeleteTasks(&out)
	if s.recent != nil {
		seen := make(map[string]struct{}, len(out.Recent))
		for _, it := range out.Recent {
			seen[recentKey(it)] = struct{}{}
		}
		for _, it := range s.recent.list() {
			k := recentKey(it)
			if _, ok := seen[k]; ok {
				continue
			}
			seen[k] = struct{}{}
			out.Recent = append(out.Recent, it)
		}
	}
	slices.SortFunc(out.Active, func(a, b CloudFilesTransfer) int {
		return strings.Compare(a.Time, b.Time)
	})
	slices.SortFunc(out.Recent, func(a, b CloudFilesTransfer) int {
		return strings.Compare(b.Time, a.Time)
	})
	out.Recent = capRecentPerKind(out.Recent, maxRecentPerKind)
	return out
}

// ClearRecent clears persisted recent mount transfers and recent fast-delete history.
func (s *Service) ClearRecent() {
	s.delMu.Lock()
	s.recentDeletes = nil
	s.delMu.Unlock()
	if s.recent != nil {
		s.recent.clear()
	}
}

func (s *Service) startDeleteTask(c *child, rel string) int64 {
	s.delMu.Lock()
	defer s.delMu.Unlock()
	s.delSeq++
	id := s.delSeq
	if s.activeDeletes == nil {
		s.activeDeletes = make(map[int64]CloudFilesTransfer)
	}
	s.activeDeletes[id] = CloudFilesTransfer{
		MountID:    c.ID,
		Source:     c.Source,
		MountPoint: c.Own.mountPoint,
		ID:         id,
		Kind:       "Delete",
		Path:       rel,
		State:      "Active",
		Time:       s.o.Now().UTC().Format(time.RFC3339),
	}
	return id
}

func (s *Service) finishDeleteTask(id int64, err error) {
	s.delMu.Lock()
	item, ok := s.activeDeletes[id]
	if !ok {
		s.delMu.Unlock()
		return
	}
	delete(s.activeDeletes, id)
	item.Time = s.o.Now().UTC().Format(time.RFC3339)
	if err != nil {
		item.State = "Failed"
		item.Problem = err.Error()
	} else {
		item.State = "Completed"
	}
	s.recentDeletes = append([]CloudFilesTransfer{item}, s.recentDeletes...)
	if len(s.recentDeletes) > 50 {
		s.recentDeletes = s.recentDeletes[:50]
	}
	s.delMu.Unlock()
	if s.recent != nil {
		s.recent.record([]CloudFilesTransfer{item})
	}
}

func (s *Service) appendDeleteTasks(out *CloudFilesTransfers) {
	s.delMu.Lock()
	defer s.delMu.Unlock()
	for _, item := range s.activeDeletes {
		out.Active = append(out.Active, item)
	}
	out.Recent = append(out.Recent, s.recentDeletes...)
}

func (s *Service) winfspTransfers(ctx context.Context, c *child, m Mount) CloudFilesTransfers {
	out := CloudFilesTransfers{
		Active: []CloudFilesTransfer{},
		Recent: []CloudFilesTransfer{},
	}
	u := c.Unit()
	if u.Process() == nil {
		return out
	}
	rc := u.RC()
	nowStr := s.o.Now().UTC().Format(time.RFC3339)

	seenActive := make(map[string]bool)
	var nextID int64 = 1

	// 1. Live in-flight uploads & downloads from rclone core/stats
	if stats, err := rc.CoreStats(ctx); err == nil {
		for _, st := range stats {
			if st.Name == "" {
				continue
			}
			kind := inferTransferKind(st.SrcFs, st.DstFs, m.Source)
			bytesVal := st.Bytes
			speedVal := st.Speed
			if speedVal <= 0 {
				speedVal = st.SpeedAvg
			}
			out.Active = append(out.Active, CloudFilesTransfer{
				ID:    nextID,
				Kind:  kind,
				Path:  st.Name,
				Size:  st.Size,
				State: "Running",
				Time:  nowStr,
				Bytes: &bytesVal,
				Speed: &speedVal,
			})
			seenActive[strings.ToLower(st.Name)] = true
			nextID++
		}
	}

	// 2. Files queued for write-back upload in VFS cache (e.g. saved DaVinci project files)
	if queue, err := rc.VFSQueue(ctx); err == nil {
		for _, q := range queue {
			if q.Name == "" || seenActive[strings.ToLower(q.Name)] {
				continue
			}
			state := "Waiting"
			if q.Uploading {
				state = "Running"
			}
			out.Active = append(out.Active, CloudFilesTransfer{
				ID:    nextID,
				Kind:  "Upload",
				Path:  q.Name,
				Size:  q.Size,
				State: state,
				Time:  nowStr,
			})
			seenActive[strings.ToLower(q.Name)] = true
			nextID++
		}
	}

	// 3. Recently completed uploads & downloads from rclone core/transferred
	if done, err := rc.CoreTransferred(ctx); err == nil {
		// rclone returns oldest first (up to 100 items); iterate newest first
		for i := len(done) - 1; i >= 0; i-- {
			d := done[i]
			if d.Name == "" || d.What == "checking" {
				continue
			}
			kind := inferTransferKind(d.SrcFs, d.DstFs, m.Source)
			if strings.Contains(strings.ToLower(d.What), "delet") {
				kind = "Delete"
			}
			state := "Completed"
			if d.Error != "" {
				state = "Failed"
			}
			ts := d.CompletedAt
			if ts == "" {
				ts = nowStr
			}
			bytesVal := d.Bytes
			out.Recent = append(out.Recent, CloudFilesTransfer{
				ID:      nextID,
				Kind:    kind,
				Path:    d.Name,
				Size:    d.Size,
				State:   state,
				Time:    ts,
				Bytes:   &bytesVal,
				Problem: d.Error,
			})
			nextID++
		}
	}

	return out
}

func inferTransferKind(srcFs, dstFs, mountSource string) string {
	remotePrefix, _, _ := strings.Cut(mountSource, ":")
	remotePrefix = strings.ToLower(strings.TrimSpace(remotePrefix))
	dstTrim := strings.TrimSpace(dstFs)
	srcTrim := strings.TrimSpace(srcFs)
	dstLower := strings.ToLower(dstTrim)
	srcLower := strings.ToLower(srcTrim)

	// In rclone VFS mounts:
	// - Downloads (vfscache/downloaders & vfs/read) call NewTransfer(srcObj, nil), so dstFs is empty.
	// - Uploads (vfscache/item Copy & vfs/write Rcat) pass the remote fs as dstFs, so dstFs is non-empty.
	if remotePrefix != "" {
		if matchesRemotePrefix(dstLower, remotePrefix) {
			return "Upload"
		}
		if matchesRemotePrefix(srcLower, remotePrefix) {
			return "Download"
		}
	}
	if dstLower != "" && !isLocalFsPath(dstLower) {
		return "Upload"
	}
	if srcLower != "" && isLocalFsPath(srcLower) {
		return "Upload"
	}
	return "Download"
}

func matchesRemotePrefix(fsLower, remotePrefix string) bool {
	if fsLower == "" || remotePrefix == "" {
		return false
	}
	return strings.HasPrefix(fsLower, remotePrefix+":") ||
		strings.HasPrefix(fsLower, remotePrefix+"{") ||
		strings.HasPrefix(fsLower, remotePrefix+",")
}

func isLocalFsPath(fsLower string) bool {
	if strings.Contains(fsLower, "local") || strings.Contains(fsLower, "vfs") {
		return true
	}
	// Windows extended path (\\?\C:\...) or drive path (C:\... or C:/...)
	if strings.HasPrefix(fsLower, `\\?\`) || strings.HasPrefix(fsLower, `\\.\`) {
		return true
	}
	if len(fsLower) >= 3 && fsLower[0] >= 'a' && fsLower[0] <= 'z' && fsLower[1] == ':' && (fsLower[2] == '\\' || fsLower[2] == '/') {
		return true
	}
	// Unix absolute path
	return strings.HasPrefix(fsLower, "/")
}

// Stop stops a mount. It reads the upload queue and sends the child SIGTERM, so rclone
// unmounts. After 10 s it sends SIGKILL and cleans up. Once the child has exited, its cache
// folder is deleted when no uploads are waiting there, or kept and listed in stopped_mounts when
// some are. The stop keeps going if ctx ends first, or if the child takes longer than stopWait
// to exit. In those cases Stop returns the error, and mounts.changed reports when the mount has
// stopped.
func (s *Service) Stop(ctx context.Context, id string) error { return s.reg.Stop(ctx, id) }

// Restart stops a mount and mounts it again with the same arguments, at the same place and with
// the same cache folder, so uploads still waiting there keep going. It is how a stuck drive is
// reset without losing its settings.
func (s *Service) Restart(ctx context.Context, id string) (Mount, error) {
	c := s.reg.Get(id)
	if c == nil {
		return Mount{}, ErrNotFound
	}
	_, own := s.reg.View(c)
	args := own.args
	if args.Destination == "*" && own.mountPoint != "" {
		// Keep the drive letter the app picked last time instead of letting the new start choose
		// another free one.
		args.Destination = own.mountPoint
	}
	if err := s.Stop(ctx, id); err != nil {
		return Mount{}, err
	}
	return s.start(ctx, args, startOpts{automount: own.automount})
}

// StopAll stops every mount. It returns how many it stopped, and joins the errors of the mounts
// that couldn't be stopped.
func (s *Service) StopAll(ctx context.Context) (int, error) {
	if s.offline != nil {
		s.offline.stop()
	}
	return s.reg.StopAll(ctx)
}

// RemotesChanged flags the mounts that uses picks by their source.
func (s *Service) RemotesChanged(uses func(source string) bool) {
	s.reg.RemotesChanged(func(c *child) bool { return uses(c.Source) })
}

// RC returns a running mount's rc client, or nil when it isn't running.
func (s *Service) RC(id string) *children.RC { return s.reg.RC(id) }

func (s *Service) publish(c *child, st children.Status, msg error) {
	if s.o.PointChanged != nil && c.Own.mountPoint != "" && st != children.StatusStarting {
		s.o.PointChanged(c.Own.mountPoint)
	}
	d := bus.MountsChangedData{ID: c.ID, State: string(st), MountPoint: c.Own.mountPoint, Error: i18n.Localize(msg)}
	if st == children.StatusFailed {
		if c.Own.cloudFiles {
			ok, _ := cloudFilesSupported(s.o.Executable)
			d.CannotMount = !ok
		} else {
			d.CannotMount = !s.o.support().Supported
		}
	}
	s.changed(d)
}

func (s *Service) changed(d bus.MountsChangedData) {
	if s.o.Bus != nil {
		s.o.Bus.Publish(bus.MountsChanged, d)
	}
}

func samePath(a, b, goos string) bool {
	a, b = filepath.Clean(a), filepath.Clean(b)
	if goos == "windows" || goos == "darwin" { // case-insensitive by default
		return strings.EqualFold(a, b)
	}
	return a == b
}

// The prefix is compared here rather than with filepath.Rel, which ignores case whenever the app
// runs on Windows, whatever goos is.
func inside(a, b, goos string) bool {
	sep := string(filepath.Separator)
	key := func(p string) string {
		p = filepath.Clean(p)
		if vol := filepath.VolumeName(p); len(vol) == 2 && vol == p {
			p += sep
		}
		if goos == "windows" || goos == "darwin" {
			p = strings.ToLower(p)
		}
		return p
	}
	below, folder := key(a), key(b)
	if !strings.HasSuffix(folder, sep) { // only a root ends with one
		folder += sep
	}
	return len(below) > len(folder) && strings.HasPrefix(below, folder)
}
