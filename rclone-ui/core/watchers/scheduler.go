package watchers

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/rclone/rclone/fs"
	"github.com/rclone/rclone/fs/cache"
	"github.com/rclone/rclone/fs/walk"

	"github.com/rclone/rclone-ui/core/errs"
	"github.com/rclone/rclone-ui/core/logs"
	"github.com/rclone/rclone-ui/core/notifications"
	"github.com/rclone/rclone-ui/core/operations"
	"github.com/rclone/rclone-ui/core/rclone"
	"github.com/rclone/rclone-ui/core/runs"
	"github.com/rclone/rclone-ui/core/transfers"
)

type mode int

const (
	modeNormal mode = iota
	modeLocalDelta
	modeNow
	modeResync
	modeForce
)

type state struct {
	streak       *notifications.Streak
	failing      bool
	merge        bool
	pendingSide  string
	pendingDirty []string
	pendingFull  bool
	lastStart    time.Time
	lastRun      time.Time
}

type run = runs.Run[mode, runData]

type runData struct {
	a, b      string
	resync    bool
	sync      bool
	refilled  bool
	fastLocal bool
	dirtySide string
	dirty     []string
}

func (s *Service) stateOf(id string) *state {
	st := s.states[id]
	if st == nil {
		st = &state{streak: notifications.NewStreak(s.o.Notifier, notifications.NotificationEventWatcherFailed, &watcherDesktop)}
		s.states[id] = st
	}
	return st
}

func (s *Service) Run(ctx context.Context) {
	if s.mon != nil {
		s.mon.start(ctx)
		defer s.mon.stop()
	}
	s.tick(ctx)
	t := time.NewTicker(s.o.Tick)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.tick(ctx)
		}
	}
}

func (s *Service) tick(ctx context.Context) {
	s.runs.FreeStale(ctx)
	ws, err := s.readAll(ctx)
	if err != nil {
		if ctx.Err() == nil {
			s.log.ErrorContext(ctx, "reading the watchers", "error", err)
		}
		return
	}
	for _, w := range ws {
		if !w.Paused && w.Attention == "" {
			s.kick(w.ID, modeNormal)
		}
	}
}

func (s *Service) Shutdown() {
	if s.mon != nil {
		s.mon.stop()
	}
	s.runs.Shutdown()
}

func (s *Service) kick(id string, m mode) {
	s.mu.Lock()
	st := s.stateOf(id)
	if m == modeNormal || m == modeNow || m == modeResync || m == modeForce {
		st.pendingFull = true
		st.pendingDirty = nil
		st.pendingSide = ""
	}
	s.mu.Unlock()
	if m == modeResync || m == modeForce {
		s.runs.Queue(id, m)
	} else {
		s.runs.Kick(id, m)
	}
	if m == modeResync {
		s.changed()
	}
}

func (s *Service) cooldownLeft(id string) time.Duration {
	if s.o.Cooldown <= 0 {
		return 0
	}
	s.mu.Lock()
	var last time.Time
	if st := s.states[id]; st != nil {
		last = st.lastRun
		if st.lastStart.After(last) {
			last = st.lastStart
		}
	}
	s.mu.Unlock()
	if last.IsZero() {
		return 0
	}
	left := s.o.Cooldown - time.Since(last)
	if left <= 0 {
		return 0
	}
	return left
}

func (s *Service) kickLocal(id, side string, paths []string) {
	if len(paths) == 0 {
		s.kick(id, modeNormal)
		return
	}
	s.mu.Lock()
	st := s.stateOf(id)
	if st.pendingSide != "" && st.pendingSide != side {
		st.pendingFull = true
		st.pendingDirty = nil
		st.pendingSide = ""
	} else {
		st.pendingSide = side
		for _, p := range paths {
			if !slices.Contains(st.pendingDirty, p) {
				st.pendingDirty = append(st.pendingDirty, p)
			}
		}
		if len(st.pendingDirty) > maxFastDeltaPaths {
			st.pendingFull = true
			st.pendingDirty = nil
			st.pendingSide = ""
		}
	}
	s.mu.Unlock()
	s.runs.Kick(id, modeLocalDelta)
}

func resyncing(current map[string]runs.Status[mode], id string) bool {
	st, ok := current[id]
	return ok && (st.Mode == modeResync || st.Queued && st.Next == modeResync)
}

type owner Service

func (o *owner) Start(ctx context.Context, id string, r *run, end transfers.Owner) (transfers.Started, bool, error) {
	s := (*Service)(o)
	w, err := s.read(ctx, id)
	switch {
	case err != nil:
		if !errors.Is(err, ErrNotFound) {
			s.log.ErrorContext(ctx, "reading a watcher to run", "watcher", id, "error", err)
		}
		return transfers.Started{}, false, nil
	case r.Mode == modeNormal && w.Paused, r.Mode == modeLocalDelta && w.Paused,
		r.Mode <= modeNow && w.Attention != "",
		r.Mode == modeForce && w.Attention != AttentionDeletes && w.Attention != AttentionEmptied,
		r.Mode == modeForce && w.Attention == AttentionEmptied && w.DeletedSide == "":
		return transfers.Started{}, false, nil
	}
	s.mu.Lock()
	st := s.stateOf(id)
	merge := st.merge
	dirtySide, dirty, full := st.pendingSide, st.pendingDirty, st.pendingFull
	st.pendingSide, st.pendingDirty, st.pendingFull = "", nil, false
	if r.Mode == modeNow || r.Mode == modeResync || r.Mode == modeForce {
		// Manual runs are not throttled, and start a fresh automatic interval.
		st.lastStart, st.lastRun = time.Time{}, time.Time{}
	} else {
		st.lastStart = time.Now()
	}
	s.mu.Unlock()

	r.Data.a, r.Data.b = w.PathA, w.PathB
	if r.Mode == modeForce && w.Attention == AttentionEmptied {
		if err := s.stillEmpty(ctx, w); err != nil {
			r.Data.refilled = errors.Is(err, errRefilled)
			return transfers.Started{}, true, err
		}
		r.Data.sync = true
	}
	// A force never merges: a merge would bring back the files it is meant to delete.
	r.Data.resync = r.Mode == modeResync || (!w.Baselined || merge) && r.Mode != modeForce
	if r.Mode == modeLocalDelta && !full && !r.Data.resync && len(dirty) > 0 {
		r.Data.fastLocal = true
		r.Data.dirtySide = dirtySide
		r.Data.dirty = dirty
	}
	started, err := s.o.Transfers.Start(ctx, s.runSpec(w, r, end))
	return started, true, err
}

func (o *owner) Started(context.Context, string, *run, string) {}

func (o *owner) Refused(ctx context.Context, id string, r *run, err error) {
	now := time.Now().UnixMilli()
	o.Ended(ctx, id, r, transfers.Transfer{State: transfers.StateFailed, EndedAt: &now}.WithError(err))
}

func (o *owner) Changed() { (*Service)(o).changed() }

func (s *Service) runSpec(w *Watcher, r *run, end transfers.Owner) transfers.Spec {
	wCopy := *w
	rCopy := *r
	plan := operations.Plan{
		V:     operations.PlanVersion,
		Steps: []operations.Step{{Op: operations.OpBisync, Src: w.PathA, Dst: w.PathB}},
		RunFunc: func(ctx context.Context, rec *operations.Record) error {
			return s.runDelta(ctx, &wCopy, &rCopy, rec)
		},
	}
	return transfers.Spec{
		Form:        operations.BisyncArgs{Source: w.PathA, Destination: w.PathB}.Form(),
		Plan:        &plan,
		Sources:     []string{w.PathA},
		Destination: w.PathB,
		Origin:      transfers.Origin{Kind: transfers.OriginWatcher, ID: w.ID, Name: w.Name},
		Owner:       end,
	}
}

var errRefilled = errs.New("The folder that was empty has files again, so nothing was deleted. Resync merges the two folders and deletes nothing.")

func (s *Service) stillEmpty(ctx context.Context, w *Watcher) error {
	from := w.PathA
	if w.DeletedSide == SideB {
		from = w.PathB
	}
	var has bool
	_, err := rclone.Run(ctx, rclone.CallOpts{}, func(ctx context.Context) error {
		var err error
		has, err = hasFiles(ctx, from)
		return err
	})
	switch {
	case err != nil:
		// i18n: Why the files weren't deleted in the other folder, then the error from listing the folder.
		return errs.Errorf("The folder that was empty could not be checked, so nothing was deleted: %w", err)
	case has:
		return errRefilled
	}
	return nil
}

func hasFiles(ctx context.Context, path string) (bool, error) {
	f, err := cache.Get(ctx, path)
	if err != nil {
		return false, err
	}
	err = walk.ListR(ctx, f, "", false, -1, walk.ListObjects, func(entries fs.DirEntries) error {
		if len(entries) > 0 {
			return errFoundFile
		}
		return nil
	})
	if errors.Is(err, errFoundFile) {
		return true, nil
	}
	return false, err
}

var errFoundFile = errors.New("watchers: a file was found")

func (o *owner) Quiet(r *run, st transfers.State, errText string, s *transfers.Summary) bool {
	if !transfers.ChangedNothing(s) {
		return false
	}
	if st == transfers.StateCompleted {
		return r.Mode != modeResync && r.Mode != modeForce
	}
	return false
}

func (o *owner) Ended(ctx context.Context, id string, r *run, t transfers.Transfer) (mode, bool) {
	s := (*Service)(o)
	s.mu.Lock()
	st := s.states[id]
	if st == nil {
		s.mu.Unlock()
		return 0, false
	}
	recovered := t.State == transfers.StateCompleted && st.failing
	switch t.State {
	case transfers.StateCompleted:
		st.failing = false
		if r.Data.resync || r.Data.sync {
			st.merge = false
		}
	case transfers.StateFailed:
		st.failing = true
	}
	morePending := st.pendingFull || len(st.pendingDirty) > 0
	pendingFull := st.pendingFull
	streak := st.streak
	s.mu.Unlock()

	w, err := s.read(ctx, id)
	if err != nil {
		return 0, false
	}
	same := w.PathA == r.Data.a && w.PathB == r.Data.b
	at := time.Now().UnixMilli()
	if t.EndedAt != nil {
		at = *t.EndedAt
	}
	if r.Mode != modeNow && r.Mode != modeResync && r.Mode != modeForce {
		s.mu.Lock()
		if st := s.states[id]; st != nil {
			st.lastRun = time.UnixMilli(at)
		}
		s.mu.Unlock()
	}
	attentionChanged := false
	switch t.State {
	case transfers.StateCompleted:
		set, args := `last_run_at = ?, last_result = ?, last_error = '', deferred = ?`, []any{at, ResultSynced, deferredColumn(t.Deferred)}
		switch {
		case !transfers.ChangedNothing(t.Stats):
			set += `, last_change_at = ?, last_change_id = ?, last_transfer_id = ?`
			args = append(args, at, t.ID, t.ID)
		case !o.Quiet(r, t.State, t.Error, t.Stats):
			set += `, last_transfer_id = ?`
			args = append(args, t.ID)
		}
		if same && (r.Data.resync || r.Data.sync) {
			set += `, baselined = 1`
		}
		if same && (r.Mode == modeResync || r.Mode == modeForce || r.Data.resync) {
			if w.Attention != "" {
				attentionChanged = true
			}
			set += `, attention = '', deleted_side = ''`
		}
		s.record(ctx, id, set, args...)
		if recovered {
			streak.Up()
		}
	case transfers.StateFailed:
		set, args := `last_run_at = ?, last_result = ?, last_error = ?`, []any{at, ResultFailed, t.SavedError()}
		if t.ID != "" {
			set += `, last_transfer_id = ?`
			args = append(args, t.ID)
		}
		switch {
		case same && r.Data.refilled:
			set += `, attention = ?, deleted_side = ''`
			args = append(args, AttentionResync)
			attentionChanged = true
		case same && w.Baselined && !r.Data.resync && !r.Data.sync:
			if attention, side := troubleOf(t.Error); attention != "" {
				set += `, attention = ?, deleted_side = ?`
				args = append(args, attention, side)
				attentionChanged = true
			}
		}
		s.record(ctx, id, set, args...)
		streak.Failed(ctx, notifications.WatcherFailed{
			Name: w.Name, PathA: logs.Redact(w.PathA), PathB: logs.Redact(w.PathB), Error: logs.Redact(t.ErrorText().Local()),
		})
	}
	if attentionChanged {
		s.refreshWatches(ctx)
	}
	if t.State == transfers.StateCompleted && morePending && !w.Paused && !attentionChanged {
		if pendingFull {
			return modeNormal, true
		}
		return modeLocalDelta, true
	}
	return 0, false
}

func (s *Service) record(ctx context.Context, id, set string, args ...any) {
	if err := s.update(ctx, id, set, args...); err != nil && !errors.Is(err, ErrNotFound) {
		s.log.ErrorContext(ctx, "recording a watcher's run", "watcher", id, "error", err)
	}
}

func deferredColumn(rels []string) string {
	if len(rels) == 0 {
		return ""
	}
	raw, err := json.Marshal(rels)
	if err != nil {
		return ""
	}
	return string(raw)
}

func troubleOf(errText string) (attention, side string) {
	trouble, n := operations.BisyncTroubleOf(errText)
	switch trouble {
	case operations.TroubleDeletes, operations.TroubleEmptied:
		attention := AttentionDeletes
		if trouble == operations.TroubleEmptied {
			attention = AttentionEmptied
		}
		switch n {
		case 1:
			return attention, SideA
		case 2:
			return attention, SideB
		}
		return attention, ""
	}
	return "", ""
}

var watcherDesktop = notifications.Desktop{Route: "/watchers"}
