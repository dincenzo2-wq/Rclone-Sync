import { Button, cn, Select, SelectItem } from '@heroui/react'
import { t } from '@lingui/core/macro'
import { Trans } from '@lingui/react/macro'
import {
    BookmarkSimple as BookmarkSimpleIcon,
    Check as CheckIcon,
    Clock as ClockIcon,
    Folder as FolderIcon,
    HardDrive as HardDriveIcon,
    InfoCircle as InfoCircleIcon,
} from '@zappicon/react'
import { type Key, startTransition, useEffect, useId, useState } from 'react'
import { formatErrorMessage, refusedFields } from '../../../lib/errors'
import { pathProblem } from '../../../lib/paths'
import { saveSettings, updateSettings, useSettings } from '../../../lib/settings'
import { PathField } from '../../components/PathFinder'
import { toastSuccess } from '../../components/toast'
import { CONTROL_WIDTH, SettingRow, SettingsCard } from './SettingsGroup'

const DIR_FIELD = 'mounts.cache_dir'
const DEFAULT = 'default'

const MODE_CARDS: { key: string; label: string; description: string; recommended?: boolean }[] = [
    {
        key: 'full',
        label: t`Full`,
        description: t`Smoothest experience. Files are saved for fast opening and offline use.`,
        recommended: true,
    },
    {
        key: 'writes',
        label: t`Writes only`,
        description: t`Only keeps files on disk when you write or edit them.`,
    },
    {
        key: 'minimal',
        label: t`Minimal`,
        description: t`Only caches files temporarily while they are being read.`,
    },
    {
        key: 'off',
        label: t`Off`,
        description: t`Uses no disk space. Files are read straight from the cloud, which is slower.`,
    },
]

const SIZES: [string, string][] = [
    [DEFAULT, t`Default`],
    ['10G', t`10 GB`],
    ['25G', t`25 GB`],
    ['50G', t`50 GB`],
    ['100G', t`100 GB`],
    ['off', t`No limit`],
]

const AGES: [string, string][] = [
    [DEFAULT, t`Default`],
    ['1h', t`1 hour`],
    ['6h', t`6 hours`],
    ['24h', t`1 day`],
    ['72h', t`3 days`],
    ['168h', t`7 days`],
    ['720h', t`30 days`],
    ['8760h', t`1 year`],
    ['off', t`Never`],
]

const STEPS = [
    {
        title: t`One shared setup`,
        description: t`All mounted drives follow the settings below.`,
    },
    {
        title: t`Cleans up on its own`,
        description: t`Old or extra cached files are removed automatically.`,
    },
    {
        title: t`Pins are protected`,
        description: t`Files pinned for offline use are never removed.`,
    },
]

/** The choices, plus the saved value when it isn't one of them, so that a value set elsewhere still shows. */
function choices(list: [string, string][], saved: string): [string, string][] {
    if (!saved || list.some(([key]) => key === saved)) return list
    return [...list, [saved, saved]]
}

function picked(keys: 'all' | Set<Key>): string {
    if (keys === 'all') return ''
    const key = [...keys][0]
    return typeof key === 'string' && key !== DEFAULT ? key : ''
}

export default function MountCacheGroup() {
    const { settings } = useSettings()
    const mounts = settings?.mounts
    const savedDir = mounts?.cacheDir ?? ''
    const currentMode = mounts?.cacheMode ?? ''

    const sizeId = useId()
    const ageId = useId()

    const [dir, setDir] = useState('')
    const [problem, setProblem] = useState('')
    const [savingDir, setSavingDir] = useState<string | null>(null)
    const isSaving = savingDir !== null

    useEffect(() => {
        startTransition(() => setDir(savedDir))
    }, [savedDir])

    const save = async (cacheDir: string) => {
        setSavingDir(cacheDir)
        try {
            await updateSettings({ mountCacheDir: cacheDir })
            setProblem('')
            setDir(cacheDir)
            toastSuccess(
                cacheDir
                    ? t`Cache moved to ${cacheDir}`
                    : t`Cache moved; each drive has its own folder again`
            )
        } catch (error) {
            setProblem(refusedFields(error)[DIR_FIELD] ?? formatErrorMessage(error))
        } finally {
            setSavingDir(null)
        }
    }

    const changed = dir.trim() !== savedDir

    return (
        <>
            <div className="rounded-xl bg-content1 p-4 ring-1 ring-black/[0.055] sm:p-5 dark:ring-white/[0.08]">
                <div className="mb-3 flex items-center gap-2 px-0.5">
                    <span className="text-[13px] font-semibold text-foreground">
                        {t`How cache works`}
                    </span>
                </div>
                <ol className="grid grid-cols-1 gap-3.5 min-[560px]:grid-cols-3 min-[560px]:gap-3">
                    {STEPS.map((step, index) => (
                        <li key={step.title} className="flex items-start gap-2.5">
                            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary tabular-nums">
                                {index + 1}
                            </span>
                            <div className="flex flex-col min-w-0 gap-0.5">
                                <span className="text-[13px] font-semibold leading-snug text-foreground">
                                    {step.title}
                                </span>
                                <span className="text-xs leading-relaxed text-default-500 text-pretty">
                                    {step.description}
                                </span>
                            </div>
                        </li>
                    ))}
                </ol>
            </div>

            <SettingsCard
                icon={FolderIcon}
                tone="blue"
                title={t`Shared cache folder`}
                description={t`Every mounted drive stores its cache here. Leave it empty to give each drive its own folder.`}
            >
                <div className="flex flex-col gap-3 px-5 py-4 sm:px-6">
                    <PathField
                        label=""
                        path={dir}
                        setPath={(value) => {
                            setDir(value)
                            setProblem('')
                        }}
                        placeholder={t`Same folder for every drive`}
                        allowedKeys={['LOCAL_FS', 'LOCAL_FS_EXTRA']}
                        showFiles={false}
                        problemOf={(value) => (value ? problem || pathProblem(value) : undefined)}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            color="primary"
                            size="sm"
                            onPress={() => save(dir.trim())}
                            isDisabled={!changed || isSaving || !!problem}
                            isLoading={isSaving}
                            data-focus-visible="false"
                        >
                            {isSaving ? <Trans>Moving cache...</Trans> : <Trans>Save folder</Trans>}
                        </Button>
                        {savedDir && (
                            <Button
                                size="sm"
                                variant="flat"
                                onPress={() => save('')}
                                isDisabled={isSaving}
                                data-focus-visible="false"
                            >
                                <Trans>Use a folder per drive</Trans>
                            </Button>
                        )}
                    </div>
                    {isSaving && (
                        <p
                            role="status"
                            className="flex items-start gap-2 rounded-xl bg-default-100/60 px-3 py-2 text-[11.5px] leading-relaxed text-default-500 dark:bg-white/[0.03]"
                        >
                            <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                            <span className="text-pretty">
                                {savingDir
                                    ? t`Moving the cache to the new folder...`
                                    : t`Restarting the drives with their own cache folders...`}
                            </span>
                        </p>
                    )}
                </div>
            </SettingsCard>

            <SettingsCard
                icon={HardDriveIcon}
                tone="blue"
                title={t`Cache mode`}
                description={t`Choose how much Z-Cloud keeps on disk for each drive. Full is required for offline pins.`}
            >
                <div className="flex flex-col gap-3 px-5 py-4 sm:px-6">
                    <div
                        role="radiogroup"
                        aria-label={t`Cache mode`}
                        className="grid grid-cols-1 gap-2.5 min-[560px]:grid-cols-2"
                    >
                        {MODE_CARDS.map(({ key, label, description, recommended }) => {
                            const selected = currentMode === key
                            return (
                                // biome-ignore lint/a11y/useSemanticElements: cache mode cards use radio semantics for keyboard support
                                <button
                                    key={key}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    onClick={() => {
                                        if (!selected) saveSettings({ mountCacheMode: key })
                                    }}
                                    className={cn(
                                        'flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors duration-150',
                                        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
                                        selected
                                            ? 'border-primary bg-primary/[0.055]'
                                            : 'border-default-200/80 hover:border-default-300 hover:bg-default-50 dark:border-white/[0.09] dark:hover:border-white/20 dark:hover:bg-white/[0.035]'
                                    )}
                                >
                                    <span className="flex flex-col flex-1 min-w-0 gap-1">
                                        <span className="flex flex-wrap items-center gap-1.5">
                                            <span className="text-[12.5px] font-semibold leading-snug text-foreground">
                                                {label}
                                            </span>
                                            {recommended && (
                                                <span className="rounded-full bg-success/10 px-1.5 py-0.5 text-[11px] font-medium text-success">
                                                    {t`Recommended`}
                                                </span>
                                            )}
                                        </span>
                                        <span className="text-[11.5px] leading-relaxed text-default-500 text-pretty">
                                            {description}
                                        </span>
                                    </span>
                                    <span
                                        className={cn(
                                            'mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border transition-colors',
                                            selected
                                                ? 'border-primary bg-primary text-primary-foreground'
                                                : 'border-default-300 dark:border-white/20'
                                        )}
                                    >
                                        {selected && <CheckIcon className="size-2.5" />}
                                    </span>
                                </button>
                            )
                        })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-default-100/60 px-3 py-2 dark:bg-white/[0.03]">
                        <span className="text-[11.5px] leading-relaxed text-default-500">
                            {currentMode
                                ? t`This mode applies to every drive.`
                                : t`Using the app's default mode.`}
                        </span>
                        {currentMode && (
                            <Button
                                size="sm"
                                variant="light"
                                onPress={() => saveSettings({ mountCacheMode: '' })}
                                data-focus-visible="false"
                            >
                                <Trans>Use default</Trans>
                            </Button>
                        )}
                    </div>
                </div>
            </SettingsCard>

            <SettingsCard
                icon={ClockIcon}
                tone="blue"
                title={t`Automatic cleanup`}
                description={t`Z-Cloud frees disk space on its own. Files pinned for offline use are never deleted.`}
            >
                <SettingRow
                    title={t`Cache limit per drive`}
                    titleId={sizeId}
                    description={t`When one drive's cache reaches this size, the oldest files are removed first. Pinned files can go over this limit.`}
                >
                    <Select
                        aria-labelledby={sizeId}
                        size="sm"
                        className={CONTROL_WIDTH}
                        disallowEmptySelection={true}
                        selectedKeys={[mounts?.cacheMaxSize || DEFAULT]}
                        onSelectionChange={(keys) => {
                            const next = picked(keys)
                            if (next !== (mounts?.cacheMaxSize ?? '')) {
                                saveSettings({ mountCacheMaxSize: next })
                            }
                        }}
                    >
                        {choices(SIZES, mounts?.cacheMaxSize ?? '').map(([key, label]) => (
                            <SelectItem key={key}>{label}</SelectItem>
                        ))}
                    </Select>
                </SettingRow>

                <SettingRow
                    title={t`Delete unused cache after`}
                    titleId={ageId}
                    description={t`Cached files you haven't opened for this long are removed automatically.`}
                >
                    <Select
                        aria-labelledby={ageId}
                        size="sm"
                        className={CONTROL_WIDTH}
                        disallowEmptySelection={true}
                        selectedKeys={[mounts?.cacheMaxAge || DEFAULT]}
                        onSelectionChange={(keys) => {
                            const next = picked(keys)
                            if (next !== (mounts?.cacheMaxAge ?? '')) {
                                saveSettings({ mountCacheMaxAge: next })
                            }
                        }}
                    >
                        {choices(AGES, mounts?.cacheMaxAge ?? '').map(([key, label]) => (
                            <SelectItem key={key}>{label}</SelectItem>
                        ))}
                    </Select>
                </SettingRow>

                <div className="flex items-start gap-2.5 px-5 py-3.5 text-[11.5px] leading-relaxed text-default-500 sm:px-6">
                    <BookmarkSimpleIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                    <span className="text-pretty">
                        {t`Files pinned for offline use are kept even when cleanup runs or the limit is reached.`}
                    </span>
                </div>
            </SettingsCard>

            <p className="flex items-start gap-2 px-1 text-[11.5px] leading-relaxed text-default-500">
                <InfoCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                <span className="text-pretty">
                    <Trans>
                        A new shared folder moves the cache to it and restarts the drives that use
                        it. Using a folder per drive leaves the old shared cache where it is. Other
                        changes apply the next time a drive is mounted.
                    </Trans>
                </span>
            </p>
        </>
    )
}
