package operations

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"

	"github.com/rclone/rclone/cmd/bisync/bilib"
	"github.com/rclone/rclone/fs"
	"github.com/rclone/rclone/fs/filter"
)

const deferredSuffix = ".deferred.json"

// lockedReasons are the errors a backend returns when another program has a file open in a
// way that keeps rclone from replacing it. They are temporary: the same copy succeeds once the
// program closes the file.
var lockedReasons = regexp.MustCompile(`(?i)(access is denied|being used by another process|used by another process|sharing violation|resource busy|text file busy|cannot access the file)`)

// isLockedError reports whether text is bisync's abort of a file another program had open.
func isLockedError(text string) bool {
	return lockedReasons.MatchString(text)
}

// lockedTargets returns the paths named by a locked-file error, with the file being replaced
// first. A rename error names its temporary source and then its destination; the destination is
// the file whose lock made the rename fail.
func lockedTargets(text string) []string {
	lower := strings.ToLower(text)
	at := strings.Index(lower, "rename ")
	if at >= 0 {
		rest := text[at+len("rename "):]
		if loc := lockedReasons.FindStringIndex(rest); loc != nil {
			body := strings.TrimSpace(rest[:loc[0]])
			body = strings.TrimRight(body, ": ")
			if split := secondPathStart(body); split > 0 {
				return []string{body[split+1:]}
			}
		}
	}
	var out []string
	for i := 0; i < len(text); {
		if !winPathStart(text, i) {
			i++
			continue
		}
		end := scanWinPath(text, i)
		if end > i {
			out = append(out, text[i:end])
		}
		i = max(end, i+1)
	}
	return out
}

func winPathStart(s string, i int) bool {
	if i > 0 {
		switch s[i-1] {
		case ' ', '\t', '\n', '\r', '"', '\'', '(', '[', '=':
		default:
			return false
		}
	}
	if strings.HasPrefix(s[i:], `\\?\`) || s[i] == '/' {
		return true
	}
	return i+2 < len(s) && isLetter(s[i]) && s[i+1] == ':' && (s[i+2] == '\\' || s[i+2] == '/')
}

func isLetter(b byte) bool {
	return b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
}

func secondPathStart(body string) int {
	for i := 1; i < len(body); i++ {
		if body[i] != ' ' {
			continue
		}
		rest := body[i+1:]
		if strings.HasPrefix(rest, `\\?\`) || strings.HasPrefix(rest, "/") ||
			len(rest) >= 3 && isLetter(rest[0]) && rest[1] == ':' && (rest[2] == '\\' || rest[2] == '/') {
			return i
		}
	}
	return -1
}

func scanWinPath(s string, start int) int {
	end := start
	for end < len(s) && s[end] != '\n' && s[end] != '\r' {
		// A colon after the drive's own is the separator before the reason, as in
		// `open C:\a\b: Access is denied`.
		if s[end] == ':' && end > start+1 && (end+1 == len(s) || s[end+1] == ' ') {
			break
		}
		end++
	}
	return len(strings.TrimRight(s[start:end], " \t"))
}

func isLocalFs(f fs.Fs) bool {
	return f.Name() == "local" || f.Name() == ":local"
}

// relativeToFs turns an absolute path from an error into the remote path that bisync lists.
func relativeToFs(raw string, f fs.Fs) (string, bool) {
	root := bilib.FsPath(f)
	if isLocalFs(f) {
		// The app opens local folders through the :local alias, whose FsPath is a connection
		// string such as :local://?/C:/work. Its Root is the path bisync's errors use.
		root = f.Root()
	}
	raw = cleanPath(raw)
	root = cleanPath(root)
	if raw == "" || root == "" || raw == root {
		return "", false
	}
	compareRaw, compareRoot := raw, root
	if runtime.GOOS == "windows" {
		compareRaw, compareRoot = strings.ToLower(raw), strings.ToLower(root)
	}
	prefix := compareRoot + "/"
	if !strings.HasPrefix(compareRaw, prefix) {
		return "", false
	}
	return raw[len(prefix):], true
}

func cleanPath(p string) string {
	if strings.HasPrefix(p, `\\?\UNC\`) || strings.HasPrefix(p, `//?/UNC/`) {
		p = `\\` + p[len(`\\?\UNC\`):]
	}
	p = strings.TrimPrefix(p, `\\?\`)
	p = strings.TrimPrefix(p, `//?/`)
	if p == "" {
		return ""
	}
	return filepath.ToSlash(filepath.Clean(filepath.FromSlash(strings.ReplaceAll(p, `\`, `/`))))
}

// repairMismatchedModtimes aligns modification times after bisync's final listing check
// reports a mismatch on files whose sizes match. A copy through a WinFsp mount updates the
// file's cached content but can leave the mount reporting the old modification time; setting
// it through the mount makes both sides report the same time.
func repairMismatchedModtimes(ctx context.Context, src, dst fs.Fs, rels []string) bool {
	changed := false
	for _, rel := range rels {
		s, err1 := src.NewObject(ctx, rel)
		d, err2 := dst.NewObject(ctx, rel)
		if err1 != nil || err2 != nil || s.Size() != d.Size() {
			continue
		}
		st, dt := s.ModTime(ctx), d.ModTime(ctx)
		if st.Equal(dt) {
			continue
		}
		if st.Before(dt) {
			if err := s.SetModTime(ctx, dt); err == nil {
				changed = true
			}
		} else if err := d.SetModTime(ctx, st); err == nil {
			changed = true
		}
	}
	return changed
}

// lockedRelatives finds the paths of the locked files in errText, relative to either bisync
// folder. critical is bisync's own last critical error, which has the path when the returned
// error is only "bisync aborted".
func lockedRelatives(errText, critical string, src, dst fs.Fs) []string {
	var out []string
	for _, text := range []string{critical, errText} {
		if !isLockedError(text) {
			continue
		}
		for _, raw := range lockedTargets(text) {
			for _, f := range []fs.Fs{src, dst} {
				rel, ok := relativeToFs(raw, f)
				if !ok {
					continue
				}
				rel = path.Clean(rel)
				if rel != "." && rel != ".." && !strings.HasPrefix(rel, "../") && !slices.Contains(out, rel) {
					out = append(out, rel)
				}
			}
		}
	}
	return out
}

// bisyncGlob is a filter pattern that matches exactly rel, escaping rclone's glob syntax.
func bisyncGlob(rel string) string {
	var b strings.Builder
	b.WriteByte('/')
	for _, r := range rel {
		if strings.ContainsRune(`\*?[]{}!`, r) {
			b.WriteByte('\\')
		}
		b.WriteRune(r)
	}
	return b.String()
}

func withBisyncExcludes(ctx context.Context, rels []string) (context.Context, error) {
	if len(rels) == 0 {
		return ctx, nil
	}
	ctx, f := filter.AddConfig(ctx)
	for _, rel := range rels {
		if err := f.Add(false, bisyncGlob(rel)); err != nil {
			return ctx, err
		}
	}
	return ctx, nil
}

// fsLocalPath is where rel lives on a local backend, or "" for a remote that isn't a local path.
func fsLocalPath(f fs.Fs, rel string) string {
	if !isLocalFs(f) {
		return ""
	}
	root := cleanPath(f.Root())
	if root == "" {
		return ""
	}
	return filepath.Join(filepath.FromSlash(root), filepath.FromSlash(rel))
}

// stillLocked reports whether another program still keeps rel open on either side.
func stillLocked(src, dst fs.Fs, rel string) bool {
	for _, f := range []fs.Fs{src, dst} {
		if p := fsLocalPath(f, rel); p != "" && isFileLocked(p) {
			return true
		}
	}
	return false
}

func readDeferred(base string) []string {
	if base == "" {
		return nil
	}
	raw, err := os.ReadFile(base + deferredSuffix)
	if err != nil {
		return nil
	}
	var rels []string
	if json.Unmarshal(raw, &rels) != nil {
		return nil
	}
	return rels
}

func writeDeferred(base string, rels []string) error {
	if base == "" {
		return nil
	}
	name := base + deferredSuffix
	if len(rels) == 0 {
		err := os.Remove(name)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	slices.Sort(rels)
	raw, err := json.Marshal(rels)
	if err != nil {
		return err
	}
	return os.WriteFile(name, append(raw, '\n'), 0o600)
}

// restoreListings puts back the listings that bisync renamed to .lst-err when it aborted. The
// restored lists are the last successful baseline, which the next attempt needs to keep syncing
// the other files.
func restoreListings(base string) {
	if base == "" {
		return
	}
	for _, suffix := range []string{".path1.lst", ".path2.lst"} {
		errName := base + suffix + "-err"
		if _, err := os.Stat(errName); err != nil {
			continue
		}
		_ = os.Remove(base + suffix)
		_ = os.Rename(errName, base+suffix)
	}
}

var listingName = regexp.MustCompile(`^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(".*")$`)

func listingRemote(line string) (string, bool) {
	m := listingName.FindStringSubmatch(line)
	if m == nil {
		return "", false
	}
	name, err := strconv.Unquote(m[1])
	if err != nil {
		return "", false
	}
	return name, true
}

type savedListing struct {
	file  string
	lines map[string]string
}

// snapshotListing keeps the baseline lines of rels from both current listings. The lines go back
// after a run that left rels out, so the files stay at their last synced state until they can be
// copied again.
func snapshotListing(base string, rels []string) []savedListing {
	if base == "" || len(rels) == 0 {
		return nil
	}
	var out []savedListing
	for _, suffix := range []string{".path1.lst", ".path2.lst"} {
		name := base + suffix
		raw, err := os.ReadFile(name)
		if err != nil {
			continue
		}
		saved := savedListing{file: name, lines: map[string]string{}}
		for _, line := range strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n") {
			remote, ok := listingRemote(line)
			if ok && slices.Contains(rels, remote) {
				saved.lines[remote] = line
			}
		}
		if len(saved.lines) > 0 {
			out = append(out, saved)
		}
	}
	return out
}

// restoreSavedLines puts the saved baseline lines back into the listings a filtered run wrote.
func restoreSavedLines(saved []savedListing) error {
	for _, s := range saved {
		raw, err := os.ReadFile(s.file)
		if err != nil {
			return err
		}
		present := map[string]bool{}
		text := strings.ReplaceAll(string(raw), "\r\n", "\n")
		for _, line := range strings.Split(text, "\n") {
			if remote, ok := listingRemote(line); ok {
				present[remote] = true
			}
		}
		var add []string
		for remote, line := range s.lines {
			if !present[remote] {
				add = append(add, line)
			}
		}
		if len(add) == 0 {
			continue
		}
		slices.Sort(add)
		if !strings.HasSuffix(text, "\n") {
			text += "\n"
		}
		text += strings.Join(add, "\n") + "\n"
		if err := os.WriteFile(s.file, []byte(text), 0o600); err != nil {
			return fmt.Errorf("putting a deferred file back in the listings: %w", err)
		}
	}
	return nil
}
