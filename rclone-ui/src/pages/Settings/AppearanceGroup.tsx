import { cn, Select, SelectItem, Tab, Tabs } from '@heroui/react'
import { t } from '@lingui/core/macro'
import {
    Check as CheckIcon,
    Desktop as DesktopIcon,
    Language as LanguageIcon,
    Moon as MoonIcon,
    Sun as SunIcon,
} from '@zappicon/react'
import { useId } from 'react'
import { onErrorDialog } from '../../../lib/errors'
import { LANGUAGES, PSEUDO } from '../../../lib/i18n'
import { usePref } from '../../../lib/prefs'
import { saveSettings, TrayIcon, useSettings } from '../../../lib/settings'
import { isProduction, platform, systemLanguage } from '../../../lib/shell'
import { SEGMENTED, SettingRow, SettingsCard, SwitchRow } from './SettingsGroup'

type Theme = 'light' | 'dark' | 'system'

const THEMES: { key: Theme; label: string; icon: typeof SunIcon }[] = [
    { key: 'system', label: t`System`, icon: DesktopIcon },
    { key: 'light', label: t`Light`, icon: SunIcon },
    { key: 'dark', label: t`Dark`, icon: MoonIcon },
]

const TRAY_ICONS: [TrayIcon, string][] = [
    [TrayIcon.TrayIconSystem, t`System`],
    [TrayIcon.TrayIconLight, t`Light`],
    [TrayIcon.TrayIconDark, t`Dark`],
    [TrayIcon.TrayIconColor, t`Color`],
]

const SYSTEM_LANGUAGE = 'system'

function languageChoices(): { key: string; label: string }[] {
    const system = LANGUAGES[systemLanguage()] ?? LANGUAGES.en
    return [
        { key: SYSTEM_LANGUAGE, label: t`System (${system})` },
        ...Object.entries(LANGUAGES).map(([key, label]) => ({ key, label })),
        ...(isProduction() ? [] : [{ key: PSEUDO, label: 'Pseudo (test)' }]),
    ]
}

export default function AppearanceGroup() {
    const { settings } = useSettings()
    const [theme, setTheme] = usePref('theme')
    const languageId = useId()
    const trayId = useId()

    const trayIcon =
        settings?.appearance.trayIcon && settings.appearance.trayIcon !== TrayIcon.TrayIconDefault
            ? settings.appearance.trayIcon
            : platform() === 'linux' || platform() === 'windows'
              ? TrayIcon.TrayIconColor
              : TrayIcon.TrayIconSystem

    const selectTheme = (value: Theme) => {
        if (value === theme) return
        setTheme(value).catch(onErrorDialog(t`Theme not saved`))
    }

    return (
        <>
            <SettingsCard
                icon={SunIcon}
                tone="violet"
                title={t`Theme`}
                description={t`Choose how Z-Cloud looks. System follows your computer's setting.`}
            >
                <div
                    role="radiogroup"
                    aria-label={t`Theme`}
                    className="grid grid-cols-3 gap-2.5 px-5 py-4 sm:gap-3 sm:px-6"
                >
                    {THEMES.map(({ key, label, icon: Icon }) => {
                        const selected = theme === key
                        return (
                            // biome-ignore lint/a11y/useSemanticElements: theme cards use radio semantics for keyboard support
                            <button
                                key={key}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                onClick={() => selectTheme(key)}
                                className={cn(
                                    'group flex flex-col gap-2 rounded-xl border p-2 text-left transition-colors duration-150',
                                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
                                    selected
                                        ? 'border-primary bg-primary/[0.06]'
                                        : 'border-default-200/80 hover:border-default-300 hover:bg-default-50 dark:border-white/[0.09] dark:hover:border-white/20 dark:hover:bg-white/[0.04]'
                                )}
                            >
                                <ThemePreview kind={key} />
                                <span className="flex items-center gap-1.5 px-1 pb-0.5">
                                    <Icon className="size-3.5 text-default-500" />
                                    <span className="flex-1 text-xs font-medium text-foreground">
                                        {label}
                                    </span>
                                    <span
                                        className={cn(
                                            'grid size-4 place-items-center rounded-full transition-opacity',
                                            selected
                                                ? 'bg-primary text-primary-foreground opacity-100'
                                                : 'opacity-0'
                                        )}
                                    >
                                        <CheckIcon className="size-2.5" />
                                    </span>
                                </span>
                            </button>
                        )
                    })}
                </div>
            </SettingsCard>

            <SettingsCard
                icon={LanguageIcon}
                tone="blue"
                title={t`Language`}
                description={t`The language used across the app and its notifications.`}
            >
                <SettingRow
                    title={t`Display language`}
                    titleId={languageId}
                    description={t`Choose a language, or follow your computer's language.`}
                >
                    <Select
                        aria-labelledby={languageId}
                        size="sm"
                        className="w-full min-[700px]:w-56"
                        selectedKeys={[settings?.general.language || SYSTEM_LANGUAGE]}
                        disallowEmptySelection={true}
                        onSelectionChange={(keys) => {
                            const picked = [...keys][0]
                            if (picked === undefined) return
                            const next = picked === SYSTEM_LANGUAGE ? '' : String(picked)
                            if (next !== (settings?.general.language ?? '')) {
                                saveSettings({ language: next })
                            }
                        }}
                    >
                        {languageChoices().map(({ key, label }) => (
                            <SelectItem key={key}>{label}</SelectItem>
                        ))}
                    </Select>
                </SettingRow>
            </SettingsCard>

            <SettingsCard
                icon={DesktopIcon}
                tone="violet"
                title={t`On your computer`}
                description={t`How Z-Cloud appears in the tray or on the Dock.`}
            >
                {platform() === 'macos' && (
                    <SwitchRow
                        title={t`Hide from Dock`}
                        description={t`Keep Z-Cloud in the menu bar only. Turn this off to show its icon in the Dock and the app switcher.`}
                        isSelected={!settings?.general?.showInDock}
                        onValueChange={(value) => saveSettings({ showInDock: !value })}
                    />
                )}

                {platform() !== 'macos' && (
                    <SettingRow
                        title={t`Tray icon`}
                        titleId={trayId}
                        description={t`Follow your system, or always use a light, dark or color icon.`}
                    >
                        <Tabs
                            aria-labelledby={trayId}
                            size="sm"
                            radius="md"
                            selectedKey={trayIcon}
                            onSelectionChange={(key) => {
                                const value = String(key ?? '') as TrayIcon
                                if (value && value !== trayIcon) saveSettings({ trayIcon: value })
                            }}
                            classNames={SEGMENTED}
                        >
                            {TRAY_ICONS.map(([icon, label]) => (
                                <Tab key={icon} title={label} />
                            ))}
                        </Tabs>
                    </SettingRow>
                )}
            </SettingsCard>
        </>
    )
}

function ThemePreview({ kind }: { kind: Theme }) {
    const light = kind === 'light'
    const dark = kind === 'dark'
    return (
        <span
            aria-hidden={true}
            className={cn(
                'relative block h-[62px] w-full overflow-hidden rounded-xl ring-1 ring-black/[0.08] dark:ring-white/[0.1]',
                light && 'bg-[#f4f4f5]',
                dark && 'bg-[#121316]',
                kind === 'system' && 'bg-[#121316]'
            )}
        >
            {kind === 'system' && <span className="absolute inset-y-0 left-0 w-1/2 bg-[#f4f4f5]" />}
            <span
                className={cn(
                    'absolute inset-y-0 left-0 w-[28%] border-r',
                    light && 'border-black/[0.06] bg-[#ececee]',
                    dark && 'border-white/[0.06] bg-[#0e0f11]',
                    kind === 'system' &&
                        'border-black/[0.06] bg-[linear-gradient(90deg,#ececee_0%,#ececee_50%,#0e0f11_50%,#0e0f11_100%)]'
                )}
            />
            <span
                className={cn(
                    'absolute left-[38%] top-3 h-1.5 w-[26%] rounded-full',
                    light && 'bg-[#d4d4d8]',
                    dark && 'bg-white/25',
                    kind === 'system' && 'bg-[#d4d4d8] dark:bg-white/25'
                )}
            />
            <span
                className={cn(
                    'absolute left-[38%] top-6 h-[26px] w-[42%] rounded-md shadow-sm',
                    light && 'bg-white shadow-sm',
                    dark && 'bg-[#17191c]',
                    kind === 'system' &&
                        'bg-[linear-gradient(90deg,#ffffff_0%,#ffffff_50%,#17191c_50%,#17191c_100%)]'
                )}
            />
            <span
                className={cn(
                    'absolute bottom-2 right-2 h-2.5 w-7 rounded-md',
                    light && 'bg-[#15803d]',
                    dark && 'bg-[#1ed760]',
                    kind === 'system' &&
                        'bg-[linear-gradient(90deg,#15803d_0%,#15803d_50%,#1ed760_50%,#1ed760_100%)]'
                )}
            />
        </span>
    )
}
