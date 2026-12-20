package watchers

import (
	"testing"

	"github.com/rclone/rclone-ui/core/transfers"
)

func TestRunSpecUsesDeltaPlan(t *testing.T) {
	s := &Service{}
	spec := s.runSpec(&Watcher{ID: "w1", Name: "Docs", PathA: "/a", PathB: "/b"}, &run{}, nil)
	if spec.Plan == nil || spec.Plan.RunFunc == nil {
		t.Fatalf("expected delta RunFunc plan, got %+v", spec.Plan)
	}
	if spec.Origin != (transfers.Origin{Kind: transfers.OriginWatcher, ID: "w1", Name: "Docs"}) {
		t.Fatalf("unexpected origin: %+v", spec.Origin)
	}
}

func TestQuiet(t *testing.T) {
	o := (*owner)(nil)
	for _, c := range []struct {
		mode   mode
		resync bool
		state  transfers.State
		err    string
		stats  *transfers.Summary
		quiet  bool
	}{
		{modeNormal, false, transfers.StateCompleted, "", &transfers.Summary{Checks: 3}, true},
		{modeLocalDelta, false, transfers.StateCompleted, "", &transfers.Summary{Checks: 3}, true},
		{modeNow, true, transfers.StateCompleted, "", &transfers.Summary{Checks: 3}, true},
		{modeNormal, false, transfers.StateCompleted, "", &transfers.Summary{Transfers: 1}, false},
		{modeNormal, false, transfers.StateCompleted, "", &transfers.Summary{Deletes: 1}, false},
		{modeNormal, false, transfers.StateCompleted, "", &transfers.Summary{Renames: 1}, false},
		{modeResync, true, transfers.StateCompleted, "", &transfers.Summary{Checks: 3}, false},
		{modeForce, false, transfers.StateCompleted, "", &transfers.Summary{}, false},
		{modeNormal, false, transfers.StateFailed, "couldn't connect", &transfers.Summary{}, false},
		{modeNormal, false, transfers.StateFailed, "every file was deleted on Path1 since the last sync", &transfers.Summary{}, false},
		{modeNormal, false, transfers.StateStopped, "", &transfers.Summary{}, false},
	} {
		r := &run{Mode: c.mode, Data: runData{resync: c.resync}}
		if got := o.Quiet(r, c.state, c.err, c.stats); got != c.quiet {
			t.Errorf("mode %d resync %v, %s %q %+v: quiet %v", c.mode, c.resync, c.state, c.err, c.stats, got)
		}
	}
}

func TestDeferredErrorClassification(t *testing.T) {
	for _, msg := range []string{
		"open Project.db: The process cannot access the file because it is being used by another process.",
		"rename a b: Access is denied.",
		"corrupted on transfer: md5 hashes differ src(...) vs dst(...)",
		"source file is being updated - size changed",
	} {
		if !isDeferredErr(errString(msg)) {
			t.Errorf("expected %q to be treated as deferred", msg)
		}
	}
}

type errString string

func (e errString) Error() string { return string(e) }
