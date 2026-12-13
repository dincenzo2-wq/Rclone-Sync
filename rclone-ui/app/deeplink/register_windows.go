package deeplink

import (
	"fmt"

	"golang.org/x/sys/windows/registry"
)

// Register makes exe open rclone:// links for this user (in HKCU\Software\Classes\rclone).
func Register(exe string) error {
	root, _, err := registry.CreateKey(registry.CURRENT_USER, `Software\Classes\`+Scheme, registry.ALL_ACCESS)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	if err := root.SetStringValue("", "URL:"+Scheme+" protocol"); err != nil {
		return err
	}
	if err := root.SetStringValue("URL Protocol", ""); err != nil {
		return err
	}
	icon, _, err := registry.CreateKey(root, "DefaultIcon", registry.ALL_ACCESS)
	if err != nil {
		return err
	}
	defer func() { _ = icon.Close() }()
	if err := icon.SetStringValue("", fmt.Sprintf(`"%s",0`, exe)); err != nil {
		return err
	}
	cmd, _, err := registry.CreateKey(root, `shell\open\command`, registry.ALL_ACCESS)
	if err != nil {
		return err
	}
	defer func() { _ = cmd.Close() }()
	if err := cmd.SetStringValue("", fmt.Sprintf(`"%s" "%%1"`, exe)); err != nil {
		return err
	}
	_ = registerContextMenu(exe)
	return nil
}

// registerContextMenu adds a cascading "Rclone UI" submenu in Windows Explorer
// for files, folders, and folder backgrounds so users can pin WinFsp files for
// permanent offline cache or free up cache space (online-only).
func registerContextMenu(exe string) error {
	targets := []struct {
		keyPath string
		argVar  string
	}{
		{`Software\Classes\*\shell\RcloneUI`, `%1`},
		{`Software\Classes\Directory\shell\RcloneUI`, `%1`},
		{`Software\Classes\Directory\Background\shell\RcloneUI`, `%V`},
	}
	for _, t := range targets {
		menu, _, err := registry.CreateKey(registry.CURRENT_USER, t.keyPath, registry.ALL_ACCESS)
		if err != nil {
			return err
		}
		_ = menu.SetStringValue("MUIVerb", "Rclone UI")
		_ = menu.SetStringValue("Icon", fmt.Sprintf(`"%s",0`, exe))
		_ = menu.SetStringValue("SubCommands", "")
		_ = menu.Close()

		items := []struct {
			subkey string
			label  string
			flag   string
		}{
			{`shell\01_PinOffline`, "Giữ Offline (Tải vào Cache)", "--offline-pin"},
			{`shell\02_UnpinOffline`, "Giải phóng dung lượng (Chỉ Online)", "--offline-unpin"},
		}
		if t.argVar == `%1` {
			items = append(items, struct {
				subkey string
				label  string
				flag   string
			}{`shell\03_FastDelete`, "Xóa nhanh trên Cloud (Nhiều luồng)", "--fast-delete"})
		}
		items = append(items, struct {
			subkey string
			label  string
			flag   string
		}{`shell\04_OpenDrive`, "Mở trên Google Drive", "--open-cloud"})
		for _, it := range items {
			itemKey, _, err := registry.CreateKey(registry.CURRENT_USER, t.keyPath+`\`+it.subkey, registry.ALL_ACCESS)
			if err != nil {
				continue
			}
			_ = itemKey.SetStringValue("", it.label)
			_ = itemKey.SetStringValue("Icon", fmt.Sprintf(`"%s",0`, exe))
			_ = itemKey.Close()

			cmdKey, _, err := registry.CreateKey(registry.CURRENT_USER, t.keyPath+`\`+it.subkey+`\command`, registry.ALL_ACCESS)
			if err != nil {
				continue
			}
			_ = cmdKey.SetStringValue("", fmt.Sprintf(`"%s" %s "%s"`, exe, it.flag, t.argVar))
			_ = cmdKey.Close()
		}
	}
	return nil
}
