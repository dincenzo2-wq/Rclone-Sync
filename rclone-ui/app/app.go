package app

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"github.com/rclone/rclone-ui/app/assets"
	"github.com/rclone/rclone-ui/app/corestate"
	"github.com/rclone/rclone-ui/app/deeplink"
	"github.com/rclone/rclone-ui/app/interaction"
	"github.com/rclone/rclone-ui/app/launcher"
	"github.com/rclone/rclone-ui/app/launcher/engine/providers"
	"github.com/rclone/rclone-ui/app/launcher/host"
	"github.com/rclone/rclone-ui/app/launcher/view/linux/gnome"
	"github.com/rclone/rclone-ui/app/menus"
	"github.com/rclone/rclone-ui/app/pathlink"
	"github.com/rclone/rclone-ui/app/platform"
	"github.com/rclone/rclone-ui/app/tray"
	"github.com/rclone/rclone-ui/app/update"
	"github.com/rclone/rclone-ui/app/windows"
	"github.com/rclone/rclone-ui/core"
	"github.com/rclone/rclone-ui/core/agents"
	"github.com/rclone/rclone-ui/core/datadir"
	"github.com/rclone/rclone-ui/core/i18n"
	"github.com/rclone/rclone-ui/core/logs"
	"github.com/rclone/rclone-ui/core/telemetry"
	"github.com/rclone/rclone-ui/core/version"
)

//go:embed appicon.png
var appIcon []byte

// Under Flatpak, the sandbox only lets the app own D-Bus names under the Flatpak app ID.
func appID() string {
	if id := os.Getenv("FLATPAK_ID"); id != "" {
		return id
	}
	return "org.rclone.ui"
}

func uniqueID(dataDir, sharedDir string) string {
	id := appID()
	if dataDir == "" {
		return id
	}
	key := func(dir string) string {
		if abs, err := filepath.Abs(dir); err == nil {
			dir = abs
		}
		dir = filepath.Clean(dir)
		if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
			dir = strings.ToLower(dir)
		}
		return dir
	}
	dir := key(dataDir)
	if sharedDir != "" && dir == key(sharedDir) {
		return id
	}
	sum := sha256.Sum256([]byte(dir))
	// An element of a D-Bus name can't start with a digit.
	return id + ".d" + hex.EncodeToString(sum[:8])
}

type options struct {
	dataDir      string
	hidden       bool
	link         string
	open         string
	after        int
	offlinePin   string
	offlineUnpin string
	fastDelete   string
	openCloud    string
}

func parseOptions(args []string) (options, error) {
	var o options
	fs := flag.NewFlagSet("rcui ui", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.StringVar(&o.dataDir, "data-dir", "", "the data directory (default: the core's)")
	fs.BoolVar(&o.hidden, "hidden", false, "start without the startup window")
	fs.StringVar(&o.open, "open", "", "open a window at this route")
	fs.IntVar(&o.after, "after", 0, "wait for this process to exit first")
	fs.StringVar(&o.offlinePin, "offline-pin", "", "pin a WinFsp path for offline cache")
	fs.StringVar(&o.offlineUnpin, "offline-unpin", "", "unpin a WinFsp path and free its cache")
	fs.StringVar(&o.fastDelete, "fast-delete", "", "fast delete a WinFsp path on Cloud")
	fs.StringVar(&o.openCloud, "open-cloud", "", "open a mounted Cloud file or folder in the browser")
	// macOS passes -psn_<serial> to an app started by a quarantined first launch. It isn't one of
	// our flags, and parsing it would make the app exit.
	args = slices.DeleteFunc(slices.Clone(args), func(a string) bool { return strings.HasPrefix(a, "-psn_") })
	var rest []string
	for len(args) > 0 {
		if err := fs.Parse(args); err != nil {
			return o, err
		}
		args = fs.Args()
		if len(args) == 0 {
			break
		}
		rest = append(rest, args[0])
		args = args[1:]
	}
	o.link = deeplink.FromArgs(rest)
	return o, nil
}

type ui struct {
	app        *application.App
	log        *slog.Logger
	logs       *logs.Log
	opts       options
	dataDir    string
	exe        string
	production bool

	windows  *windows.Manager
	launcher *host.Host
	tray     *tray.Tray
	store    *corestate.Store
	notifier *notifier
	updates  *updateFlow

	cores  coreHost
	apis   *core.APIs
	agents *agents.Server

	quitMu        sync.Mutex
	quitting      atomic.Bool
	sessionEnding atomic.Bool

	links links

	startupOnce sync.Once
	noStartup   atomic.Bool
	firstReady  sync.Once

	applied uiSettings
}

func Run(args []string) int {
	opts, err := parseOptions(args)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rcui ui:", err)
		return 2
	}
	if opts.after > 0 {
		platform.WaitForExit(opts.after, time.Minute)
	}
	u := &ui{opts: opts, production: production}
	if err := u.setup(); err != nil {
		fmt.Fprintln(os.Stderr, "rcui ui:", err)
		return 1
	}
	defer func() { _ = u.logs.Close() }()
	if err := u.app.Run(); err != nil {
		u.log.Error("the app stopped", "error", err)
		return 1
	}
	return 0
}

func (u *ui) setup() error {
	platform.FixPath()
	linuxEnvironment()

	defaultDir, err := datadir.Default()
	u.dataDir = u.opts.dataDir
	if u.dataDir == "" {
		if err != nil {
			return err
		}
		u.dataDir = defaultDir
	}
	sharedDir := defaultDir
	if _, portable := datadir.Portable(); portable {
		sharedDir = ""
	}
	level := ""
	if !u.production {
		level = "debug"
	}
	l, err := logs.Open(logs.Options{
		Path:   filepath.Join(u.dataDir, datadir.LogsDir, "rcui.log"),
		Stderr: !u.production,
		Level:  level,
	})
	if err != nil {
		return fmt.Errorf("could not open the log: %w", err)
	}
	u.logs = l
	u.applied.language = i18n.SetLanguage("")
	u.apis = core.NewAPIs(core.APIOptions{Emit: u.emitToCaller, Log: l, DataDir: u.dataDir})
	keepCrashes(filepath.Dir(l.Path()))
	slog.SetDefault(slog.New(telemetry.TapPanics(l.Handler(), u.apis.Panic)))
	u.log = logs.Logger(logs.CompUI, "")
	u.log.Info("starting", "version", version.App, "os", runtime.GOOS, "arch", runtime.GOARCH, "production", u.production)
	if x11ForOldGTK() {
		u.log.Info("GTK is too old for this Wayland compositor, so the app uses X11")
	}

	exe, err := platform.Executable()
	if err != nil {
		return err
	}
	u.exe = exe
	u.agents = agents.New(agents.Options{
		APIs: u.apis, Log: logs.Logger(logs.CompUI, "agents"), DataDir: u.dataDir, Version: version.App,
		OpenWindow: func(route string) error { return u.windows.Open(route) },
		Changed:    func(st agents.Status) { u.app.Event.Emit(EventAgentsChanged, st) },
	})
	u.notifier = newNotifier(u.log, func(route string) {
		if err := u.windows.Open(route); err != nil {
			u.log.Error("could not open a toast's window", "route", route, "error", err)
		}
	})
	u.updates = &updateFlow{u: u, enabled: u.production || testFeed() != "", engine: update.Options{FeedURL: testFeed()}}

	u.app = application.New(application.Options{
		Name:        "Rclone UI",
		Description: i18n.T("Cross-platform GUI for rclone & S3"),
		Icon:        appIcon,
		Services:    u.services(),
		Assets: application.AssetOptions{
			Handler:        assets.Handler(),
			DisableLogging: true,
		},
		Mac: application.MacOptions{
			ActivationPolicy: application.ActivationPolicyAccessory,
		},
		Windows: application.WindowsOptions{
			DisableQuitOnLastWindowClosed: true,
			WebviewUserDataPath:           filepath.Join(u.dataDir, "webview"),
			AdditionalBrowserArgs:         []string{"--ignore-gpu-blocklist"},
			DisabledFeatures:              []string{"msWebOOUI"},
			WndProcInterceptor:            u.wndProc,
		},
		Linux: application.LinuxOptions{
			DisableQuitOnLastWindowClosed: true,
			ApplicationID:                 appID(),
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID:               uniqueID(u.dataDir, sharedDir),
			OnSecondInstanceLaunch: u.secondInstance,
		},
		Flags:                       u.flags(),
		ShouldQuit:                  u.shouldQuit,
		OnShutdown:                  u.onShutdown,
		DisableDefaultSignalHandler: true,
		Logger:                      u.log.With("src", "wails"),
		LogLevel:                    slog.LevelWarn,
		PanicHandler: func(p *application.PanicDetails) {
			u.log.Error("panic", "error", p.Error, "stack", p.StackTrace)
		},
		ErrorHandler:   u.wailsError,
		WarningHandler: func(msg string) { u.log.Warn("wails", "warning", msg) },
	})

	u.windows = windows.New(u.app, u.log, u.production)
	u.windows.Opened = u.apis.Screen
	u.store = corestate.New(corestate.APIReader(u.apis), u.log.With("src", "corestate"))
	u.launcher = host.New(host.Options{
		App:        u.app,
		Log:        u.log,
		Store:      u.store,
		APIs:       u.apis,
		Production: u.production,
		Open:       u.windows.Open,
		Reveal:     func(path string) error { return u.reveal(path, true) },
		OpenURL:    u.openURL,
		Notify:     u.notifier.send,
		Quit:       func() { u.quit(false) },
		Acks:       gnome.Acks{Has: u.acknowledged, Add: u.acknowledge},
	})
	u.tray = tray.New(u.app, tray.Actions{
		ShowLauncher: u.launcher.Show,
		Open:         func() { go u.trayOpen(context.Background()) },
		OpenWindow: func(url string) {
			if err := u.windows.Open(url); err != nil {
				u.log.Error("could not open a window", "route", url, "error", err)
			}
		},
		GitHub: func() {
			go func() {
				if err := u.openURL(providers.GitHubURL); err != nil {
					u.log.Error("could not open a URL", "url", providers.GitHubURL, "error", err)
				}
			}()
		},
		Quit: func() { go u.quit(false) },
	}, platform.IsLinuxMint())
	u.store.Subscribe(u.showInTray)
	menus.Set(u.app)

	u.app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		go u.started()
	})
	u.app.Event.OnApplicationEvent(events.Common.ApplicationLaunchedWithUrl, func(e *application.ApplicationEvent) {
		if link := e.Context().URL(); link != "" {
			go u.openLink(link)
		}
	})
	// On macOS, opening the app again while it runs sends a reopen event instead of starting a
	// second instance.
	u.app.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(*application.ApplicationEvent) {
		u.launcher.Show()
	})
	u.handleSignals()
	return nil
}

func (u *ui) started() {
	u.waitForScreens(5 * time.Second)
	if m := platform.FlatpakMissing(); m.Any() {
		u.flatpakGate(m)
		return
	}
	if err := u.launcher.Create(); err != nil {
		u.log.Error("could not create the launcher", "error", err)
	}
	if err := u.launcher.SetShortcut(launcher.DefaultShortcut); err != nil {
		u.log.Error("could not register the launcher shortcut", "error", err)
	}
	u.notifier.start()
	if u.production && u.opts.dataDir == "" {
		u.registerScheme()
		if err := pathlink.Refresh(); err != nil {
			u.log.Warn("could not refresh the rclone link", "error", err)
		}
	}

	u.startCore()

	if u.opts.link != "" {
		u.openLink(u.opts.link)
	}
	u.links.release(u.handleLink)
	if u.opts.hidden {
		u.noStartup.Store(true)
	}
	if u.opts.open != "" {
		u.noStartup.Store(true)
		if err := u.windows.Open(u.opts.open); err != nil {
			u.log.Error("could not open the window", "route", u.opts.open, "error", err)
		}
	}
	switch {
	case u.opts.openCloud != "":
		u.noStartup.Store(true)
		go u.handleOpenCloud(u.opts.openCloud)
	case u.opts.fastDelete != "":
		u.noStartup.Store(true)
		u.enqueueFastDelete(u.opts.fastDelete)
	case u.opts.offlinePin != "":
		u.noStartup.Store(true)
		go u.handleOfflineAction(true, u.opts.offlinePin)
	case u.opts.offlineUnpin != "":
		u.noStartup.Store(true)
		go u.handleOfflineAction(false, u.opts.offlineUnpin)
	}
	u.devEval()
}

// On macOS, Wails reads the screens in its own didFinishLaunching handler, which races with
// ApplicationStarted.
func (u *ui) waitForScreens(limit time.Duration) {
	deadline := time.Now().Add(limit)
	for len(u.app.Screen.GetAll()) == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if len(u.app.Screen.GetAll()) == 0 {
		u.log.Warn("no screens known yet; windows may fail to open")
	}
}

func (u *ui) flatpakGate(m platform.Missing) {
	cmd := platform.FlatpakOverride()
	msg := i18n.T("You are running the flatpak version of Rclone UI, which is sandboxed.") + "\n\n" + flatpakNeeds(m) +
		"\n\n" + cmd + "\n\n" + i18n.T("Restart Rclone UI afterwards.")
	// i18n: The title of the dialog that asks for the Flatpak's permissions.
	title := i18n.T("Flatpak Permissions Required")
	// i18n: A button that copies the command that grants the Flatpak's permissions, then quits the app.
	if interaction.Ask(interaction.Warning, title, msg, i18n.T("Copy Command & Exit"), i18n.T("Exit")) {
		u.app.Clipboard.SetText(cmd)
	}
	u.exit()
}

func flatpakNeeds(m platform.Missing) string {
	var needs []string
	if m.Disk {
		needs = append(needs, i18n.T("Disk access to manage your files"))
	}
	if m.Autostart {
		needs = append(needs, i18n.T("Access to your autostart folder, to start when you log in"))
	}
	if m.GNOME {
		needs = append(needs, i18n.T("Access to GNOME's extensions to place the Launcher"))
	}
	if m.SessionBus {
		needs = append(needs, i18n.T("Access to the session bus, for the tray icon"))
	}
	// i18n: Followed by a list of the permissions that the Flatpak needs.
	head := i18n.T("Rclone UI needs:")
	if !m.Disk {
		// i18n: Followed by a list of the permissions that the Flatpak needs, after an update that needs more.
		head = i18n.T("Rclone UI now also needs:")
	}
	// i18n: Followed by the command. "It" or "them" are the permissions listed above.
	grant := i18n.N("Please grant it with this command, in your terminal:",
		"Please grant them with this command, in your terminal:", len(needs))
	return head + "\n\n• " + strings.Join(needs, "\n• ") + "\n\n" + grant
}

func (u *ui) registerScheme() {
	if platform.IsFlatpak() {
		return
	}
	exe := u.exe
	switch runtime.GOOS {
	case "linux":
		exe = os.Getenv("APPIMAGE")
		if exe == "" {
			return
		}
	case "darwin":
		return
	}
	if err := deeplink.Register(exe); err != nil {
		u.log.Warn("could not register rclone:// links", "error", err)
	}
}

func (u *ui) coreDown() {
	u.store.CoreDown()
}

func (u *ui) showStartup() {
	if u.noStartup.Load() || u.quitting.Load() {
		return
	}
	u.startupOnce.Do(func() {
		if err := u.windows.Open("/studio"); err != nil {
			u.log.Error("could not open the studio window", "error", err)
			return
		}
		if runtime.GOOS == "linux" {
			go u.hideStartupFromNow(context.Background())
		}
	})
}

func (u *ui) openLink(raw string) { u.links.add(raw, u.handleLink) }

func (u *ui) handleLink(raw string) bool {
	link, ok := deeplink.Parse(raw)
	if !ok {
		u.log.Warn("ignored an unknown link", "link", raw)
		return false
	}
	if up := link.Update; up != nil {
		u.log.Info("update link", "version", up.Version, "channel", up.Channel)
		go u.updates.requested(context.Background(), UpdateRequest{Version: up.Version, Channel: up.Channel})
		return true
	}
	u.log.Info("deep link", "route", link.URL)
	if err := u.windows.Open(link.URL); err != nil {
		u.log.Error("could not open the link's window", "error", err)
		return false
	}
	u.noStartup.Store(true)
	return true
}

// Wails on Windows and Linux reports a launch link both as an argument and as an event.
type links struct {
	mu      sync.Mutex
	open    bool
	pending []string
	last    string
	lastAt  time.Time
}

func (l *links) add(raw string, handle func(string) bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.open {
		l.pending = append(l.pending, raw)
		return
	}
	l.handle(raw, handle)
}

func (l *links) release(handle func(string) bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.open = true
	pending := l.pending
	l.pending = nil
	for _, raw := range pending {
		l.handle(raw, handle)
	}
}

func (l *links) handle(raw string, handle func(string) bool) {
	if raw == l.last && time.Since(l.lastAt) < 5*time.Second {
		return
	}
	if handle(raw) {
		l.last, l.lastAt = raw, time.Now()
	}
}

func (u *ui) secondInstance(data application.SecondInstanceData) {
	if action, path, ok := offlineActionFromArgs(data.Args); ok {
		switch action {
		case "delete":
			u.enqueueFastDelete(path)
		case "open-cloud":
			go u.handleOpenCloud(path)
		default:
			go u.handleOfflineAction(action == "pin", path)
		}
		return
	}
	if link := deeplink.FromArgs(data.Args); link != "" {
		u.openLink(link)
		return
	}
	if slices.Contains(data.Args, "--hidden") {
		return
	}
	u.launcher.Show()
}

func offlineActionFromArgs(args []string) (action, path string, ok bool) {
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--offline-pin" && i+1 < len(args):
			return "pin", args[i+1], true
		case strings.HasPrefix(a, "--offline-pin="):
			return "pin", strings.TrimPrefix(a, "--offline-pin="), true
		case a == "--offline-unpin" && i+1 < len(args):
			return "unpin", args[i+1], true
		case strings.HasPrefix(a, "--offline-unpin="):
			return "unpin", strings.TrimPrefix(a, "--offline-unpin="), true
		case a == "--fast-delete" && i+1 < len(args):
			return "delete", args[i+1], true
		case strings.HasPrefix(a, "--fast-delete="):
			return "delete", strings.TrimPrefix(a, "--fast-delete="), true
		case a == "--open-cloud" && i+1 < len(args):
			return "open-cloud", args[i+1], true
		case strings.HasPrefix(a, "--open-cloud="):
			return "open-cloud", strings.TrimPrefix(a, "--open-cloud="), true
		}
	}
	return "", "", false
}

var fastDeleteBatch struct {
	mu    sync.Mutex
	paths []string
	timer *time.Timer
}

func (u *ui) enqueueFastDelete(targetPath string) {
	fastDeleteBatch.mu.Lock()
	defer fastDeleteBatch.mu.Unlock()
	if !slices.Contains(fastDeleteBatch.paths, targetPath) {
		fastDeleteBatch.paths = append(fastDeleteBatch.paths, targetPath)
	}
	if fastDeleteBatch.timer != nil {
		fastDeleteBatch.timer.Stop()
	}
	fastDeleteBatch.timer = time.AfterFunc(350*time.Millisecond, func() {
		fastDeleteBatch.mu.Lock()
		paths := slices.Clone(fastDeleteBatch.paths)
		fastDeleteBatch.paths = nil
		fastDeleteBatch.timer = nil
		fastDeleteBatch.mu.Unlock()
		if len(paths) > 0 {
			u.handleFastDeleteBatch(paths)
		}
	})
}

func (u *ui) handleFastDeleteBatch(paths []string) {
	if u.apis == nil || u.apis.Mounts == nil || len(paths) == 0 {
		return
	}
	names := make([]string, 0, len(paths))
	for _, p := range paths {
		n := filepath.Base(strings.TrimRight(p, `\/`))
		if n == "" || n == "." {
			n = p
		}
		names = append(names, n)
	}
	var prompt string
	if len(names) == 1 {
		prompt = fmt.Sprintf("Bạn có chắc muốn xóa nhanh \"%s\"?\n\n(Với Google Drive, mục này sẽ được chuyển vào Thùng rác trên web Drive.)", names[0])
	} else {
		preview := names
		extra := ""
		if len(preview) > 6 {
			extra = fmt.Sprintf("\n• ... và %d mục khác", len(preview)-6)
			preview = preview[:6]
		}
		prompt = fmt.Sprintf("Bạn có chắc muốn xóa nhanh %d mục đã chọn?\n\n• %s%s\n\n(Với Google Drive, các mục này sẽ được chuyển vào Thùng rác trên web Drive.)",
			len(names), strings.Join(preview, "\n• "), extra)
	}
	ok := interaction.Ask(
		interaction.Warning,
		"Xóa nhanh trên Cloud",
		prompt,
		"Xóa nhanh",
		"Hủy",
	)
	if !ok {
		return
	}
	if len(names) == 1 {
		u.notifier.send("Rclone UI — Đang xóa nhanh", fmt.Sprintf("Đang xóa %s trên Cloud...", names[0]))
	} else {
		u.notifier.send("Rclone UI — Đang xóa nhanh", fmt.Sprintf("Đang xóa song song %d mục trên Cloud...", len(names)))
	}

	if u.log != nil {
		u.log.Info("fast-delete batch confirmed", "count", len(paths), "paths", paths)
	}
	var (
		wg        sync.WaitGroup
		mu        sync.Mutex
		succeeded int
		freed     int64
		firstErr  error
	)
	for _, p := range paths {
		wg.Add(1)
		go func(target string) {
			defer wg.Done()
			res, err := u.apis.Mounts.FastDelete(context.Background(), target)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				if u.log != nil {
					u.log.Error("fast-delete failed", "path", target, "error", err)
				}
				if firstErr == nil {
					firstErr = err
				}
				return
			}
			succeeded++
			freed += res.Bytes
		}(p)
	}
	wg.Wait()

	if succeeded == 0 && firstErr != nil {
		u.notifier.send("Rclone UI — Xóa thất bại", firstErr.Error())
		return
	}
	var msg string
	if len(paths) == 1 {
		msg = fmt.Sprintf("Đã xóa xong \"%s\" trên Cloud.", names[0])
	} else {
		msg = fmt.Sprintf("Đã xóa xong %d/%d mục trên Cloud.", succeeded, len(paths))
	}
	if freed > 0 {
		msg += fmt.Sprintf(" (Dọn %s Cache)", formatOfflineBytes(freed))
	}
	if firstErr != nil {
		msg += fmt.Sprintf("\nLỗi: %v", firstErr)
	}
	u.notifier.send("Rclone UI — Đã xóa xong", msg)
}

func (u *ui) handleOfflineAction(pin bool, targetPath string) {
	if u.apis == nil || u.apis.Mounts == nil {
		return
	}
	name := filepath.Base(strings.TrimRight(targetPath, `\/`))
	if name == "" || name == "." {
		name = targetPath
	}
	if pin {
		u.notifier.send("Rclone UI — Giữ Offline", fmt.Sprintf("Đang tải vào Cache: %s...", name))
		res, err := u.apis.Mounts.PinOffline(context.Background(), targetPath)
		if err != nil {
			u.notifier.send("Rclone UI — Không thể giữ Offline", err.Error())
			return
		}
		u.notifier.send(
			"Rclone UI — Đã giữ Offline",
			fmt.Sprintf("%s (%d file, %s). Sẽ được giữ lâu dài trên máy.", res.Name, res.Files, formatOfflineBytes(res.Bytes)),
		)
		return
	}

	res, err := u.apis.Mounts.UnpinOffline(context.Background(), targetPath)
	if err != nil {
		u.notifier.send("Rclone UI — Giải phóng Cache", err.Error())
		return
	}
	u.notifier.send(
		"Rclone UI — Đã chuyển Chỉ Online",
		fmt.Sprintf("%s: đã giải phóng %s dung lượng Cache.", res.Name, formatOfflineBytes(res.Bytes)),
	)
}

func (u *ui) handleOpenCloud(targetPath string) {
	if u.apis == nil || u.apis.Mounts == nil {
		return
	}
	url, err := u.apis.Mounts.CloudWebURL(context.Background(), targetPath)
	if err != nil {
		if u.log != nil {
			u.log.Warn("open cloud url failed", "path", targetPath, "error", err)
		}
		interaction.Message(interaction.Error, "Mở link", err.Error())
		return
	}
	if u.log != nil {
		u.log.Info("open cloud url", "path", targetPath, "url", url)
	}
	if err := u.openURL(url); err != nil {
		if u.log != nil {
			u.log.Warn("open cloud url in browser failed", "url", url, "error", err)
		}
		interaction.Message(interaction.Error, "Mở link", fmt.Sprintf("Không mở được trình duyệt:\n%v\n\nLink: %s", err, url))
	}
}

func formatOfflineBytes(b int64) string {
	const (
		kb = 1024
		mb = 1024 * kb
		gb = 1024 * mb
	)
	switch {
	case b >= gb:
		return fmt.Sprintf("%.2f GB", float64(b)/float64(gb))
	case b >= mb:
		return fmt.Sprintf("%.1f MB", float64(b)/float64(mb))
	case b >= kb:
		return fmt.Sprintf("%.1f KB", float64(b)/float64(kb))
	default:
		return fmt.Sprintf("%d B", b)
	}
}

func (u *ui) hideWindows() {
	for _, w := range u.app.Window.GetAll() {
		w.Hide()
	}
}

func (u *ui) handleSignals() {
	ch := make(chan os.Signal, 2)
	signal.Notify(ch, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-ch
		u.log.Info("signal received; quitting")
		go u.quit(true)
		<-ch
		os.Exit(1)
	}()
}

func (u *ui) flags() map[string]any {
	home, _ := os.UserHomeDir()
	return map[string]any{
		"version":         version.App,
		"production":      u.production,
		"homeDir":         home,
		"dataDir":         u.dataDir,
		"defaultShortcut": launcher.DefaultShortcut,
		"systemLanguage":  i18n.System(),
		"languages":       i18n.Languages(),
		"macosMajor":      macOSMajor(),
	}
}

// linuxEnvironment works around an NVIDIA bug. With some drivers, explicit sync breaks WebKitGTK
// on X11.
func linuxEnvironment() {
	if runtime.GOOS != "linux" {
		return
	}
	_, dri := os.Stat("/dev/dri")
	if dri == nil && os.Getenv("WAYLAND_DISPLAY") == "" && os.Getenv("XDG_SESSION_TYPE") == "x11" &&
		os.Getenv("__NV_DISABLE_EXPLICIT_SYNC") == "" {
		_ = os.Setenv("__NV_DISABLE_EXPLICIT_SYNC", "1")
	}
}
