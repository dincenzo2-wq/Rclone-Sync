import { t } from '@lingui/core/macro'
import {
    GlobeSimple as GlobeSimpleIcon,
    HardDrive as HardDriveIcon,
    House as HouseIcon,
    LifeRing as LifeRingIcon,
    PowerOff as PowerOffIcon,
    Search as SearchIcon,
    Shield as ShieldIcon,
    SparklesAi as SparklesAiIcon,
    Sun as SunIcon,
    TerminalSquare as TerminalSquareIcon,
} from '@zappicon/react'
import type { ComponentType } from 'react'
import type { Tone } from '../../components/look/tones'

export interface Section {
    title: string
    description: string
    icon: ComponentType<{ className?: string }>
    tone: Tone
}

export const SECTIONS = {
    about: {
        title: t`Overview`,
        description: t`App info, updates and quick links to the settings you need.`,
        icon: HouseIcon,
        tone: 'blue',
    },
    appearance: {
        title: t`Appearance`,
        description: t`Theme, language and how Z-Cloud appears on your computer.`,
        icon: SunIcon,
        tone: 'violet',
    },
    startup: {
        title: t`Startup`,
        description: t`Choose what opens and continues when you log in or start Z-Cloud.`,
        icon: PowerOffIcon,
        tone: 'green',
    },
    mounts: {
        title: t`Drives & cache`,
        description: t`One cache setup for every mounted drive, with clear automatic cleanup. You can still give a single drive its own settings.`,
        icon: HardDriveIcon,
        tone: 'orange',
    },
    network: {
        title: t`Network`,
        description: t`Transfer speed limits and the proxy server Z-Cloud uses.`,
        icon: GlobeSimpleIcon,
        tone: 'indigo',
    },
    launcher: {
        title: t`Launcher`,
        description: t`The quick search window and its keyboard shortcut.`,
        icon: SearchIcon,
        tone: 'blue',
    },
    rclone: {
        title: t`Tools`,
        description: t`Use Z-Cloud from a terminal.`,
        icon: TerminalSquareIcon,
        tone: 'sky',
    },
    agents: {
        title: t`AI assistants`,
        description: t`Let an AI assistant, such as Claude or ChatGPT, use Z-Cloud for you.`,
        icon: SparklesAiIcon,
        tone: 'fuchsia',
    },
    privacy: {
        title: t`Privacy`,
        description: t`Choose what anonymous data Z-Cloud shares and what it never shares.`,
        icon: ShieldIcon,
        tone: 'cyan',
    },
    help: {
        title: t`Help & about`,
        description: t`Get help, report a problem and view the licenses.`,
        icon: LifeRingIcon,
        tone: 'pink',
    },
} as const satisfies Record<string, Section>

export type SectionId = keyof typeof SECTIONS

export const SECTION_ORDER = [
    'about',
    'appearance',
    'startup',
    'mounts',
    'network',
    'launcher',
    'rclone',
    'agents',
    'privacy',
    'help',
] as const satisfies readonly SectionId[]

/** Legacy list used by links that name a section in the URL. */
export const SECTION_IDS = SECTION_ORDER as readonly SectionId[]

export const NAV_GROUPS: { label: string; ids: SectionId[] }[] = [
    {
        label: t`Basics`,
        ids: ['appearance', 'startup', 'mounts', 'network'],
    },
    {
        label: t`Advanced`,
        ids: ['launcher', 'rclone', 'agents', 'privacy'],
    },
    {
        label: t`Support`,
        ids: ['help'],
    },
]

/** A plain-language hint shown next to a section in the sidebar navigation. */
export const NAV_HINTS: Record<SectionId, string> = {
    about: t`App info & updates`,
    appearance: t`Theme & language`,
    startup: t`Open with your computer`,
    mounts: t`Shared cache & cleanup`,
    network: t`Speed & proxy`,
    launcher: t`Quick search shortcut`,
    rclone: t`Terminal command`,
    agents: t`Connect Claude or ChatGPT`,
    privacy: t`Usage data`,
    help: t`Support & licenses`,
}
