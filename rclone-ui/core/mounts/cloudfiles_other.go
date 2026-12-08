//go:build !windows

package mounts

import (
	"context"

	"github.com/rclone/rclone-ui/core/errs"
	"github.com/rclone/rclone-ui/core/i18n"
)

func findOpenCfDriveExe(string) string { return "" }

func cloudFilesSupported(string) (bool, i18n.Text) {
	return false, i18n.M("Windows Cloud Files mode is only available on Windows.")
}

func prepareCloudFilesDir(string) error {
	return errs.New("Windows Cloud Files mode is only available on Windows.")
}

func cloudFilesDisplayName(_, _ string) string { return "" }

func cloudFilesReady(context.Context, string) (bool, error) {
	return false, errs.New("Windows Cloud Files mode is only available on Windows.")
}

func cloudFilesPending(context.Context, string) int { return 0 }

func cloudFilesPause(context.Context, string, bool) error {
	return errs.New("Windows Cloud Files mode is only available on Windows.")
}

func cloudFilesTransfers(context.Context, string) (CloudFilesTransfers, error) {
	return CloudFilesTransfers{}, nil
}

func cloudFilesPreindex(context.Context, string) *CloudFilesPreindex { return nil }

func cloudFilesLogs(int) []CloudFilesLogEntry {
	return []CloudFilesLogEntry{}
}
