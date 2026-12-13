//go:build !windows

package app

func openNativeURL(_ string) error {
	return errUseDefaultBrowser
}
