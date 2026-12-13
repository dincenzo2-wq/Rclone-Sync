package mounts

import (
	"testing"

	"github.com/rclone/rclone/fs/rc"
)

func TestSplitSourceRemoteAndPath(t *testing.T) {
	cases := []struct {
		source     string
		wantRemote string
		wantSub    string
	}{
		{"dincenzo2:", "dincenzo2", ""},
		{"dincenzo2:/01_Projects/Video/", "dincenzo2", "01_Projects/Video"},
		{"Lotus,shared_with_me=true:Team", "Lotus", "Team"},
		{"Lotus{AbC12}:/Docs", "Lotus", "Docs"},
		{"invalid", "", ""},
	}
	for _, tc := range cases {
		gotRemote, gotSub := splitSourceRemoteAndPath(tc.source)
		if gotRemote != tc.wantRemote || gotSub != tc.wantSub {
			t.Errorf("splitSourceRemoteAndPath(%q) = (%q, %q), want (%q, %q)", tc.source, gotRemote, gotSub, tc.wantRemote, tc.wantSub)
		}
	}
}

func TestDriveWebURL(t *testing.T) {
	if got := driveWebURL("1AbCdEf", false); got != "https://drive.google.com/file/d/1AbCdEf/view" {
		t.Fatalf("file URL = %q", got)
	}
	if got := driveWebURL("0ABcDeF", true); got != "https://drive.google.com/drive/folders/0ABcDeF" {
		t.Fatalf("folder URL = %q", got)
	}
}

func TestDriveRootURL(t *testing.T) {
	if got := driveRootURL("0ATeamID", "", ""); got != "https://drive.google.com/drive/folders/0ATeamID" {
		t.Fatalf("team drive root = %q", got)
	}
	if got := driveRootURL("", "1FolderID", ""); got != "https://drive.google.com/drive/folders/1FolderID" {
		t.Fatalf("root folder = %q", got)
	}
	if got := driveRootURL("", "", "true"); got != "https://drive.google.com/drive/shared-with-me" {
		t.Fatalf("shared with me = %q", got)
	}
	if got := driveRootURL("", "", ""); got != "https://drive.google.com/drive/my-drive" {
		t.Fatalf("my drive = %q", got)
	}
}

func TestParseStatItem(t *testing.T) {
	id, isDir, ok := parseStatItem(rc.Params{
		"item": map[string]any{
			"ID":    "1XyZ987",
			"IsDir": true,
		},
	})
	if !ok || id != "1XyZ987" || !isDir {
		t.Fatalf("parseStatItem = (%q, %v, %v)", id, isDir, ok)
	}
	if _, _, ok := parseStatItem(rc.Params{"item": nil}); ok {
		t.Fatal("expected ok=false for nil item")
	}
}
