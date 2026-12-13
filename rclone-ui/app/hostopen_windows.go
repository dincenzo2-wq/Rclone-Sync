//go:build windows

package app

import (
	"fmt"
	"os/exec"
	"runtime"
	"syscall"

	"golang.org/x/sys/windows"
)

var (
	ole32              = windows.NewLazySystemDLL("ole32.dll")
	procCoInitializeEx = ole32.NewProc("CoInitializeEx")
	procCoUninitialize = ole32.NewProc("CoUninitialize")
)

const coinitApartmentThreaded = 0x2

// openNativeURL opens an http/https URL in the user's default browser on Windows.
// Using explorer.exe delegates directly to the interactive desktop shell (which
// always has COM initialized and foreground activation rights), avoiding silent
// failures of rundll32 or uninitialized-COM ShellExecute calls from background
// goroutines.
func openNativeURL(raw string) error {
	cmd := exec.Command("explorer.exe", raw)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if err := cmd.Start(); err == nil {
		go func() { _ = cmd.Wait() }()
		return nil
	}

	// Fallback: ShellExecuteW on a COM STA-initialized OS thread.
	errCh := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		hr, _, _ := procCoInitializeEx.Call(0, coinitApartmentThreaded)
		if hr == 0 || hr == 1 {
			defer procCoUninitialize.Call()
		}
		verb, err := windows.UTF16PtrFromString("open")
		if err != nil {
			errCh <- err
			return
		}
		target, err := windows.UTF16PtrFromString(raw)
		if err != nil {
			errCh <- err
			return
		}
		if err := windows.ShellExecute(0, verb, target, nil, nil, windows.SW_SHOWNORMAL); err != nil {
			errCh <- fmt.Errorf("ShellExecute open %s: %w", raw, err)
			return
		}
		errCh <- nil
	}()
	return <-errCh
}
