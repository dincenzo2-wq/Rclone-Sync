package mounts

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/Microsoft/go-winio"

	"github.com/rclone/rclone-ui/core/i18n"
)

const openCfDriveExe = "OpenCfDrive.Service.exe"

func findOpenCfDriveExe(mainExe string) string {
	var candidates []string
	if mainExe != "" {
		dir := filepath.Dir(mainExe)
		candidates = append(candidates,
			filepath.Join(dir, "bin", "opencfdrive", openCfDriveExe),
			filepath.Join(dir, "bin", openCfDriveExe),
			filepath.Join(dir, openCfDriveExe),
		)
	}
	candidates = append(candidates,
		filepath.Join("build", "bin", "windows-amd64", "bin", "opencfdrive", openCfDriveExe),
		filepath.Join("build", "bin", "windows-amd64", "bin", openCfDriveExe),
	)
	for _, p := range candidates {
		if fi, err := os.Stat(p); err == nil && !fi.IsDir() {
			return p
		}
	}
	return ""
}

func cloudFilesSupported(mainExe string) (bool, i18n.Text) {
	if findOpenCfDriveExe(mainExe) == "" {
		return false, i18n.M("OpenCfDrive.Service.exe was not found next to the app.")
	}
	return true, i18n.Text{}
}

func prepareCloudFilesDir(path string) error {
	if fi, err := os.Lstat(path); err == nil {
		if isLink(fi, true) {
			return errLink
		}
		if !fi.IsDir() {
			return errNotADirectory
		}
		return nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := os.MkdirAll(path, 0o777); err != nil {
		return errMkdir
	}
	return nil
}

func cloudFilesDisplayName(source, mountPoint string) string {
	base := filepath.Base(filepath.Clean(mountPoint))
	if base == "" || base == "." || base == string(filepath.Separator) {
		return strings.TrimSuffix(source, ":")
	}
	return fmt.Sprintf("Z-Cloud - %s", base)
}

func cloudFilesPipeName(syncRoot string) string {
	full, err := filepath.Abs(syncRoot)
	if err != nil {
		full = filepath.Clean(syncRoot)
	}
	full = strings.TrimRight(full, `\/`)
	sum := sha256.Sum256([]byte(strings.ToLower(full)))
	return "opencfdrive-" + hex.EncodeToString(sum[:])[:16]
}

type cfStatus struct {
	State      string `json:"State"`
	Detail     string `json:"Detail"`
	Registered bool   `json:"Registered"`
	Connected  bool   `json:"Connected"`
	Activity   *struct {
		Sending int `json:"Sending"`
		Waiting int `json:"Waiting"`
	} `json:"Activity"`
	Preindex *struct {
		State          string `json:"State"`
		ItemsIndexed   int64  `json:"ItemsIndexed"`
		FilesIndexed   int64  `json:"FilesIndexed"`
		FoldersIndexed int64  `json:"FoldersIndexed"`
		FoldersPending int    `json:"FoldersPending"`
		ErrorsCount    int    `json:"ErrorsCount"`
		FailedFolders  []struct {
			Path   string `json:"Path"`
			Reason string `json:"Reason"`
		} `json:"FailedFolders"`
	} `json:"Preindex"`
}

func sendCloudFilesCommand(ctx context.Context, syncRoot, cmd string) ([]byte, error) {
	pipePath := `\\.\pipe\` + cloudFilesPipeName(syncRoot)
	conn, err := winio.DialPipeContext(ctx, pipePath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
	}
	if _, err := conn.Write([]byte(cmd + "\n")); err != nil {
		return nil, err
	}
	return bufio.NewReader(conn).ReadBytes('\n')
}

func queryCloudFilesStatus(ctx context.Context, syncRoot string) (*cfStatus, error) {
	line, err := sendCloudFilesCommand(ctx, syncRoot, "status")
	if err != nil {
		return nil, err
	}
	var st cfStatus
	if err := json.Unmarshal(line, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

func cloudFilesPause(ctx context.Context, syncRoot string, paused bool) error {
	cmd := "resume"
	if paused {
		cmd = "pause"
	}
	_, err := sendCloudFilesCommand(ctx, syncRoot, cmd)
	return err
}

func cloudFilesReady(ctx context.Context, syncRoot string) (bool, error) {
	st, err := queryCloudFilesStatus(ctx, syncRoot)
	if err != nil {
		return false, nil
	}
	switch st.State {
	case "Failed", "Unavailable":
		if st.Detail != "" {
			return false, errors.New(st.Detail)
		}
		return false, errors.New("Windows Cloud Files could not connect this folder.")
	case "Syncing", "Offline", "Paused":
		return true, nil
	default:
		if st.Registered && st.Connected {
			return true, nil
		}
		return false, nil
	}
}

func cloudFilesPending(ctx context.Context, syncRoot string) int {
	st, err := queryCloudFilesStatus(ctx, syncRoot)
	if err != nil || st.Activity == nil {
		return 0
	}
	return st.Activity.Sending + st.Activity.Waiting
}

func cloudFilesPreindex(ctx context.Context, syncRoot string) *CloudFilesPreindex {
	st, err := queryCloudFilesStatus(ctx, syncRoot)
	if err != nil || st.Preindex == nil {
		return nil
	}
	var failed []CloudFilesPreindexError
	if len(st.Preindex.FailedFolders) > 0 {
		failed = make([]CloudFilesPreindexError, 0, len(st.Preindex.FailedFolders))
		for _, item := range st.Preindex.FailedFolders {
			failed = append(failed, CloudFilesPreindexError{
				Path:   item.Path,
				Reason: item.Reason,
			})
		}
	}
	return &CloudFilesPreindex{
		State:          st.Preindex.State,
		ItemsIndexed:   st.Preindex.ItemsIndexed,
		FilesIndexed:   st.Preindex.FilesIndexed,
		FoldersIndexed: st.Preindex.FoldersIndexed,
		FoldersPending: st.Preindex.FoldersPending,
		ErrorsCount:    st.Preindex.ErrorsCount,
		FailedFolders:  failed,
	}
}

func cloudFilesTransfers(ctx context.Context, syncRoot string) (CloudFilesTransfers, error) {
	line, err := sendCloudFilesCommand(ctx, syncRoot, "transfers")
	if err != nil {
		return CloudFilesTransfers{}, err
	}
	var raw struct {
		Active []CloudFilesTransfer `json:"Active"`
		Recent []CloudFilesTransfer `json:"Recent"`
	}
	if err := json.Unmarshal(line, &raw); err != nil {
		return CloudFilesTransfers{}, err
	}
	return CloudFilesTransfers{Active: raw.Active, Recent: raw.Recent}, nil
}

func cloudFilesLogs(limit int) []CloudFilesLogEntry {
	if limit <= 0 {
		limit = 100
	}
	localAppData := os.Getenv("LOCALAPPDATA")
	if localAppData == "" {
		return []CloudFilesLogEntry{}
	}
	logsDir := filepath.Join(localAppData, "OpenCfDrive", "logs")
	matches, err := filepath.Glob(filepath.Join(logsDir, "opencfdrive-*-rclone.log"))
	if err != nil || len(matches) == 0 {
		return []CloudFilesLogEntry{}
	}
	sort.Slice(matches, func(i, j int) bool {
		fi, ei := os.Stat(matches[i])
		fj, ej := os.Stat(matches[j])
		if ei != nil || ej != nil {
			return matches[i] > matches[j]
		}
		return fi.ModTime().After(fj.ModTime())
	})

	entries := make([]CloudFilesLogEntry, 0, limit)
	for _, logPath := range matches {
		f, err := os.Open(logPath)
		if err != nil {
			continue
		}
		var fileEntries []CloudFilesLogEntry
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if len(line) < 28 {
				continue
			}
			// rclone format: "2026/12/08 16:09:18 ERROR : message"
			rest := line[20:]
			var level, msg string
			switch {
			case strings.HasPrefix(rest, "ERROR"):
				level = "ERROR"
			case strings.HasPrefix(rest, "WARNING"):
				level = "WARNING"
			case strings.HasPrefix(rest, "NOTICE"):
				level = "NOTICE"
			default:
				continue
			}
			if idx := strings.Index(rest, ":"); idx >= 0 {
				msg = strings.TrimSpace(rest[idx+1:])
			} else {
				msg = strings.TrimSpace(rest)
			}
			fileEntries = append(fileEntries, CloudFilesLogEntry{
				Time:    line[:19],
				Level:   level,
				Message: msg,
				File:    logPath,
			})
		}
		_ = f.Close()
		for i := len(fileEntries) - 1; i >= 0 && len(entries) < limit; i-- {
			entries = append(entries, fileEntries[i])
		}
		if len(entries) >= limit {
			break
		}
	}
	return entries
}
