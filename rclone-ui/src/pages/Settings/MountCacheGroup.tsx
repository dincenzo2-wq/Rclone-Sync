import { Button, Select, SelectItem } from '@heroui/react'
import { t } from '@lingui/core/macro'
import { Trans } from '@lingui/react/macro'
import { type Key, startTransition, useEffect, useId, useState } from 'react'
import { formatErrorMessage, refusedFields } from '../../../lib/errors'
import { pathProblem } from '../../../lib/paths'
import { saveSettings, updateSettings, useSettings } from '../../../lib/settings'
import { PathField } from '../../components/PathFinder'
import { toastSuccess } from '../../components/toast'
import { SettingRow, SettingsGroup } from './SettingsGroup'
import { SECTIONS } from './sections'

const DIR_FIELD = 'mounts.cache_dir'
const DEFAULT = 'default'

const MODES: [string, string][] = [
    [DEFAULT, t`Default`],
    ['full', t`Full`],
    ['writes', t`Writes`],
    ['minimal', t`Minimal`],
    ['off', t`Off`],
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

    const dirId = useId()
    const modeId = useId()
    const sizeId = useId()
    const ageId = useId()

    const [dir, setDir] = useState('')
    const [problem, setProblem] = useState('')
    const [isSaving, setIsSaving] = useState(false)

    useEffect(() => {
        startTransition(() => setDir(savedDir))
    }, [savedDir])

    const save = async (cacheDir: string) => {
        setIsSaving(true)
        try {
            await updateSettings({ mountCacheDir: cacheDir })
            setProblem('')
            setDir(cacheDir)
            toastSuccess(
                cacheDir
                    ? t`Every drive now caches in ${cacheDir}`
                    : t`Every drive has its own cache folder again`
            )
        } catch (error) {
            setProblem(refusedFields(error)[DIR_FIELD] ?? formatErrorMessage(error))
        } finally {
            setIsSaving(false)
        }
    }

    const changed = dir.trim() !== savedDir

    return (
        <SettingsGroup id="mounts" {...SECTIONS.mounts}>
            <SettingRow
                stacked={true}
                title={t`Cache folder`}
                titleId={dirId}
                description={t`Every mounted drive keeps its cache in this folder, so one folder covers them all. Leave it empty to give each drive its own.`}
            >
                <div className="flex flex-col w-full gap-2">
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
                            <Trans>Save</Trans>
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
                </div>
            </SettingRow>

            <SettingRow
                title={t`Cache mode`}
                titleId={modeId}
                description={t`What gets saved on disk for each drive. Offline pins need Full.`}
            >
                <Select
                    aria-labelledby={modeId}
                    size="sm"
                    className="w-56"
                    disallowEmptySelection={true}
                    selectedKeys={[mounts?.cacheMode || DEFAULT]}
                    onSelectionChange={(keys) => {
                        const next = picked(keys)
                        if (next !== (mounts?.cacheMode ?? '')) {
                            saveSettings({ mountCacheMode: next })
                        }
                    }}
                >
                    {choices(MODES, mounts?.cacheMode ?? '').map(([key, label]) => (
                        <SelectItem key={key}>{label}</SelectItem>
                    ))}
                </Select>
            </SettingRow>

            <SettingRow
                title={t`Cache limit per drive`}
                titleId={sizeId}
                description={t`Old cached files are cleaned up when one drive's cache reaches this size. Files pinned offline can go over this limit.`}
            >
                <Select
                    aria-labelledby={sizeId}
                    size="sm"
                    className="w-56"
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
                description={t`Cached files you haven't opened for this long are deleted automatically to free up space. Files pinned offline are kept.`}
            >
                <Select
                    aria-labelledby={ageId}
                    size="sm"
                    className="w-56"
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

            <p className="px-5 py-4 text-xs leading-relaxed text-default-500 text-pretty">
                <Trans>
                    A change applies to mounts that start after it. A running mount keeps its cache
                    until it starts again.
                </Trans>
            </p>
        </SettingsGroup>
    )
}
