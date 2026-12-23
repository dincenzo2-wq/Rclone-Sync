package watchers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/rclone/rclone/fs"
	"github.com/rclone/rclone/fs/accounting"
	"github.com/rclone/rclone/fs/cache"
	"github.com/rclone/rclone/fs/hash"
	"github.com/rclone/rclone/fs/object"
	rcops "github.com/rclone/rclone/fs/operations"
	"github.com/rclone/rclone/fs/walk"

	"github.com/rclone/rclone-ui/core/errs"
	"github.com/rclone/rclone-ui/core/location"
	"github.com/rclone/rclone-ui/core/operations"
)

const (
	// modTimeWindowMs covers WinFsp/cloud millisecond rounding against NTFS 100 ns precision.
	modTimeWindowMs = 10
	// maxDeletePct guards against accidental mass deletions on one side wiping the other side.
	maxDeletePct = 50
	// maxFastDeltaPaths falls back to a full reconcile when a burst edits many files at once.
	maxFastDeltaPaths = 64
	// copyConcurrency controls parallel per-file transfers in a single watcher run.
	copyConcurrency = 4
)

var (
	// rclonePartial matches rclone's temporary partial upload files (e.g. "file.db.a1b2c3d4.partial").
	rclonePartial = regexp.MustCompile(`\.[0-9a-f]{8}\.partial$`)
	// sqliteJournal matches SQLite's transient rollback journal files (e.g. "Project.db-journal").
	// They are created and removed on every save and must not trigger watcher runs.
	sqliteJournal = regexp.MustCompile(`(?i)\.db-journal$`)
	// lockedRe matches errors raised when another process keeps a file open or unreplaceable.
	lockedRe = regexp.MustCompile(`(?i)(access is denied|being used by another process|used by another process|sharing violation|resource busy|text file busy|cannot access the file)`)
	// changingRe matches transient mid-write errors (such as DaVinci Resolve saving Project.db while uploading).
	changingRe = regexp.MustCompile(`(?i)(corrupted on transfer|md5 hashes differ|source file is being updated|file changed|size changed|modified during|hashes differ)`)
)

func isIgnoredRel(rel string) bool {
	base := path.Base(rel)
	return rclonePartial.MatchString(base) || sqliteJournal.MatchString(base)
}

func isLockedErr(err error) bool {
	return err != nil && lockedRe.MatchString(err.Error())
}

func isChangingErr(err error) bool {
	return err != nil && changingRe.MatchString(err.Error())
}

func isDeferredErr(err error) bool {
	return isLockedErr(err) || isChangingErr(err)
}

type objMeta struct {
	Size    int64
	MtimeMs int64
	Hash    string
	Obj     fs.Object
}

func metaOf(ctx context.Context, o fs.Object, computeHash bool) objMeta {
	m := objMeta{
		Size:    o.Size(),
		MtimeMs: o.ModTime(ctx).UnixMilli(),
		Obj:     o,
	}
	if computeHash {
		m.Hash = fastHash(ctx, o)
	}
	return m
}

func fastHash(ctx context.Context, o fs.Object) string {
	if o == nil || o.Fs() == nil {
		return ""
	}
	ft := o.Fs().Features()
	if ft != nil && ft.SlowHash {
		return ""
	}
	h, err := o.Hash(ctx, hash.MD5)
	if err != nil {
		return ""
	}
	return h
}

func absDiff(a, b int64) int64 {
	if a > b {
		return a - b
	}
	return b - a
}

func sameMeta(cur objMeta, size, mtimeMs int64, baseHash string) bool {
	if cur.Size != size {
		return false
	}
	if absDiff(cur.MtimeMs, mtimeMs) <= modTimeWindowMs {
		return true
	}
	if baseHash != "" && cur.Hash != "" && strings.EqualFold(cur.Hash, baseHash) {
		return true
	}
	return false
}

func sameObjects(ctx context.Context, a, b objMeta) bool {
	if a.Size != b.Size {
		return false
	}
	if absDiff(a.MtimeMs, b.MtimeMs) <= modTimeWindowMs {
		return true
	}
	ha, hb := a.Hash, b.Hash
	if ha == "" {
		ha = fastHash(ctx, a.Obj)
	}
	if hb == "" {
		hb = fastHash(ctx, b.Obj)
	}
	return ha != "" && hb != "" && strings.EqualFold(ha, hb)
}

func localDir(p string) (string, bool) {
	f, err := location.Split(p)
	if err != nil || f.Name != ":local" {
		return "", false
	}
	return filepath.Clean(filepath.FromSlash(f.Anchor + f.Rel)), true
}

func localFile(root, rel string) string {
	if root == "" {
		return ""
	}
	return filepath.Join(root, filepath.FromSlash(rel))
}

func isLocalLocked(root, rel string) bool {
	p := localFile(root, rel)
	return p != "" && operations.IsFileLocked(p)
}

type actionKind int

const (
	actNone actionKind = iota
	actRecordBase
	actDropBase
	actCopyAtoB
	actCopyBtoA
	actDeleteA
	actDeleteB
	actConflict
)

type syncAction struct {
	kind actionKind
	rel  string
	a    objMeta
	b    objMeta
	hasA bool
	hasB bool
}

type deltaResult struct {
	deferred []string
}

type syncCtx struct {
	s         *Service
	w         *Watcher
	r         *run
	rec       *operations.Record
	fsA, fsB  fs.Fs
	locA      string
	locB      string
	stats     *accounting.StatsInfo
	deferMu   sync.Mutex
	deferred  []string
	failMu    sync.Mutex
	failCount int
	firstFail error
}

func (sc *syncCtx) addDeferred(rel string) {
	sc.deferMu.Lock()
	defer sc.deferMu.Unlock()
	if !slices.Contains(sc.deferred, rel) {
		sc.deferred = append(sc.deferred, rel)
	}
}

func (sc *syncCtx) recordFail(srcFs, dstFs fs.Fs, rel string, size int64, err error) {
	sc.failMu.Lock()
	sc.failCount++
	if sc.firstFail == nil {
		sc.firstFail = fmt.Errorf("%s: %w", rel, err)
	}
	sc.failMu.Unlock()
	sc.rec.AddFailure(operations.Failure{
		SrcFs: fs.ConfigString(srcFs),
		DstFs: fs.ConfigString(dstFs),
		Name:  rel,
		Err:   err.Error(),
		Size:  size,
		At:    time.Now(),
	})
}

func (sc *syncCtx) markCheck(rel string) {
	if sc.stats != nil {
		sc.stats.DoneChecking(rel)
	}
}

func (sc *syncCtx) suppressLocal(side, rel string) {
	if sc.s.mon == nil {
		return
	}
	ttl := suppressTTL
	// Remote ChangeNotify reports our own uploads on a later poll, not immediately
	// like a local fsnotify event, so suppress them for longer.
	if side == SideA && sc.locA == "" || side == SideB && sc.locB == "" {
		ttl = remoteSuppressTTL
	}
	sc.s.mon.suppressFor(sc.w.ID, side, rel, ttl)
}

// runDelta executes a stateful, per-file two-way sync run backed by SQLite watcher_entries.
// Unlike rclone bisync, one locked or mid-write file is deferred individually without corrupting
// any baseline or aborting the rest of the folder.
func (s *Service) runDelta(ctx context.Context, w *Watcher, r *run, rec *operations.Record) error {
	fsA, err := cache.Get(ctx, w.PathA)
	if err != nil {
		return err
	}
	fsB, err := cache.Get(ctx, w.PathB)
	if err != nil {
		return err
	}
	locA, _ := localDir(w.PathA)
	locB, _ := localDir(w.PathB)
	sc := &syncCtx{
		s: wService(s), w: w, r: r, rec: rec,
		fsA: fsA, fsB: fsB, locA: locA, locB: locB,
		stats: accounting.Stats(ctx),
	}

	// Fast path: when fsnotify reported specific local files changed on a baselined watcher,
	// inspect and sync only those paths instead of walking the entire remote tree.
	if r.Data.fastLocal && w.Baselined && !r.Data.resync && r.Mode != modeForce && len(r.Data.dirty) > 0 && len(r.Data.dirty) <= maxFastDeltaPaths {
		handled, err := sc.runFastLocal(ctx)
		if handled {
			slices.Sort(sc.deferred)
			rec.SetDeferred(sc.deferred)
			return err
		}
		// Reset deferred if falling through to a full reconcile.
		sc.deferred = nil
	}

	return sc.runFull(ctx)
}

func wService(s *Service) *Service { return s }

func (sc *syncCtx) runFastLocal(ctx context.Context) (bool, error) {
	side := sc.r.Data.dirtySide
	paths := slices.Clone(sc.r.Data.dirty)
	// Also retry previously deferred files alongside the fresh edits.
	for _, d := range sc.w.Deferred {
		if !slices.Contains(paths, d) {
			paths = append(paths, d)
		}
	}
	if len(paths) > maxFastDeltaPaths {
		return false, nil
	}
	base, err := sc.s.loadEntries(ctx, sc.w.ID)
	if err != nil {
		return false, err
	}
	baseCount := len(base)
	var actions []syncAction
	deletes := 0
	for _, rel := range paths {
		if ctx.Err() != nil {
			return true, ctx.Err()
		}
		if rel == "" || rel == "." || isIgnoredRel(rel) {
			continue
		}
		objA, errA := sc.fsA.NewObject(ctx, rel)
		if errA != nil && !errors.Is(errA, fs.ErrorObjectNotFound) {
			// If it's a directory or transient listing issue, fall back to full reconcile.
			if errors.Is(errA, fs.ErrorIsDir) {
				return false, nil
			}
			return false, errA
		}
		objB, errB := sc.fsB.NewObject(ctx, rel)
		if errB != nil && !errors.Is(errB, fs.ErrorObjectNotFound) {
			if errors.Is(errB, fs.ErrorIsDir) {
				return false, nil
			}
			return false, errB
		}
		var a, b objMeta
		hasA, hasB := errA == nil, errB == nil
		if hasA {
			a = metaOf(ctx, objA, false)
		}
		if hasB {
			b = metaOf(ctx, objB, false)
		}
		be, inBase := base[rel]
		act := planOne(ctx, rel, a, hasA, b, hasB, be, inBase, false)
		if (side == SideA && act.kind == actDeleteB) || (side == SideB && act.kind == actDeleteA) {
			deletes++
		}
		if act.kind != actNone {
			actions = append(actions, act)
		}
	}
	// Let the full reconcile evaluate mass-delete guard accurately.
	if baseCount > 0 && deletes*100 > baseCount*maxDeletePct {
		return false, nil
	}
	if len(actions) == 0 {
		return true, nil
	}
	return true, sc.execute(ctx, actions)
}

func (sc *syncCtx) runFull(ctx context.Context) error {
	merge := sc.r.Data.resync || !sc.w.Baselined
	if sc.r.Mode == modeForce && sc.w.Attention == AttentionEmptied {
		return sc.runForceEmptied(ctx)
	}

	curA, err := listAll(ctx, sc.fsA)
	if err != nil {
		return err
	}
	curB, err := listAll(ctx, sc.fsB)
	if err != nil {
		return err
	}
	base, err := sc.s.loadEntries(ctx, sc.w.ID)
	if err != nil {
		return err
	}

	allPaths := map[string]struct{}{}
	for p := range curA {
		allPaths[p] = struct{}{}
	}
	for p := range curB {
		allPaths[p] = struct{}{}
	}
	for p := range base {
		allPaths[p] = struct{}{}
	}
	sorted := make([]string, 0, len(allPaths))
	for p := range allPaths {
		sorted = append(sorted, p)
	}
	slices.Sort(sorted)

	var actions []syncAction
	var delFromA, delFromB int
	for _, rel := range sorted {
		a, hasA := curA[rel]
		b, hasB := curB[rel]
		be, inBase := base[rel]
		act := planOne(ctx, rel, a, hasA, b, hasB, be, inBase, merge)
		if act.kind == actDeleteA {
			delFromA++
		}
		if act.kind == actDeleteB {
			delFromB++
		}
		if act.kind != actNone {
			actions = append(actions, act)
		}
		if act.kind == actNone && hasA && hasB {
			sc.markCheck(rel)
		}
	}

	// Mass-delete guard (unless merging/resyncing or explicitly forced by the user).
	if !merge && sc.r.Mode != modeForce && len(base) > 0 {
		baseCount := len(base)
		switch {
		case len(curA) == 0 && delFromB == baseCount:
			return errs.Errorf("every file was deleted on Path1 since the last sync: %d of %d files", delFromB, baseCount)
		case len(curB) == 0 && delFromA == baseCount:
			return errs.Errorf("every file was deleted on Path2 since the last sync: %d of %d files", delFromA, baseCount)
		case delFromB*100 > baseCount*maxDeletePct:
			return errs.Errorf("too many deletes on Path1: %d of %d files (>%d%%)", delFromB, baseCount, maxDeletePct)
		case delFromA*100 > baseCount*maxDeletePct:
			return errs.Errorf("too many deletes on Path2: %d of %d files (>%d%%)", delFromA, baseCount, maxDeletePct)
		}
	}

	err = sc.execute(ctx, actions)
	slices.Sort(sc.deferred)
	sc.rec.SetDeferred(sc.deferred)
	return err
}

func (sc *syncCtx) runForceEmptied(ctx context.Context) error {
	targetFs, targetLoc, targetSide := sc.fsB, sc.locB, SideB
	if sc.w.DeletedSide == SideB {
		targetFs, targetLoc, targetSide = sc.fsA, sc.locA, SideA
	}
	objs, err := listAll(ctx, targetFs)
	if err != nil {
		return err
	}
	for rel, m := range objs {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if isLocalLocked(targetLoc, rel) {
			sc.addDeferred(rel)
			continue
		}
		sc.suppressLocal(targetSide, rel)
		if err := rcops.DeleteFile(ctx, m.Obj); err != nil {
			if isDeferredErr(err) {
				sc.addDeferred(rel)
				continue
			}
			sc.recordFail(targetFs, targetFs, rel, m.Size, err)
			continue
		}
		_ = sc.s.deleteEntry(ctx, sc.w.ID, rel)
	}
	slices.Sort(sc.deferred)
	sc.rec.SetDeferred(sc.deferred)
	if sc.failCount > 0 {
		return fmt.Errorf("%d file(s) failed: %w", sc.failCount, sc.firstFail)
	}
	return nil
}

func listAll(ctx context.Context, f fs.Fs) (map[string]objMeta, error) {
	out := map[string]objMeta{}
	var mu sync.Mutex
	err := walk.ListR(ctx, f, "", false, -1, walk.ListObjects, func(entries fs.DirEntries) error {
		mu.Lock()
		defer mu.Unlock()
		for _, e := range entries {
			o, ok := e.(fs.Object)
			if !ok {
				continue
			}
			rel := o.Remote()
			if isIgnoredRel(rel) {
				continue
			}
			m := metaOf(ctx, o, false)
			// Remotes that permit duplicate directories/files (e.g. Google Drive) can yield
			// multiple entries for the same relative path; keep the newest one so an older
			// duplicate cannot trigger an endless re-upload loop.
			if prev, exists := out[rel]; exists && m.MtimeMs <= prev.MtimeMs {
				continue
			}
			out[rel] = m
		}
		return nil
	})
	if errors.Is(err, fs.ErrorDirNotFound) {
		return out, nil
	}
	return out, err
}

func planOne(ctx context.Context, rel string, a objMeta, hasA bool, b objMeta, hasB bool, base entry, inBase, merge bool) syncAction {
	if merge {
		switch {
		case hasA && !hasB:
			return syncAction{kind: actCopyAtoB, rel: rel, a: a, hasA: true}
		case !hasA && hasB:
			return syncAction{kind: actCopyBtoA, rel: rel, b: b, hasB: true}
		case hasA && hasB:
			if sameObjects(ctx, a, b) {
				if !inBase || !sameMeta(a, base.SizeA, base.MtimeA, base.HashA) || !sameMeta(b, base.SizeB, base.MtimeB, base.HashB) {
					return syncAction{kind: actRecordBase, rel: rel, a: a, b: b, hasA: true, hasB: true}
				}
				return syncAction{kind: actNone}
			}
			if a.MtimeMs >= b.MtimeMs {
				return syncAction{kind: actCopyAtoB, rel: rel, a: a, b: b, hasA: true, hasB: true}
			}
			return syncAction{kind: actCopyBtoA, rel: rel, a: a, b: b, hasA: true, hasB: true}
		default:
			if inBase {
				return syncAction{kind: actDropBase, rel: rel}
			}
			return syncAction{kind: actNone}
		}
	}

	switch {
	case hasA && !hasB:
		if !inBase {
			return syncAction{kind: actCopyAtoB, rel: rel, a: a, hasA: true}
		}
		if sameMeta(a, base.SizeA, base.MtimeA, base.HashA) {
			return syncAction{kind: actDeleteA, rel: rel, a: a, hasA: true}
		}
		// Modified on A while deleted on B: keep user's edit.
		return syncAction{kind: actCopyAtoB, rel: rel, a: a, hasA: true}

	case !hasA && hasB:
		if !inBase {
			return syncAction{kind: actCopyBtoA, rel: rel, b: b, hasB: true}
		}
		if sameMeta(b, base.SizeB, base.MtimeB, base.HashB) {
			return syncAction{kind: actDeleteB, rel: rel, b: b, hasB: true}
		}
		// Modified on B while deleted on A: keep user's edit.
		return syncAction{kind: actCopyBtoA, rel: rel, b: b, hasB: true}

	case hasA && hasB:
		if sameObjects(ctx, a, b) {
			if !inBase || !sameMeta(a, base.SizeA, base.MtimeA, base.HashA) || !sameMeta(b, base.SizeB, base.MtimeB, base.HashB) {
				return syncAction{kind: actRecordBase, rel: rel, a: a, b: b, hasA: true, hasB: true}
			}
			return syncAction{kind: actNone}
		}
		if !inBase {
			return syncAction{kind: actConflict, rel: rel, a: a, b: b, hasA: true, hasB: true}
		}
		aChanged := !sameMeta(a, base.SizeA, base.MtimeA, base.HashA)
		bChanged := !sameMeta(b, base.SizeB, base.MtimeB, base.HashB)
		switch {
		case aChanged && !bChanged:
			return syncAction{kind: actCopyAtoB, rel: rel, a: a, b: b, hasA: true, hasB: true}
		case !aChanged && bChanged:
			return syncAction{kind: actCopyBtoA, rel: rel, a: a, b: b, hasA: true, hasB: true}
		case aChanged && bChanged:
			return syncAction{kind: actConflict, rel: rel, a: a, b: b, hasA: true, hasB: true}
		default:
			// Neither side differed from baseline metadata, yet the files differ: heal by newer mtime.
			if a.MtimeMs >= b.MtimeMs {
				return syncAction{kind: actCopyAtoB, rel: rel, a: a, b: b, hasA: true, hasB: true}
			}
			return syncAction{kind: actCopyBtoA, rel: rel, a: a, b: b, hasA: true, hasB: true}
		}

	default:
		if inBase {
			return syncAction{kind: actDropBase, rel: rel}
		}
		return syncAction{kind: actNone}
	}
}

func (sc *syncCtx) execute(ctx context.Context, actions []syncAction) error {
	// Metadata-only baseline updates run first so they are persisted even if a transfer fails later.
	var transfers []syncAction
	for _, act := range actions {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		switch act.kind {
		case actRecordBase:
			if err := sc.s.upsertEntry(ctx, sc.w.ID, entry{
				Path:   act.rel,
				SizeA:  act.a.Size,
				MtimeA: act.a.MtimeMs,
				HashA:  fastHash(ctx, act.a.Obj),
				SizeB:  act.b.Size,
				MtimeB: act.b.MtimeMs,
				HashB:  fastHash(ctx, act.b.Obj),
			}); err != nil {
				return err
			}
		case actDropBase:
			if err := sc.s.deleteEntry(ctx, sc.w.ID, act.rel); err != nil {
				return err
			}
		default:
			transfers = append(transfers, act)
		}
	}

	sem := make(chan struct{}, copyConcurrency)
	var wg sync.WaitGroup
	for _, act := range transfers {
		if ctx.Err() != nil {
			break
		}
		sem <- struct{}{}
		wg.Go(func() {
			defer func() { <-sem }()
			if ctx.Err() != nil {
				return
			}
			switch act.kind {
			case actCopyAtoB:
				sc.doCopy(ctx, act.rel, sc.fsA, sc.locA, sc.fsB, sc.locB, SideB, act.a)
			case actCopyBtoA:
				sc.doCopy(ctx, act.rel, sc.fsB, sc.locB, sc.fsA, sc.locA, SideA, act.b)
			case actDeleteA:
				sc.doDelete(ctx, act.rel, sc.fsA, sc.locA, SideA, act.a)
			case actDeleteB:
				sc.doDelete(ctx, act.rel, sc.fsB, sc.locB, SideB, act.b)
			case actConflict:
				sc.doConflict(ctx, act.rel, act.a, act.b)
			}
		})
	}
	wg.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if sc.failCount > 0 {
		return fmt.Errorf("%d file(s) failed: %w", sc.failCount, sc.firstFail)
	}
	return nil
}

func (sc *syncCtx) waitStableLocal(ctx context.Context, root, rel string) bool {
	p := localFile(root, rel)
	if p == "" {
		return true
	}
	prev, err := os.Stat(p)
	if err != nil {
		return false
	}
	for _, wait := range []time.Duration{350 * time.Millisecond, 650 * time.Millisecond} {
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			return false
		case <-t.C:
		}
		cur, err := os.Stat(p)
		if err != nil {
			return false
		}
		if cur.Size() == prev.Size() && cur.ModTime().Equal(prev.ModTime()) {
			return true
		}
		prev = cur
	}
	return false
}

func (sc *syncCtx) doCopy(ctx context.Context, rel string, srcFs fs.Fs, srcLoc string, dstFs fs.Fs, dstLoc, dstSide string, srcMeta objMeta) {
	// Only check DELETE-lock on the destination side: replacing an open local file requires
	// DELETE access on Windows, while reading an open source file (such as DaVinci Resolve's
	// Project.db during Save) only needs READ access and succeeds immediately.
	if isLocalLocked(dstLoc, rel) {
		sc.addDeferred(rel)
		return
	}
	var newDst fs.Object
	var err error
	for attempt := range 2 {
		sc.suppressLocal(dstSide, rel)
		if srcMeta.Obj != nil {
			newDst, err = rcops.Copy(ctx, dstFs, nil, rel, srcMeta.Obj)
		} else {
			err = rcops.CopyFile(ctx, dstFs, srcFs, rel, rel)
		}
		if err == nil {
			break
		}
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return
		}
		if isLockedErr(err) {
			sc.addDeferred(rel)
			return
		}
		if isChangingErr(err) {
			if attempt == 0 && srcLoc != "" && sc.waitStableLocal(ctx, srcLoc, rel) {
				if snap, snapErr := sc.uploadLocalSnapshot(ctx, dstFs, srcLoc, rel); snapErr == nil {
					newDst = snap
					err = nil
					break
				}
				continue
			}
			// Still actively being rewritten by an app (e.g. DaVinci Resolve saving Project.db).
			// Leave the baseline untouched and retry cleanly on the next event or poll.
			sc.addDeferred(rel)
			return
		}
		break
	}
	if err != nil {
		sc.recordFail(srcFs, dstFs, rel, srcMeta.Size, err)
		return
	}
	sc.recordSyncedPairWith(ctx, rel, dstSide, newDst)
}

// uploadLocalSnapshot copies a local source file to a temporary snapshot while verifying its size
// and modtime stay unchanged, then uploads that immutable snapshot to dstFs. This prevents MD5
// mismatches when an app (like DaVinci Resolve) writes to Project.db again mid-upload.
func (sc *syncCtx) uploadLocalSnapshot(ctx context.Context, dstFs fs.Fs, srcLoc, rel string) (fs.Object, error) {
	srcPath := localFile(srcLoc, rel)
	before, err := os.Stat(srcPath)
	if err != nil {
		return nil, err
	}
	src, err := os.Open(srcPath)
	if err != nil {
		return nil, err
	}
	defer src.Close()

	tmp, err := os.CreateTemp("", "zcloud-snap-*")
	if err != nil {
		return nil, err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)

	n, copyErr := io.Copy(tmp, src)
	closeErr := tmp.Close()
	if copyErr != nil {
		return nil, copyErr
	}
	if closeErr != nil {
		return nil, closeErr
	}
	after, err := os.Stat(srcPath)
	if err != nil {
		return nil, err
	}
	if after.Size() != before.Size() || !after.ModTime().Equal(before.ModTime()) || n != before.Size() {
		return nil, errors.New("source file is being updated")
	}

	snap, err := os.Open(tmpPath)
	if err != nil {
		return nil, err
	}
	defer snap.Close()
	info := object.NewStaticObjectInfo(rel, before.ModTime(), n, true, nil, nil)
	return dstFs.Put(ctx, snap, info)
}

func (sc *syncCtx) doDelete(ctx context.Context, rel string, targetFs fs.Fs, targetLoc, targetSide string, targetMeta objMeta) {
	if isLocalLocked(targetLoc, rel) {
		sc.addDeferred(rel)
		return
	}
	sc.suppressLocal(targetSide, rel)
	if err := rcops.DeleteFile(ctx, targetMeta.Obj); err != nil {
		if errors.Is(err, fs.ErrorObjectNotFound) {
			_ = sc.s.deleteEntry(ctx, sc.w.ID, rel)
			return
		}
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return
		}
		if isDeferredErr(err) {
			sc.addDeferred(rel)
			return
		}
		sc.recordFail(targetFs, targetFs, rel, targetMeta.Size, err)
		return
	}
	_ = sc.s.deleteEntry(ctx, sc.w.ID, rel)
}

// doConflict resolves a two-sided edit with KeepBoth so neither side ever loses data:
// the newer file keeps the original name and the older copy is preserved under a timestamped conflict name.
func (sc *syncCtx) doConflict(ctx context.Context, rel string, a, b objMeta) {
	if isLocalLocked(sc.locA, rel) || isLocalLocked(sc.locB, rel) {
		sc.addDeferred(rel)
		return
	}
	winFs, winLoc, winSide, loseFs, loseSide, loseMeta := sc.fsA, sc.locA, SideA, sc.fsB, SideB, b
	if b.MtimeMs > a.MtimeMs {
		winFs, winLoc, winSide, loseFs, loseSide, loseMeta = sc.fsB, sc.locB, SideB, sc.fsA, SideA, a
	}
	_ = winLoc
	conflictRel := sc.pickConflictName(ctx, rel, time.UnixMilli(loseMeta.MtimeMs))

	// 1. Save the loser's version to both sides under conflictRel first (non-destructive).
	sc.suppressLocal(loseSide, conflictRel)
	if err := rcops.CopyFile(ctx, loseFs, loseFs, conflictRel, rel); err != nil {
		if isDeferredErr(err) {
			sc.addDeferred(rel)
			return
		}
		sc.recordFail(loseFs, loseFs, rel, loseMeta.Size, err)
		return
	}
	sc.suppressLocal(winSide, conflictRel)
	if err := rcops.CopyFile(ctx, winFs, loseFs, conflictRel, conflictRel); err != nil {
		if isDeferredErr(err) {
			sc.addDeferred(rel)
			return
		}
		sc.recordFail(loseFs, winFs, conflictRel, loseMeta.Size, err)
		return
	}

	// 2. Now copy the winner over the loser's original path.
	sc.suppressLocal(loseSide, rel)
	if err := rcops.CopyFile(ctx, loseFs, winFs, rel, rel); err != nil {
		if isDeferredErr(err) {
			sc.addDeferred(rel)
			return
		}
		sc.recordFail(winFs, loseFs, rel, loseMeta.Size, err)
		return
	}
	if sc.stats != nil {
		sc.stats.Renames(1)
	}
	sc.recordSyncedPair(ctx, rel)
	sc.recordSyncedPair(ctx, conflictRel)
}

func (sc *syncCtx) pickConflictName(ctx context.Context, rel string, modTime time.Time) string {
	dir, name := path.Split(rel)
	ext := path.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	stamp := modTime.Local().Format("2006-01-02 15-04-05")
	for i := 1; i < 100; i++ {
		suffix := fmt.Sprintf(" (conflict %s)", stamp)
		if i > 1 {
			suffix = fmt.Sprintf(" (conflict %s %d)", stamp, i)
		}
		cand := dir + stem + suffix + ext
		_, errA := sc.fsA.NewObject(ctx, cand)
		_, errB := sc.fsB.NewObject(ctx, cand)
		if errors.Is(errA, fs.ErrorObjectNotFound) && errors.Is(errB, fs.ErrorObjectNotFound) {
			return cand
		}
	}
	return fmt.Sprintf("%s%s (conflict %d)%s", dir, stem, time.Now().Unix(), ext)
}

func (sc *syncCtx) recordSyncedPair(ctx context.Context, rel string) {
	sc.recordSyncedPairWith(ctx, rel, "", nil)
}

func (sc *syncCtx) recordSyncedPairWith(ctx context.Context, rel, knownSide string, known fs.Object) {
	objA, errA := sc.fsA.NewObject(ctx, rel)
	objB, errB := sc.fsB.NewObject(ctx, rel)
	if known != nil {
		if knownSide == SideA && errA != nil {
			objA, errA = known, nil
		}
		if knownSide == SideB && errB != nil {
			objB, errB = known, nil
		}
	}
	if errA != nil || errB != nil || objA == nil || objB == nil {
		// Wait for the next reconcile to capture baseline if the remote is eventually consistent.
		return
	}
	_ = sc.s.upsertEntry(ctx, sc.w.ID, entry{
		Path:   rel,
		SizeA:  objA.Size(),
		MtimeA: objA.ModTime(ctx).UnixMilli(),
		HashA:  fastHash(ctx, objA),
		SizeB:  objB.Size(),
		MtimeB: objB.ModTime(ctx).UnixMilli(),
		HashB:  fastHash(ctx, objB),
	})
}
