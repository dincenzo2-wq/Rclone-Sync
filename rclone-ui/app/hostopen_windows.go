//go:build windows

package app

import (
	"fmt"

	"golang.org/x/sys/windows"
)

// openNativeURL opens an http/https URL using Win32 ShellExecuteW so Windows
// opens a new tab in the user's default browser (Chrome, Edge, etc.) and brings
// it to the foreground reliably even when invoked from a background process.
func openNativeURL(raw string) error {
	verb, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	target, err := windows.UTF16PtrFromString(raw)
	if err != nil {
		return err
	}
	if err := windows.ShellExecute(0, verb, target, nil, nil, windows.SW_SHOWNORMAL); err != nil {
		return fmt.Errorf("ShellExecute open %s: %w", raw, err)
	}
	return nil
}
