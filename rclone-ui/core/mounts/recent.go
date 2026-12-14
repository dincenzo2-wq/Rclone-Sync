package mounts

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

const (
	recentStoreFile  = "mount-recent.json"
	maxRecentPerKind = 50
)

func capRecentPerKind(items []CloudFilesTransfer, perKind int) []CloudFilesTransfer {
	if len(items) == 0 || perKind <= 0 {
		return items
	}
	counts := make(map[string]int, 3)
	out := make([]CloudFilesTransfer, 0, min(len(items), perKind*3))
	for _, it := range items {
		k := it.Kind
		if k == "" {
			k = "Download"
		}
		if counts[k] >= perKind {
			continue
		}
		counts[k]++
		out = append(out, it)
	}
	return out
}

type recentStore struct {
	mu    sync.Mutex
	path  string
	items []CloudFilesTransfer
	seen  map[string]struct{}
}

func newRecentStore(cacheRoot string) *recentStore {
	s := &recentStore{
		seen: make(map[string]struct{}),
	}
	if strings.TrimSpace(cacheRoot) != "" {
		s.path = filepath.Join(cacheRoot, recentStoreFile)
		s.load()
	}
	return s
}

func recentKey(item CloudFilesTransfer) string {
	return item.MountID + "|" + item.Kind + "|" + item.Path + "|" + item.Time + "|" + item.State
}

func (s *recentStore) load() {
	if s.path == "" {
		return
	}
	raw, err := os.ReadFile(s.path)
	if err != nil {
		return
	}
	var loaded []CloudFilesTransfer
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return
	}
	for _, it := range loaded {
		k := recentKey(it)
		if _, ok := s.seen[k]; ok {
			continue
		}
		s.seen[k] = struct{}{}
		s.items = append(s.items, it)
	}
	s.sortAndCapLocked()
}

func (s *recentStore) saveLocked() {
	if s.path == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return
	}
	data, err := json.Marshal(s.items)
	if err != nil {
		return
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return
	}
	_ = os.Rename(tmp, s.path)
}

func (s *recentStore) sortAndCapLocked() {
	slices.SortFunc(s.items, func(a, b CloudFilesTransfer) int {
		return strings.Compare(b.Time, a.Time)
	})
	s.items = capRecentPerKind(s.items, maxRecentPerKind)
	s.seen = make(map[string]struct{}, len(s.items))
	for _, it := range s.items {
		s.seen[recentKey(it)] = struct{}{}
	}
}

func (s *recentStore) record(items []CloudFilesTransfer) {
	if s == nil || len(items) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := false
	for _, it := range items {
		k := recentKey(it)
		if _, ok := s.seen[k]; ok {
			continue
		}
		s.seen[k] = struct{}{}
		s.items = append(s.items, it)
		changed = true
	}
	if !changed {
		return
	}
	s.sortAndCapLocked()
	s.saveLocked()
}

func (s *recentStore) list() []CloudFilesTransfer {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.items)
}

func (s *recentStore) clear() {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.items = nil
	s.seen = make(map[string]struct{})
	if s.path != "" {
		_ = os.Remove(s.path)
	}
}
