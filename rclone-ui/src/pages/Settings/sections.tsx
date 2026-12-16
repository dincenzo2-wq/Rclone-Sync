import { cn } from '@heroui/react'
import { t } from '@lingui/core/macro'
import {
    GlobeSimple as GlobeSimpleIcon,
    HardDrive as HardDriveIcon,
    LifeRing as LifeRingIcon,
    PowerOff as PowerOffIcon,
    Search as SearchIcon,
    Shield as ShieldIcon,
    SparklesAi as SparklesAiIcon,
    Sun as SunIcon,
} from '@zappicon/react'
import type { ComponentType } from 'react'
import type { Tone } from '../../components/look/tones'
import { LOGO_MASK } from './AboutHeader'

function RcloneMark({ className }: { className?: string }) {
    return <span className={cn('size-[58%] bg-current', className)} style={LOGO_MASK} />
}

export interface Section {
    title: string
    description: string
    icon: ComponentType<{ className?: string }>
    tone: Tone
}

export const SECTIONS = {
    appearance: {
        title: t`Appearance`,
        description: t`How Z-Cloud looks, and where it shows.`,
        icon: SunIcon,
        tone: 'violet',
    },
    startup: {
        title: t`Startup`,
        description: t`What happens when you log in, and when Z-Cloud starts.`,
        icon: PowerOffIcon,
        tone: 'green',
    },
    launcher: {
        title: t`Launcher`,
        description: t`The search that opens from any app, to start anything in Z-Cloud.`,
        icon: SearchIcon,
        tone: 'blue',
    },
    network: {
        title: t`Network`,
        description: t`How fast transfers may go, and the proxy that they go through.`,
        icon: GlobeSimpleIcon,
        tone: 'indigo',
    },
    mounts: {
        title: t`Mounts`,
        description: t`One cache setup for every mounted drive. You can still give a single drive its own settings when needed.`,
        icon: HardDriveIcon,
        tone: 'orange',
    },
    rclone: {
        title: 'Engine',
        description: t`The engine that Z-Cloud runs, in your terminal too.`,
        icon: RcloneMark,
        tone: 'sky',
    },
    agents: {
        title: t({
            message: 'Agents',
            comment:
                'A group of Settings: the AI agents, such as Claude or ChatGPT, that may use the app.',
        }),
        description: t`Let an AI agent, such as Claude or ChatGPT, use Z-Cloud for you.`,
        icon: SparklesAiIcon,
        tone: 'fuchsia',
    },
    privacy: {
        title: t`Privacy`,
        description: t`What Z-Cloud shares about how it is used, and what it never does.`,
        icon: ShieldIcon,
        tone: 'cyan',
    },
    help: {
        title: t`Help`,
        description: t`Ask for a feature, or report a problem with what helps fix it.`,
        icon: LifeRingIcon,
        tone: 'pink',
    },
} as const satisfies Record<string, Section>

export type SectionId = keyof typeof SECTIONS

export const SECTION_IDS = Object.keys(SECTIONS) as SectionId[]
