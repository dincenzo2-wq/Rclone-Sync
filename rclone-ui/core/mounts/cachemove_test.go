package mounts

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rclone/rclone-ui/core/children"
	"github.com/rclone/rclone-ui/core/errs"
	"github.com/rclone/rclone-ui/core/internal/testutil"
	"github.com/rclone/rclone-ui/core/operations"
	"github.com/rclone/rclone-ui/core/settings"
)

type cacheMoveEnv struct {
	t         *testing.T
	f         *fixture
	settings  *settings.Service
	oldDir    string
	explicit  operations.MountArgs
	inherited operations.MountArgs
}

func newCacheMoveEnv(t *testing.T) *cacheMoveEnv {
	t.Helper()
	var svc *settings.Service
	oldDir := filepath.Join(t.TempDir(), "old-cache")
	f := newFixture(t, fixtureOpts{tweak: func(o *Options) {
		o.MountCache = func(ctx context.Context) operations.MountCache {
			if svc == nil {
				return operations.MountCache{}
			}
			st, err := svc.Get(ctx)
			if err != nil {
				return operations.MountCache{}
			}
			return operations.MountCache{Dir: st.Mounts.CacheDir}
		}
	}})
	svc = settings.New(f.db, f.bus)
	svc.OnCacheDirChange(f.s.PrepareCacheDirChange)
	if _, _, err := svc.Update(f.ctx, settings.Patch{MountCacheDir: &oldDir}); err != nil {
		t.Fatalf("setting the old cache folder: %v", err)
	}

	env := &cacheMoveEnv{t: t, f: f, settings: svc, oldDir: oldDir}
	src1, mp1 := f.place("one")
	env.explicit = operations.MountArgs{Source: src1, Destination: mp1, Options: operations.Groups{CacheDir: oldDir}}
	src2, mp2 := f.place("two")
	env.inherited = operations.MountArgs{Source: src2, Destination: mp2}
	return env
}

func writeCacheFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func (e *cacheMoveEnv) populateOldDir() {
	e.t.Helper()
	writeCacheFile(e.t, filepath.Join(e.oldDir, "vfs", "place", "file.bin"), "vfs-data")
	writeCacheFile(e.t, filepath.Join(e.oldDir, "vfsMeta", "place", "file.json"), `{"Dirty":false}`)
	writeCacheFile(e.t, filepath.Join(e.oldDir, "conflicts", "note.txt"), "conflict")
	writeCacheFile(e.t, filepath.Join(e.oldDir, "unrelated.txt"), "keep me")
}

func (e *cacheMoveEnv) waitForMounts(n int, folder string) {
	e.t.Helper()
	testutil.Eventually(e.t, 30*time.Second, "the mounts to run on the expected cache folder", func() bool {
		all := e.f.s.reg.All()
		if len(all) != n {
			return false
		}
		for _, c := range all {
			r, _ := e.f.s.reg.View(c)
			if r.Status != children.StatusRunning || c.Own.folder != folder {
				return false
			}
		}
		return true
	})
}

func (e *cacheMoveEnv) insertAutomount(id, options string) {
	e.t.Helper()
	e.f.exec(`INSERT INTO automounts (id, remote, remote_path, mount_point, options, enabled, created_at)
		VALUES (?, 'remote', '', ?, ?, 1, 1)`, id, "X-"+id, options)
}

func automountOptions(t *testing.T, f *fixture, id string) map[string]any {
	t.Helper()
	var raw string
	if err := f.db.Read(context.Background(), func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT options FROM automounts WHERE id = ?`, id).Scan(&raw)
	}); err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatalf("options of %s: %v (%s)", id, err, raw)
	}
	return out
}

func TestCacheDirMoveSameDisk(t *testing.T) {
	env := newCacheMoveEnv(t)
	e := env
	if _, got := e.f.start(e.explicit); got.State != string(children.StatusRunning) {
		t.Fatalf("explicit mount: %+v", got)
	}
	if _, got := e.f.start(e.inherited); got.State != string(children.StatusRunning) {
		t.Fatalf("inherited mount: %+v", got)
	}
	e.populateOldDir()
	opts, err := json.Marshal(map[string]any{
		"cacheDir": e.oldDir,
		"vfs":      map[string]any{"vfs_cache_mode": "full"},
	})
	if err != nil {
		t.Fatal(err)
	}
	e.insertAutomount("matching", string(opts))
	e.insertAutomount("other", `{"cacheDir":"`+filepath.ToSlash(filepath.Join(t.TempDir(), "other"))+`"}`)

	newDir := filepath.Join(t.TempDir(), "new-cache")
	oldMounts := e.f.s.List()
	_, _, err = e.settings.Update(e.f.ctx, settings.Patch{MountCacheDir: &newDir})
	if err != nil {
		t.Fatalf("moving the cache folder: %v", err)
	}

	for _, rel := range []string{
		filepath.Join("vfs", "place", "file.bin"),
		filepath.Join("vfsMeta", "place", "file.json"),
		filepath.Join("conflicts", "note.txt"),
	} {
		if got := readFile(t, filepath.Join(newDir, rel)); got == "" {
			t.Fatalf("%s is empty", rel)
		}
		if _, err := os.Stat(filepath.Join(e.oldDir, rel)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("old %s still exists: %v", rel, err)
		}
	}
	if got := readFile(t, filepath.Join(e.oldDir, "unrelated.txt")); got != "keep me" {
		t.Fatalf("unrelated file changed: %q", got)
	}

	e.waitForMounts(2, newDir)
	for _, m := range e.f.s.List() {
		for _, old := range oldMounts {
			if m.ID == old.ID {
				t.Fatalf("mount %s was not restarted", m.ID)
			}
		}
	}

	st, err := e.settings.Get(e.f.ctx)
	if err != nil || st.Mounts.CacheDir != newDir {
		t.Fatalf("saved settings %+v, %v", st.Mounts, err)
	}
	matching := automountOptions(t, e.f, "matching")
	if _, ok := matching["cacheDir"]; ok {
		t.Fatalf("the matching automount kept its old cacheDir: %+v", matching)
	}
	if matching["vfs"] == nil {
		t.Fatalf("the matching automount lost its other options: %+v", matching)
	}
	other := automountOptions(t, e.f, "other")
	if _, ok := other["cacheDir"]; !ok {
		t.Fatalf("another automount's cacheDir was changed: %+v", other)
	}
}

func TestCacheDirMoveRefusesDestinationWithCache(t *testing.T) {
	env := newCacheMoveEnv(t)
	e := env
	m, got := e.f.start(e.explicit)
	if got.State != string(children.StatusRunning) {
		t.Fatalf("mount: %+v", got)
	}
	e.populateOldDir()

	newDir := filepath.Join(t.TempDir(), "new-cache")
	writeCacheFile(t, filepath.Join(newDir, "vfs", "already.bin"), "do not overwrite")
	_, _, err := e.settings.Update(e.f.ctx, settings.Patch{MountCacheDir: &newDir})
	inv, ok := err.(*errs.FieldError)
	if !ok || inv.Field != "mounts.cache_dir" {
		t.Fatalf("got %T %v, want a mounts.cache_dir field error", err, err)
	}
	if got := readFile(t, filepath.Join(newDir, "vfs", "already.bin")); got != "do not overwrite" {
		t.Fatalf("destination file changed: %q", got)
	}
	if got := readFile(t, filepath.Join(e.oldDir, "vfs", "place", "file.bin")); got != "vfs-data" {
		t.Fatalf("old file changed: %q", got)
	}
	if list := e.f.s.List(); len(list) != 1 || list[0].ID != m.ID || list[0].State != children.StatusRunning {
		t.Fatalf("the running mount was disturbed: %+v", list)
	}
	if st, _ := e.settings.Get(e.f.ctx); st.Mounts.CacheDir != e.oldDir {
		t.Fatalf("saved cache folder changed to %q", st.Mounts.CacheDir)
	}

	nested := filepath.Join(e.oldDir, "inside")
	_, _, err = e.settings.Update(e.f.ctx, settings.Patch{MountCacheDir: &nested})
	if inv, ok := err.(*errs.FieldError); !ok || inv.Field != "mounts.cache_dir" {
		t.Fatalf("nested destination: got %T %v", err, err)
	}
}

func TestCacheDirMoveRollback(t *testing.T) {
	env := newCacheMoveEnv(t)
	e := env
	if _, got := e.f.start(e.inherited); got.State != string(children.StatusRunning) {
		t.Fatalf("mount: %+v", got)
	}
	e.populateOldDir()
	e.insertAutomount("matching", `{"cacheDir":`+cacheJSON(t, e.oldDir)+`}`)

	newDir := filepath.Join(t.TempDir(), "new-cache")
	ch, err := e.f.s.PrepareCacheDirChange(e.f.ctx, e.oldDir, newDir)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	if len(e.f.s.List()) != 0 {
		t.Fatalf("mounts still running after prepare: %+v", e.f.s.List())
	}
	if _, err := os.Stat(filepath.Join(newDir, "vfs", "place", "file.bin")); err != nil {
		t.Fatalf("cache did not move in prepare: %v", err)
	}

	boom := errors.New("the settings could not be saved")
	err = e.f.db.Write(e.f.ctx, func(tx *sql.Tx) error {
		if err := ch.ApplyTx(e.f.ctx, tx); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("transaction: %v", err)
	}
	ch.Rollback(context.Background())

	if got := readFile(t, filepath.Join(e.oldDir, "vfs", "place", "file.bin")); got != "vfs-data" {
		t.Fatalf("old cache not restored: %q", got)
	}
	if _, err := os.Stat(filepath.Join(newDir, "vfs")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("new cache left behind: %v", err)
	}
	e.waitForMounts(1, e.oldDir)
	opts := automountOptions(t, e.f, "matching")
	if _, ok := opts["cacheDir"]; !ok {
		t.Fatalf("the automount change was not rolled back: %+v", opts)
	}
}

func TestCacheDirMoveValidatesDestination(t *testing.T) {
	env := newCacheMoveEnv(t)
	e := env
	m, got := e.f.start(e.explicit)
	if got.State != string(children.StatusRunning) {
		t.Fatalf("mount: %+v", got)
	}
	e.populateOldDir()

	refused := func(name, dir string) {
		t.Helper()
		_, _, err := e.settings.Update(e.f.ctx, settings.Patch{MountCacheDir: &dir})
		inv, ok := err.(*errs.FieldError)
		if !ok || inv.Field != "mounts.cache_dir" {
			t.Fatalf("%s: got %T %v, want a mounts.cache_dir field error", name, err, err)
		}
		if st, _ := e.settings.Get(e.f.ctx); st.Mounts.CacheDir != e.oldDir {
			t.Fatalf("%s: saved cache folder changed to %q", name, st.Mounts.CacheDir)
		}
		if list := e.f.s.List(); len(list) != 1 || list[0].ID != m.ID || list[0].State != children.StatusRunning {
			t.Fatalf("%s: the running mount was disturbed: %+v", name, list)
		}
	}

	refused("relative path", filepath.Join("relative", "cache"))
	refused("parent of the old folder", filepath.Dir(e.oldDir))
	refused("old folder inside the destination", filepath.Join(e.oldDir, "nested"))

	asFile := filepath.Join(t.TempDir(), "a-file")
	writeCacheFile(t, asFile, "not a folder")
	refused("a file", asFile)

	if got := readFile(t, filepath.Join(e.oldDir, "vfs", "place", "file.bin")); got != "vfs-data" {
		t.Fatalf("old cache changed: %q", got)
	}
}

func TestCacheDirMoveReplacesEmptyCacheFolders(t *testing.T) {
	env := newCacheMoveEnv(t)
	e := env
	if _, got := e.f.start(e.inherited); got.State != string(children.StatusRunning) {
		t.Fatalf("mount: %+v", got)
	}
	e.populateOldDir()

	newDir := filepath.Join(t.TempDir(), "new-cache")
	if err := os.MkdirAll(filepath.Join(newDir, "vfs"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(newDir, "vfsMeta"), 0o700); err != nil {
		t.Fatal(err)
	}

	if _, _, err := e.settings.Update(e.f.ctx, settings.Patch{MountCacheDir: &newDir}); err != nil {
		t.Fatalf("moving into a folder with empty cache folders: %v", err)
	}
	if got := readFile(t, filepath.Join(newDir, "vfs", "place", "file.bin")); got != "vfs-data" {
		t.Fatalf("moved file = %q", got)
	}
	if got := readFile(t, filepath.Join(newDir, "vfsMeta", "place", "file.json")); got != `{"Dirty":false}` {
		t.Fatalf("moved meta = %q", got)
	}
	if _, err := os.Stat(filepath.Join(e.oldDir, "vfs")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old vfs left behind: %v", err)
	}
}

func TestCacheDirSameFolderIsNoOp(t *testing.T) {
	env := newCacheMoveEnv(t)
	e := env
	m, got := e.f.start(e.explicit)
	if got.State != string(children.StatusRunning) {
		t.Fatalf("mount: %+v", got)
	}
	e.populateOldDir()

	same := e.oldDir + string(os.PathSeparator)
	if _, _, err := e.settings.Update(e.f.ctx, settings.Patch{MountCacheDir: &same}); err != nil {
		t.Fatalf("saving the same cache folder: %v", err)
	}
	if list := e.f.s.List(); len(list) != 1 || list[0].ID != m.ID || list[0].State != children.StatusRunning {
		t.Fatalf("the mount was restarted for the same folder: %+v", list)
	}
	if got := readFile(t, filepath.Join(e.oldDir, "vfs", "place", "file.bin")); got != "vfs-data" {
		t.Fatalf("old cache changed: %q", got)
	}
}

func TestCacheDirClearLeavesOldFolderAndUsesPerDriveCache(t *testing.T) {
	env := newCacheMoveEnv(t)
	e := env
	if _, got := e.f.start(e.explicit); got.State != string(children.StatusRunning) {
		t.Fatalf("mount: %+v", got)
	}
	writeCacheFile(t, filepath.Join(e.oldDir, "vfs", "place", "file.bin"), "old")
	e.insertAutomount("matching", `{"cacheDir":`+cacheJSON(t, e.oldDir)+`}`)

	empty := ""
	if _, _, err := e.settings.Update(e.f.ctx, settings.Patch{MountCacheDir: &empty}); err != nil {
		t.Fatalf("clearing the shared folder: %v", err)
	}
	if got := readFile(t, filepath.Join(e.oldDir, "vfs", "place", "file.bin")); got != "old" {
		t.Fatalf("old shared cache changed: %q", got)
	}
	testutil.Eventually(t, 30*time.Second, "the mount to run on a per-drive cache", func() bool {
		all := e.f.s.reg.All()
		if len(all) != 1 {
			return false
		}
		r, _ := e.f.s.reg.View(all[0])
		return r.Status == children.StatusRunning && all[0].Own.folder != e.oldDir &&
			strings.HasPrefix(all[0].Own.folder, filepath.Join(e.f.cache, "vfs")+string(filepath.Separator))
	})
	opts := automountOptions(t, e.f, "matching")
	if _, ok := opts["cacheDir"]; ok {
		t.Fatalf("the automount kept its old cacheDir: %+v", opts)
	}
}

func cacheJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestCopyCacheTreeAndVerify(t *testing.T) {
	src := filepath.Join(t.TempDir(), "src")
	dst := filepath.Join(t.TempDir(), "dst")
	writeCacheFile(t, filepath.Join(src, "a", "one.bin"), "12345")
	writeCacheFile(t, filepath.Join(src, "b", "two.txt"), "abcdef")
	if err := copyCacheTree(context.Background(), src, dst); err != nil {
		t.Fatal(err)
	}
	if err := verifyCacheCopy(context.Background(), src, dst); err != nil {
		t.Fatal(err)
	}
	if got := readFile(t, filepath.Join(dst, "a", "one.bin")); got != "12345" {
		t.Fatalf("copied file = %q", got)
	}
	writeCacheFile(t, filepath.Join(dst, "b", "two.txt"), "short")
	if err := verifyCacheCopy(context.Background(), src, dst); err == nil {
		t.Fatal("verify accepted a different size")
	}
	writeCacheFile(t, filepath.Join(dst, "b", "two.txt"), "abcdef")
	if err := verifyCacheCopy(context.Background(), src, dst); err != nil {
		t.Fatalf("verify after restoring the file: %v", err)
	}
	if err := os.Chtimes(filepath.Join(dst, "b", "two.txt"), time.Unix(1, 0), time.Unix(1, 0)); err != nil {
		t.Fatal(err)
	}
	if err := verifyCacheCopy(context.Background(), src, dst); err == nil {
		t.Fatal("verify accepted a different modification time")
	}
	writeCacheFile(t, filepath.Join(dst, "extra.bin"), "extra")
	if err := verifyCacheCopy(context.Background(), src, dst); err == nil {
		t.Fatal("verify accepted an extra file")
	}
	free, ok, err := diskFree(t.TempDir())
	if err != nil || !ok || free <= 0 {
		t.Fatalf("diskFree = %d, %v, %v", free, ok, err)
	}
}

