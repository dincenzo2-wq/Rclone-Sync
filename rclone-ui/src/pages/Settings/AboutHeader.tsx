import { Button, cn } from '@heroui/react'
import { t } from '@lingui/core/macro'
import { useQuery } from '@tanstack/react-query'
import {
    ArrowRightSmall as ArrowRightIcon,
    DownloadBracket as DownloadBracketIcon,
    GlobeSimple as GlobeSimpleIcon,
    HardDrive as HardDriveIcon,
    SparklesAi as SparklesAiIcon,
    Sun as SunIcon,
} from '@zappicon/react'
import { type ComponentType, type CSSProperties, useMemo, useState } from 'react'
import { useAppInfo } from '../../../lib/app'
import { saveSettings, useSettings } from '../../../lib/settings'
import { osDetails, shellDetails, version } from '../../../lib/shell'
import { IconTile } from '../../components/look/IconTile'
import type { Tone } from '../../components/look/tones'
import { UpdateDialog } from '../../components/UpdateDialog'
import { useLogFiles } from './logs'
import { SettingsCallout, SettingsCard, SwitchRow } from './SettingsGroup'
import type { SectionId } from './sections'

export const LOGO_MASK: CSSProperties = {
    maskImage: 'url(/logo-mark.png)',
    maskSize: 'contain',
    maskRepeat: 'no-repeat',
    maskPosition: 'center',
}

export function useAbout() {
    const infoQuery = useAppInfo()
    const filesQuery = useLogFiles()
    const shellQuery = useQuery({
        queryKey: ['about', 'shell'],
        queryFn: async () => ({
            ui: version(),
            shell: await shellDetails(),
            os: await osDetails(),
        }),
    })

    const debug = useMemo(() => {
        const core = infoQuery.data
        if (!core) return null
        return {
            versions: {
                ui: shellQuery.data?.ui ?? '',
                rclone: core.rcloneVersion,
                go: core.goVersion,
                shell: shellQuery.data?.shell ?? '',
                osFamily: shellQuery.data?.os.family ?? '',
                osVersion: shellQuery.data?.os.version ?? '',
                arch: core.arch,
            },
            paths: {
                data: core.dataDir,
                logs: filesQuery.data?.folder ?? '',
            },
        }
    }, [infoQuery.data, shellQuery.data, filesQuery.data])

    return { debug, logsFile: filesQuery.data?.core, isLoading: infoQuery.isLoading }
}

export function AppIcon({ className }: { className?: string }) {
    return (
        <span
            aria-hidden={true}
            className={cn('grid shrink-0 place-items-center bg-brand-tile', className)}
        >
            <div className="bg-brand-mark" style={LOGO_MASK} />
        </span>
    )
}

const QUICK_LINKS: {
    id: SectionId
    title: string
    description: string
    icon: ComponentType<{ className?: string }>
    tone: Tone
}[] = [
    {
        id: 'appearance',
        title: t`Appearance & language`,
        description: t`Switch between light and dark, or change the display language.`,
        icon: SunIcon,
        tone: 'violet',
    },
    {
        id: 'mounts',
        title: t`Drives & cache`,
        description: t`Choose where cached files are stored and how they are cleaned up.`,
        icon: HardDriveIcon,
        tone: 'orange',
    },
    {
        id: 'network',
        title: t`Network & proxy`,
        description: t`Limit transfer speed or connect through a proxy server.`,
        icon: GlobeSimpleIcon,
        tone: 'indigo',
    },
    {
        id: 'agents',
        title: t`AI assistants`,
        description: t`Connect Claude, ChatGPT or another app that supports MCP.`,
        icon: SparklesAiIcon,
        tone: 'fuchsia',
    },
]

export default function AboutHeader({ onNavigate }: { onNavigate?: (id: SectionId) => void }) {
    const { debug } = useAbout()
    const { settings } = useSettings()
    const [updateOpen, setUpdateOpen] = useState(false)
    const v = debug?.versions
    const system = v?.osFamily ? (v.osFamily === 'MacOS' ? 'macOS' : v.osFamily) : ''

    return (
        <div className="flex flex-col gap-5">
            <section
                aria-label={t`About Z-Cloud`}
                className={cn(
                    'relative overflow-hidden rounded-xl bg-content1',
                    'ring-1 ring-black/[0.055] dark:ring-white/[0.08]'
                )}
            >
                <div className="flex flex-wrap items-center gap-x-5 gap-y-4 px-6 pt-6 pb-5">
                    <AppIcon className="size-14 rounded-xl [&>div]:size-9" />

                    <div className="flex flex-col flex-1 min-w-44 gap-1">
                        <h2 className="text-[22px] font-semibold leading-tight tracking-tight text-foreground">
                            Z-Cloud
                        </h2>
                        <p className="max-w-[38ch] text-xs leading-relaxed text-default-500 text-pretty">
                            {t`Pick a topic from the menu. Every section is saved on its own, so you can explore freely.`}
                        </p>
                    </div>

                    <Button
                        color="primary"
                        variant="flat"
                        startContent={<DownloadBracketIcon className="size-4" />}
                        onPress={() => setUpdateOpen(true)}
                        data-focus-visible="false"
                        className="font-medium shrink-0"
                    >
                        {t`Check for updates`}
                    </Button>
                </div>

                <dl className="grid grid-cols-3 divide-x divide-default-200/60 border-t border-default-200/60 bg-white/35 dark:divide-white/[0.06] dark:border-white/[0.06] dark:bg-white/[0.02]">
                    <Fact label={t`Version`} value={v?.ui} />
                    <Fact label={t`Engine`} value={v?.rclone} />
                    <Fact
                        label={system || t({ message: 'System', context: 'the operating system' })}
                        value={v ? v.arch : undefined}
                    />
                </dl>
            </section>

            <section className="flex flex-col gap-3">
                <div className="flex flex-col gap-0.5 px-1">
                    <h3 className="text-[15px] font-semibold leading-snug text-foreground">
                        {t`What would you like to change?`}
                    </h3>
                    <p className="text-xs leading-relaxed text-default-500">
                        {t`The most common settings, one tap away.`}
                    </p>
                </div>
                <div className="grid grid-cols-1 gap-3 min-[560px]:grid-cols-2">
                    {QUICK_LINKS.map(({ id, title, description, icon, tone }) => (
                        <button
                            key={id}
                            type="button"
                            onClick={() => onNavigate?.(id)}
                            className={cn(
                                'group flex items-start gap-3 rounded-xl bg-content1 p-4 text-left',
                                'ring-1 ring-black/[0.055] transition-colors duration-150',
                                'hover:bg-default-50 dark:ring-white/[0.08] dark:hover:bg-white/[0.04]',
                                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus'
                            )}
                        >
                            <IconTile icon={icon} tone={tone} size="md" />
                            <span className="flex flex-col flex-1 min-w-0 gap-0.5">
                                <span className="text-[13px] font-semibold leading-snug text-foreground">
                                    {title}
                                </span>
                                <span className="text-xs leading-relaxed text-default-500 text-pretty">
                                    {description}
                                </span>
                            </span>
                            <ArrowRightIcon className="mt-1 size-3.5 shrink-0 text-default-400 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-primary" />
                        </button>
                    ))}
                </div>
            </section>

            <SettingsCallout tone="tip" title={t`Good to know`}>
                {t`Most choices are saved as soon as you pick them. The cache folder, bandwidth limit and proxy have a Save button so you can check the value first.`}
            </SettingsCallout>

            <SettingsCard
                icon={DownloadBracketIcon}
                tone="blue"
                title={t`Updates`}
                description={t`Keep Z-Cloud up to date and choose whether to get beta versions.`}
            >
                <SwitchRow
                    title={t`Beta releases`}
                    description={t`Get new releases before they're marked stable.`}
                    isSelected={settings?.updates?.channel === 'beta'}
                    onValueChange={(beta) => {
                        saveSettings({ channel: beta ? 'beta' : 'stable' })
                    }}
                />
            </SettingsCard>

            <UpdateDialog isOpen={updateOpen} onClose={() => setUpdateOpen(false)} />
        </div>
    )
}

function Fact({ label, value }: { label: string; value: string | undefined }) {
    return (
        <div className="flex flex-col gap-0.5 px-5 py-3 first:pl-6 last:pr-6">
            <dt className="truncate text-[11.5px] font-medium text-default-500">{label}</dt>
            <dd className="text-[13px] font-semibold leading-tight text-foreground tabular-nums">
                {value ?? (
                    <span className="block w-14 h-3.5 mt-0.5 rounded-full bg-default-200/70 animate-pulse motion-reduce:animate-none" />
                )}
            </dd>
        </div>
    )
}
