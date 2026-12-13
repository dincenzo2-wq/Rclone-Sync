package mounts

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/rclone/rclone/fs/cache"
	"github.com/rclone/rclone/fs/config"
	fsops "github.com/rclone/rclone/fs/operations"
	"github.com/rclone/rclone/fs/rc"

	"github.com/rclone/rclone-ui/core/children"
	"github.com/rclone/rclone-ui/core/rclone"
)

const cloudURLTimeout = 15 * time.Second

func cfgVal(section, key string) string {
	v, _ := config.FileGetValue(section, key)
	return strings.TrimSpace(v)
}

// CloudWebURL resolves a direct web browser URL (e.g. Google Drive file/folder link)
// for a local path inside an active WinFsp or Cloud Files mount without changing any
// sharing permissions on the remote item.
func (s *Service) CloudWebURL(ctx context.Context, localPath string) (string, error) {
	cleaned := cleanLocalPath(localPath)
	if cleaned == "" {
		return "", errors.New("Đường dẫn không hợp lệ.")
	}
	c, rel := s.findAnyMountForPath(cleaned)
	if c == nil {
		return "", errors.New("Đường dẫn này không nằm trong ổ đĩa ảo đang gắn kết.")
	}
	remoteName, sourceSub := splitSourceRemoteAndPath(c.Source)
	if remoteName == "" {
		return "", errors.New("Không xác định được tài khoản Cloud của ổ đĩa này.")
	}
	if typ := cfgVal(remoteName, "type"); typ != "" && typ != "drive" {
		return "", fmt.Errorf("Tính năng mở link trực tiếp hiện hỗ trợ Google Drive (ổ này là %s).", typ)
	}

	// Root of the mount with no subfolder in the mount source -> direct root URL.
	if rel == "" && sourceSub == "" {
		return driveRootURL(
			cfgVal(remoteName, "team_drive"),
			cfgVal(remoteName, "root_folder_id"),
			cfgVal(remoteName, "shared_with_me"),
		), nil
	}

	qctx, cancel := context.WithTimeout(ctx, cloudURLTimeout)
	defer cancel()

	statFs := c.Source
	statRemote := rel
	if rel == "" && sourceSub != "" {
		statFs = remoteName + ":"
		statRemote = sourceSub
	}

	// Fast path: ask the running WinFsp rclone RC (reuses warm dir-cache & OAuth token).
	if !c.Own.cloudFiles {
		if u := c.Unit(); u != nil && u.Process() != nil {
			res, err := u.RC().Call(qctx, "operations/stat", rc.Params{
				"fs":     statFs,
				"remote": statRemote,
				"opt": rc.Params{
					"noModTime":  true,
					"noMimeType": true,
				},
			})
			if err == nil {
				id, isDir, ok := parseStatItem(res)
				if !ok {
					return "", errors.New("Không tìm thấy mục này trên Google Drive (có thể tệp chưa tải lên xong).")
				}
				if id != "" {
					return driveWebURL(id, isDir), nil
				}
			}
		}
	}

	// Fallback (Cloud Files mounts or if child RC didn't return an ID): stat in-process.
	var (
		itemID string
		isDir  bool
		found  bool
	)
	_, err := rclone.Run(qctx, rclone.CallOpts{}, func(ctx context.Context) error {
		f, err := cache.Get(ctx, statFs)
		if err != nil {
			return err
		}
		item, err := fsops.StatJSON(ctx, f, statRemote, &fsops.ListJSONOpt{
			NoModTime:  true,
			NoMimeType: true,
		})
		if err != nil {
			return err
		}
		if item == nil {
			return nil
		}
		found = true
		isDir = item.IsDir
		itemID = strings.TrimSpace(item.ID)
		return nil
	})
	if err != nil {
		return "", fmt.Errorf("Không thể lấy link Google Drive: %w", err)
	}
	if !found {
		return "", errors.New("Không tìm thấy mục này trên Google Drive (có thể tệp chưa tải lên xong).")
	}
	if itemID == "" {
		return "", errors.New("Không lấy được ID của mục này trên Google Drive.")
	}
	return driveWebURL(itemID, isDir), nil
}

func (s *Service) findAnyMountForPath(localPath string) (*child, string) {
	var best *child
	bestLen := -1
	bestRel := ""
	for _, c := range s.reg.All() {
		r, own := s.reg.View(c)
		if r.Status != children.StatusRunning {
			continue
		}
		rel, ok := matchMountRoot(localPath, own.mountPoint)
		if !ok {
			continue
		}
		if len(own.mountPoint) > bestLen {
			best = c
			bestLen = len(own.mountPoint)
			bestRel = rel
		}
	}
	return best, bestRel
}

func splitSourceRemoteAndPath(source string) (remoteName, subPath string) {
	head, rest, ok := strings.Cut(strings.TrimSpace(source), ":")
	if !ok {
		return "", ""
	}
	// Strip inline rclone option overrides such as `gdrive,shared_with_me=true` or `gdrive{abc}`.
	if idx := strings.IndexAny(head, ",{"); idx >= 0 {
		head = head[:idx]
	}
	return strings.TrimSpace(head), strings.Trim(strings.TrimSpace(rest), "/")
}

func parseStatItem(res rc.Params) (id string, isDir bool, found bool) {
	raw, ok := res["item"]
	if !ok || raw == nil {
		return "", false, false
	}
	m, ok := raw.(map[string]any)
	if !ok {
		return "", false, false
	}
	if v, ok := m["ID"].(string); ok {
		id = strings.TrimSpace(v)
	}
	if v, ok := m["IsDir"].(bool); ok {
		isDir = v
	}
	return id, isDir, true
}

func driveWebURL(id string, isDir bool) string {
	id = strings.TrimSpace(id)
	if isDir {
		return "https://drive.google.com/drive/folders/" + id
	}
	return "https://drive.google.com/file/d/" + id + "/view"
}

func driveRootURL(teamDrive, rootFolderID, sharedWithMe string) string {
	if id := strings.TrimSpace(teamDrive); id != "" {
		return "https://drive.google.com/drive/folders/" + id
	}
	if id := strings.TrimSpace(rootFolderID); id != "" {
		return "https://drive.google.com/drive/folders/" + id
	}
	if strings.EqualFold(strings.TrimSpace(sharedWithMe), "true") {
		return "https://drive.google.com/drive/shared-with-me"
	}
	return "https://drive.google.com/drive/my-drive"
}
