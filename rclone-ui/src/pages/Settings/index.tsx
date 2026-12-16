import { cn } from '@heroui/react'
import { t } from '@lingui/core/macro'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useEffect, useRef, useState } from 'react'
import { platform, version } from '../../../lib/shell'
import { usePageQuery, useSetPageQuery } from '../../route'
import { IconTile } from '../../components/look/IconTile'
import AboutHeader, { AppIcon } from './AboutHeader'
import AgentsGroup from './AgentsGroup'
import AppearanceGroup from './AppearanceGroup'
import HelpGroup from './HelpGroup'
import LauncherGroup from './LauncherGroup'
import Licenses from './Licenses'
import MountCacheGroup from './MountCacheGroup'
import PrivacyGroup from './PrivacyGroup'
import RcloneGroup, { NetworkGroup } from './RcloneGroup'
import StartupGroup from './StartupGroup'
import {
    NAV_GROUPS,
    NAV_HINTS,
    SECTIONS,
    SECTION_ORDER,
    type SectionId,
} from './sections'

function isSectionId(value: string | null): value is SectionId {
    return value !== null && (SECTION_ORDER as readonly string[]).includes(value)
}

export default function Settings() {
    const asked = usePageQuery().get('section')
    const setQuery = useSetPageQuery()
    const [active, setActive] = useState<SectionId>(isSectionId(asked) ? asked : 'about')
    const scrollRef = useRef<HTMLDivElement>(null)
    const reduceMotion = useReducedMotion()

    useEffect(() => {
        if (isSectionId(asked)) setActive(asked)
    }, [asked])

    useEffect(() => {
        scrollRef.current?.scrollTo({ top: 0 })
    }, [active])

    const selectSection = (id: SectionId) => {
        if (id === active) return
        setActive(id)
        setQuery({ section: id })
    }

    const section = SECTIONS[active]

    return (
        <div
            className={cn(
                'relative flex w-screen h-screen overflow-hidden bg-[#f3f5fa] text-foreground dark:bg-[#080b10]',
                'max-[819px]:flex-col',
                platform() === 'macos' && 'pt-7'
            )}
        >
            <div aria-hidden={true} className="pointer-events-none absolute inset-0 overflow-hidden">
                <div className="absolute -left-32 -top-40 size-[460px] rounded-full bg-sky-400/[0.12] blur-3xl dark:bg-sky-500/[0.12]" />
                <div className="absolute -bottom-48 right-[-12%] size-[520px] rounded-full bg-violet-400/[0.12] blur-3xl dark:bg-violet-500/[0.1]" />
            </div>

            <aside
                className={cn(
                    'relative z-10 flex shrink-0 flex-col border-default-200/70 bg-white/70 backdrop-blur-xl',
                    'dark:border-white/[0.07] dark:bg-white/[0.025]',
                    'max-[819px]:w-full max-[819px]:border-b',
                    'min-[820px]:h-full min-[820px]:w-[236px] min-[820px]:border-r'
                )}
            >
                <div className="flex items-center gap-3 px-5 pb-3 pt-4 max-[819px]:pb-3">
                    <AppIcon className="size-10 rounded-[12px] shadow-[0_8px_18px_-8px_rgb(37_99_235/0.8),inset_0_1px_0_rgb(255_255_255/0.3),0_0_0_1px_rgb(0_0_0/0.08)] [&>div]:size-6" />
                    <div className="flex flex-col flex-1 min-w-0">
                        <span className="font-rounded text-[17px] font-semibold leading-tight tracking-tight">
                            Z-Cloud
                        </span>
                        <span className="text-[10.5px] font-semibold uppercase tracking-[0.18em] text-default-500">
                            {t`Settings`}
                        </span>
                    </div>
                    <span className="rounded-full bg-default-100 px-2.5 py-1 text-[10.5px] font-medium text-default-600 tabular-nums min-[820px]:hidden dark:bg-white/[0.06]">
                        v{version()}
                    </span>
                </div>

                <nav
                    aria-label={t`Settings sections`}
                    className={cn(
                        'flex flex-1 gap-1 overflow-x-auto px-3 pb-3',
                        'max-[819px]:flex-row max-[819px]:items-center',
                        'min-[820px]:flex-col min-[820px]:gap-2.5 min-[820px]:overflow-y-auto min-[820px]:pb-3'
                    )}
                >
                    <NavItem
                        id="about"
                        active={active}
                        onSelect={selectSection}
                    />
                    {NAV_GROUPS.map((group) => (
                        <div
                            key={group.label}
                            className="contents min-[820px]:flex min-[820px]:flex-col min-[820px]:gap-0.5"
                        >
                            <span className="hidden px-2.5 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-default-400 min-[820px]:block">
                                {group.label}
                            </span>
                            {group.ids.map((id) => (
                                <NavItem
                                    key={id}
                                    id={id}
                                    active={active}
                                    onSelect={selectSection}
                                />
                            ))}
                        </div>
                    ))}
                </nav>

                <div className="hidden flex-col gap-1.5 border-t border-default-200/70 px-5 py-3 min-[820px]:flex dark:border-white/[0.07]">
                    <div className="flex items-center justify-between text-[11px] text-default-500">
                        <span>{t`Z-Cloud Settings`}</span>
                        <span className="font-semibold text-default-600 tabular-nums dark:text-default-400">
                            v{version()}
                        </span>
                    </div>
                    <p className="text-[10.5px] leading-relaxed text-default-400">
                        {t`Your choices stay on this computer.`}
                    </p>
                </div>
            </aside>

            <main className="relative z-10 flex flex-col flex-1 min-w-0 min-h-0">
                <div className="flex h-11 shrink-0 items-center gap-2 border-b border-default-200/60 px-5 text-[11.5px] font-medium text-default-500 sm:px-7 dark:border-white/[0.06]">
                    <span>{t`Settings`}</span>
                    <span className="text-default-300 dark:text-default-600">/</span>
                    <span className="truncate text-foreground">{section.title}</span>
                </div>

                <div ref={scrollRef} className="flex-1 overflow-y-auto overscroll-none">
                    <div className="flex flex-col w-full max-w-[690px] gap-5 px-5 py-6 mx-auto sm:px-7 sm:py-7">
                        <header className="flex items-start gap-4">
                            <IconTile icon={section.icon} tone={section.tone} size="xl" />
                            <div className="flex flex-col min-w-0 gap-1">
                                <h1 className="font-rounded text-[25px] font-semibold leading-tight tracking-tight text-foreground">
                                    {section.title}
                                </h1>
                                <p className="max-w-[60ch] text-[13px] leading-relaxed text-default-500 text-pretty">
                                    {section.description}
                                </p>
                            </div>
                        </header>

                        <AnimatePresence mode="wait" initial={false}>
                            <motion.div
                                key={active}
                                initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={reduceMotion ? undefined : { opacity: 0, y: -6 }}
                                transition={{ duration: reduceMotion ? 0 : 0.18, ease: 'easeOut' }}
                                className="flex flex-col gap-5"
                            >
                                <SectionContent id={active} onNavigate={selectSection} />
                            </motion.div>
                        </AnimatePresence>
                    </div>
                </div>
            </main>
        </div>
    )
}

function NavItem({
    id,
    active,
    onSelect,
}: {
    id: SectionId
    active: SectionId
    onSelect: (id: SectionId) => void
}) {
    const section = SECTIONS[id]
    const selected = id === active
    return (
        <button
            type="button"
            data-section={id}
            aria-current={selected ? 'page' : undefined}
            onClick={() => onSelect(id)}
            className={cn(
                'group flex shrink-0 items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition-[background-color,color,box-shadow] duration-150',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
                selected
                    ? 'bg-primary/[0.09] text-primary ring-1 ring-primary/15 dark:bg-primary/[0.14] dark:ring-primary/20'
                    : 'text-default-600 hover:bg-default-100/80 dark:text-default-400 dark:hover:bg-white/[0.05]'
            )}
        >
            <IconTile
                icon={section.icon}
                tone={section.tone}
                size="sm"
                className={cn(
                    'transition-[opacity,filter] duration-150',
                    selected
                        ? 'opacity-100'
                        : 'opacity-70 grayscale-[35%] group-hover:opacity-100 group-hover:grayscale-0'
                )}
            />
            <span className="flex flex-col min-w-0">
                <span className="whitespace-nowrap text-[13px] font-medium leading-tight">
                    {section.title}
                </span>
                <span
                    className={cn(
                        'hidden whitespace-nowrap text-[10.5px] leading-snug min-[820px]:block',
                        selected ? 'text-primary/70 dark:text-primary/80' : 'text-default-500'
                    )}
                >
                    {NAV_HINTS[id]}
                </span>
            </span>
        </button>
    )
}

function SectionContent({
    id,
    onNavigate,
}: {
    id: SectionId
    onNavigate: (id: SectionId) => void
}) {
    switch (id) {
        case 'about':
            return <AboutHeader onNavigate={onNavigate} />
        case 'appearance':
            return <AppearanceGroup />
        case 'startup':
            return <StartupGroup />
        case 'mounts':
            return <MountCacheGroup />
        case 'network':
            return <NetworkGroup />
        case 'launcher':
            return <LauncherGroup />
        case 'rclone':
            return <RcloneGroup />
        case 'agents':
            return <AgentsGroup />
        case 'privacy':
            return <PrivacyGroup />
        case 'help':
            return (
                <>
                    <HelpGroup />
                    <Licenses />
                </>
            )
    }
}
