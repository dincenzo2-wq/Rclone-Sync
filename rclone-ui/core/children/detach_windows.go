//go:build windows

package children

import (
	"io"
	"os"
	"path/filepath"
)

// detachedMountExe returns a copy of exe inside runDir (rcui-mount.exe) so that
// detached WinFsp mount processes do not lock the installed rcui.exe during
// in-place updates. If rcui-mount.exe is already locked by a running mount, it
// is reused as-is until no mount holds it open.
func detachedMountExe(runDir, exe string) string {
	if runDir == "" || exe == "" {
		return exe
	}
	dst := filepath.Join(runDir, "rcui-mount.exe")
	srcInfo, err := os.Stat(exe)
	if err != nil {
		return exe
	}
	if dstInfo, err := os.Stat(dst); err == nil {
		if dstInfo.Size() == srcInfo.Size() && dstInfo.ModTime().Equal(srcInfo.ModTime()) {
			return dst
		}
	}
	if err := copyFileAtomicOrInPlace(exe, dst, srcInfo); err != nil {
		// Likely locked by an already-running detached mount; reuse existing copy if present.
		if _, statErr := os.Stat(dst); statErr == nil {
			return dst
		}
		return exe
	}
	return dst
}

func copyFileAtomicOrInPlace(src, dst string, srcInfo os.FileInfo) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()

	tmp := dst + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	_ = os.Chtimes(tmp, srcInfo.ModTime(), srcInfo.ModTime())
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
