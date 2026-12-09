package mounts

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/rclone/rclone-ui/core/children"
)

func TestMatchMountRootPreservesCase(t *testing.T) {
	rel, ok := matchMountRoot(`H:\Project_ABC\Video\Clip_01.mp4`, `H:\`)
	if !ok {
		t.Fatalf("expected matchMountRoot to match")
	}
	if rel != "Project_ABC/Video/Clip_01.mp4" {
		t.Fatalf("rel = %q, want %q", rel, "Project_ABC/Video/Clip_01.mp4")
	}
}

func TestDeleteTaskTrackingInCloudFilesTransfers(t *testing.T) {
	now := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	s := New(Options{
		Now: func() time.Time { return now },
	})
	c := &children.Child[mount]{
		ID:     "m1",
		Source: "gdrive:",
		Own:    mount{mountPoint: `H:\`},
	}

	id1 := s.startDeleteTask(c, "FolderA")
	id2 := s.startDeleteTask(c, "FolderB")

	tr := s.CloudFilesTransfers(context.Background())
	if len(tr.Active) != 2 {
		t.Fatalf("active = %d, want 2", len(tr.Active))
	}

	now = now.Add(2 * time.Second)
	s.finishDeleteTask(id1, nil)
	s.finishDeleteTask(id2, errors.New("boom"))

	tr = s.CloudFilesTransfers(context.Background())
	if len(tr.Active) != 0 {
		t.Fatalf("active = %d, want 0", len(tr.Active))
	}
	if len(tr.Recent) != 2 {
		t.Fatalf("recent = %d, want 2", len(tr.Recent))
	}
	if tr.Recent[0].Kind != "Delete" || tr.Recent[0].State != "Failed" || tr.Recent[0].Problem != "boom" {
		t.Fatalf("unexpected recent[0]: %+v", tr.Recent[0])
	}
	if tr.Recent[1].Kind != "Delete" || tr.Recent[1].State != "Completed" {
		t.Fatalf("unexpected recent[1]: %+v", tr.Recent[1])
	}
}
