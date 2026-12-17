package mounts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rclone/rclone-ui/core/children"
)

func TestPreloadPathWaitsWhileGatePaused(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "movie.bin")
	data := []byte(strings.Repeat("x", 2*1024*1024))
	if err := os.WriteFile(file, data, 0o600); err != nil {
		t.Fatal(err)
	}

	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	var calls atomic.Int32
	gate := offlineGateFunc(func(ctx context.Context) error {
		if calls.Add(1) == 1 {
			entered <- struct{}{}
			select {
			case <-release:
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		return ctx.Err()
	})
	ctx := withOfflineGate(context.Background(), gate)
	type result struct {
		files int
		bytes int64
		err   error
	}
	done := make(chan result, 1)
	go func() {
		files, bytes, err := preloadPathCached(ctx, file, false, nil, nil, nil)
		done <- result{files, bytes, err}
	}()

	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("the gate was never called")
	}
	select {
	case got := <-done:
		t.Fatalf("preload finished while paused: %+v", got)
	case <-time.After(100 * time.Millisecond):
	}
	close(release)
	select {
	case got := <-done:
		if got.err != nil || got.files != 1 || got.bytes != int64(len(data)) {
			t.Fatalf("preload after resume = %+v", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("preload did not resume")
	}
}

func TestPreloadPathStreamsNestedFilesAndReportsProgress(t *testing.T) {
	root := t.TempDir()
	filesToCreate := map[string]string{
		"a.txt":          "hello",
		"sub/b.txt":      "world!",
		"sub/deep/c.bin": "0123456789",
	}
	var wantBytes int64
	for rel, content := range filesToCreate {
		p := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		wantBytes += int64(len(content))
	}

	var mu sync.Mutex
	var maxFiles int
	var maxBytes int64
	gotFiles, gotBytes, err := preloadPath(context.Background(), root, true, func(files int, bytes int64) {
		mu.Lock()
		defer mu.Unlock()
		if files > maxFiles {
			maxFiles = files
			maxBytes = bytes
		}
		if files < 0 || files > len(filesToCreate) {
			t.Errorf("progress files = %d, want 0..%d", files, len(filesToCreate))
		}
		if bytes < 0 || bytes > wantBytes {
			t.Errorf("progress bytes = %d, want 0..%d", bytes, wantBytes)
		}
	})
	if err != nil {
		t.Fatalf("preloadPath: %v", err)
	}
	if gotFiles != len(filesToCreate) || gotBytes != wantBytes {
		t.Fatalf("preloadPath = (%d, %d), want (%d, %d)", gotFiles, gotBytes, len(filesToCreate), wantBytes)
	}
	if maxFiles != len(filesToCreate) || maxBytes != wantBytes {
		t.Fatalf("final progress = (%d, %d), want (%d, %d)", maxFiles, maxBytes, len(filesToCreate), wantBytes)
	}
}

func TestPreloadPathLargeDirectoryTreeDoesNotStall(t *testing.T) {
	root := t.TempDir()
	const topDirs = 1200
	const filesPerTop = 2
	var wantFiles int
	var wantBytes int64
	for i := range topDirs {
		for j := range filesPerTop {
			dir := filepath.Join(root, fmt.Sprintf("pkg-%04d", i), fmt.Sprintf("sub-%d", j))
			if err := os.MkdirAll(dir, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, "index.js"), []byte("x"), 0o600); err != nil {
				t.Fatal(err)
			}
			wantFiles++
			wantBytes++
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	files, bytes, err := preloadPath(ctx, root, true, nil)
	if err != nil {
		t.Fatalf("preloadPath: %v", err)
	}
	if files != wantFiles || bytes != wantBytes {
		t.Fatalf("preloadPath = (%d, %d), want (%d, %d)", files, bytes, wantFiles, wantBytes)
	}
}

func TestOfflineManagerLoadKeepsDownloadingState(t *testing.T) {
	root := t.TempDir()
	cacheRoot := filepath.Join(root, "cache")
	if err := os.MkdirAll(cacheRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	store := filepath.Join(root, "offline_pins.json")
	data := `[
		{"path":"H:\\downloading","state":"downloading","pinnedAt":"2026-12-16T00:00:00Z"},
		{"path":"H:\\legacy","pinnedAt":"2026-12-16T00:00:00Z"}
	]`
	if err := os.WriteFile(store, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}

	m := newOfflineManager(cacheRoot)
	pins := m.list()
	if len(pins) != 2 {
		t.Fatalf("got %d pins, want 2", len(pins))
	}
	if pins[0].State != "downloading" {
		t.Fatalf("downloading state changed to %q on load", pins[0].State)
	}
	if pins[1].State != "offline" {
		t.Fatalf("empty state = %q, want offline", pins[1].State)
	}

	before := pins[0].UpdatedAt
	time.Sleep(5 * time.Millisecond)
	m.updateProgress(`H:\downloading`, 3, 99, 10, 500)
	updated := m.list()[0]
	if updated.Files != 3 || updated.Bytes != 99 {
		t.Fatalf("progress = (%d, %d), want (3, 99)", updated.Files, updated.Bytes)
	}
	if updated.TotalFiles != 10 || updated.TotalBytes != 500 {
		t.Fatalf("totals = (%d, %d), want (10, 500)", updated.TotalFiles, updated.TotalBytes)
	}
	if !updated.UpdatedAt.After(before) {
		t.Fatalf("updatedAt did not advance: before=%v after=%v", before, updated.UpdatedAt)
	}
}

func TestPreloadPathCachedReportsTotalsAndSkipsCachedFiles(t *testing.T) {
	root := t.TempDir()
	wantFiles := map[string]int64{
		"a.txt":          5,
		"sub/b.txt":      6,
		"sub/deep/c.bin": 10,
	}
	var wantBytes int64
	for rel, size := range wantFiles {
		p := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, make([]byte, size), 0o600); err != nil {
			t.Fatal(err)
		}
		wantBytes += size
	}

	var mu sync.Mutex
	var totalsFiles int
	var totalsBytes int64
	cachedCalls := 0
	files, bytes, err := preloadPathCached(
		context.Background(),
		root,
		true,
		func(p string) (int64, bool) {
			mu.Lock()
			defer mu.Unlock()
			cachedCalls++
			if filepath.Base(p) == "b.txt" {
				return 6, true
			}
			return 0, false
		},
		func(totalFiles int, totalBytes int64) {
			mu.Lock()
			defer mu.Unlock()
			if totalFiles > totalsFiles {
				totalsFiles = totalFiles
				totalsBytes = totalBytes
			}
		},
		func(int, int64) {},
	)
	if err != nil {
		t.Fatalf("preloadPathCached: %v", err)
	}
	if files != len(wantFiles) || bytes != wantBytes {
		t.Fatalf("preloadPathCached = (%d, %d), want (%d, %d)", files, bytes, len(wantFiles), wantBytes)
	}
	if totalsFiles != len(wantFiles) || totalsBytes != wantBytes {
		t.Fatalf("totals = (%d, %d), want (%d, %d)", totalsFiles, totalsBytes, len(wantFiles), wantBytes)
	}
	if cachedCalls == 0 {
		t.Fatal("cachedSize hook was never called")
	}
}

func TestPreloadPathSingleFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "one.txt")
	if err := os.WriteFile(p, []byte("abc"), 0o600); err != nil {
		t.Fatal(err)
	}
	files, bytes, err := preloadPath(context.Background(), p, false, nil)
	if err != nil {
		t.Fatalf("preloadPath: %v", err)
	}
	if files != 1 || bytes != 3 {
		t.Fatalf("preloadPath = (%d, %d), want (1, 3)", files, bytes)
	}
}

func TestOfflineManagerPreventsDuplicateActiveDownload(t *testing.T) {
	m := newOfflineManager(t.TempDir())
	path := `H:\Folder\Sub`
	if !m.beginDownload(path) {
		t.Fatal("first beginDownload should succeed")
	}
	if m.beginDownload(`h:/folder/sub/`) {
		t.Fatal("duplicate path should not start a second download")
	}
	if !m.downloadActive(path) {
		t.Fatal("downloadActive should report the in-flight path")
	}
	m.endDownload(path)
	if m.downloadActive(path) {
		t.Fatal("downloadActive should be false after endDownload")
	}
	if !m.beginDownload(path) {
		t.Fatal("beginDownload should succeed again after endDownload")
	}
}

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

func TestRecentStorePersistsAcrossReload(t *testing.T) {
	dir := t.TempDir()
	s1 := newRecentStore(dir)
	s1.record([]CloudFilesTransfer{
		{
			MountID:    "m1",
			Source:     "gdrive:",
			MountPoint: `H:\`,
			ID:         1,
			Kind:       "Upload",
			Path:       "Project/sfx-settings-sync.json",
			Size:       1024,
			State:      "Completed",
			Time:       "2026-12-10T10:00:00Z",
		},
	})

	s2 := newRecentStore(dir)
	got := s2.list()
	if len(got) != 1 || got[0].Path != "Project/sfx-settings-sync.json" {
		t.Fatalf("expected persisted recent item after reload, got %+v", got)
	}

	s2.clear()
	s3 := newRecentStore(dir)
	if len(s3.list()) != 0 {
		t.Fatalf("expected empty recent store after clear, got %+v", s3.list())
	}
}

func TestPreservePinnedCacheBeforeMountUpdatesATime(t *testing.T) {
	now := time.Date(2026, 12, 11, 8, 0, 0, 0, time.UTC)
	cacheDir := t.TempDir()
	s := New(Options{
		CacheRoot: cacheDir,
		Now:       func() time.Time { return now },
	})
	s.offline.add(OfflinePin{
		Path:       `H:\Music\Song.mp3`,
		MountPoint: `H:\`,
		Source:     "gdrive:",
		RelPath:    "Music/Song.mp3",
	})

	metaFile := cacheDir + "/vfsMeta/gdrive/Music/Song.mp3"
	if err := os.MkdirAll(filepath.Dir(metaFile), 0o755); err != nil {
		t.Fatal(err)
	}
	oldJSON := `{"ModTime":"2026-12-01T00:00:00Z","ATime":"2026-12-09T00:00:00Z","Size":1234,"Dirty":false}`
	if err := os.WriteFile(metaFile, []byte(oldJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	s.preservePinnedCacheBeforeMount(cacheDir, "gdrive:", `H:\`)

	raw, err := os.ReadFile(metaFile)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if doc["ATime"] != now.Format(time.RFC3339Nano) {
		t.Fatalf("ATime = %v, want %v", doc["ATime"], now.Format(time.RFC3339Nano))
	}
	if doc["ModTime"] != "2026-12-01T00:00:00Z" {
		t.Fatalf("ModTime mutated: %v", doc["ModTime"])
	}
}

func TestIsVfsFileFullyCached(t *testing.T) {
	cacheDir := t.TempDir()
	vfsFile := filepath.Join(cacheDir, "vfs", "dincenzo2", "Music", "Track.mp3")
	metaFile := filepath.Join(cacheDir, "vfsMeta", "dincenzo2", "Music", "Track.mp3")
	if err := os.MkdirAll(filepath.Dir(vfsFile), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(metaFile), 0o755); err != nil {
		t.Fatal(err)
	}

	// Missing vfs data file -> false
	if isVfsFileFullyCached(cacheDir, "dincenzo2:", "Music/Track.mp3") {
		t.Fatal("expected false when vfs data file is missing")
	}

	if err := os.WriteFile(vfsFile, []byte("audio-data"), 0o600); err != nil {
		t.Fatal(err)
	}

	// Sparse 128 B stub of a 5 MB file -> false (needs auto-heal)
	sparseMeta := `{"Size":5242880,"Rs":[{"Pos":0,"Size":128}]}`
	if err := os.WriteFile(metaFile, []byte(sparseMeta), 0o600); err != nil {
		t.Fatal(err)
	}
	if isVfsFileFullyCached(cacheDir, "dincenzo2:", "Music/Track.mp3") {
		t.Fatal("expected false for sparse 128 B stub")
	}

	// Complete file in Rs -> true
	fullMeta := `{"Size":5242880,"Rs":[{"Pos":0,"Size":5242880}]}`
	if err := os.WriteFile(metaFile, []byte(fullMeta), 0o600); err != nil {
		t.Fatal(err)
	}
	if !isVfsFileFullyCached(cacheDir, "dincenzo2:", "Music/Track.mp3") {
		t.Fatal("expected true when Rs covers full Size")
	}
}

func TestHasOfflinePinsForMount(t *testing.T) {
	s := New(Options{CacheRoot: t.TempDir()})
	s.offline.add(OfflinePin{
		Path:       `M:\Music`,
		MountPoint: `M:`,
		Source:     "dincenzo2:/",
		RelPath:    "Music",
	})
	if !s.hasOfflinePinsForMount("dincenzo2:", "M:") {
		t.Fatal("expected hasOfflinePinsForMount to match normalized source")
	}
	if s.hasOfflinePinsForMount("other:", "N:") {
		t.Fatal("expected false for unrelated mount")
	}
}

func TestInferTransferKind(t *testing.T) {
	cases := []struct {
		name        string
		srcFs       string
		dstFs       string
		mountSource string
		want        string
	}{
		{
			name:        "vfs upload standard remote",
			srcFs:       `D:\Cache\vfs\dincenzo2`,
			dstFs:       "dincenzo2:",
			mountSource: "dincenzo2:",
			want:        "Upload",
		},
		{
			name:        "vfs upload with overridden remote hash suffix",
			srcFs:       `\\?\D:\MyCache\data`,
			dstFs:       "dincenzo2{AbC12}:",
			mountSource: "dincenzo2:",
			want:        "Upload",
		},
		{
			name:        "vfs upload with comma remote options",
			srcFs:       `D:\MyCache`,
			dstFs:       "dincenzo2,chunk_size=64M:",
			mountSource: "dincenzo2:",
			want:        "Upload",
		},
		{
			name:        "vfs download nil dstFs",
			srcFs:       "dincenzo2:",
			dstFs:       "",
			mountSource: "dincenzo2:",
			want:        "Download",
		},
		{
			name:        "vfs download overridden remote nil dstFs",
			srcFs:       "dincenzo2{AbC12}:",
			dstFs:       "",
			mountSource: "dincenzo2:",
			want:        "Download",
		},
		{
			name:        "upload with empty srcFs and remote dstFs",
			srcFs:       "",
			dstFs:       "dincenzo2:",
			mountSource: "dincenzo2:",
			want:        "Upload",
		},
		{
			name:        "upload from Windows drive path without vfs in name",
			srcFs:       `D:\TempCache`,
			dstFs:       "",
			mountSource: "dincenzo2:",
			want:        "Upload",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := inferTransferKind(tc.srcFs, tc.dstFs, tc.mountSource); got != tc.want {
				t.Fatalf("inferTransferKind(%q, %q, %q) = %q, want %q", tc.srcFs, tc.dstFs, tc.mountSource, got, tc.want)
			}
		})
	}
}

func TestRecentStoreKeepsUploadsDespiteManyDownloads(t *testing.T) {
	s := newRecentStore(t.TempDir())
	s.record([]CloudFilesTransfer{
		{
			MountID: "m1",
			Kind:    "Upload",
			Path:    "Z-Station_Studio/sfx-settings-sync.json",
			State:   "Completed",
			Time:    "2026-12-14T03:00:00Z",
		},
	})
	var downloads []CloudFilesTransfer
	for i := 0; i < 65; i++ {
		downloads = append(downloads, CloudFilesTransfer{
			MountID: "m1",
			Kind:    "Download",
			Path:    filepath.ToSlash(filepath.Join("Music", "Song", time.Duration(i).String()+".mp3")),
			State:   "Completed",
			Time:    time.Date(2026, 12, 14, 3, 1, i, 0, time.UTC).Format(time.RFC3339),
		})
	}
	s.record(downloads)

	got := s.list()
	uploads, dls := 0, 0
	for _, it := range got {
		switch it.Kind {
		case "Upload":
			uploads++
		case "Download":
			dls++
		}
	}
	if uploads != 1 {
		t.Fatalf("expected upload preserved despite 65 downloads, got %d uploads", uploads)
	}
	if dls != maxRecentPerKind {
		t.Fatalf("expected downloads capped at %d, got %d", maxRecentPerKind, dls)
	}
}
