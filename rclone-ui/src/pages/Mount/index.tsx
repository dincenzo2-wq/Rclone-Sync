import { Button, Switch } from '@heroui/react'
import { t } from '@lingui/core/macro'
import { Trans } from '@lingui/react/macro'
import { Folder as FolderIcon } from '@zappicon/react'
import { startTransition, useEffect, useMemo, useState } from 'react'
import { useFlags } from '../../../lib/catalog'
import type { Operations } from '../../../lib/core/types'
import { formatErrorMessage, reportError } from '../../../lib/errors'
import { getRemoteName } from '../../../lib/format'
import {
    cannotMount,
    explainMountSupport,
    startMount,
    stopMount,
    useMounts,
} from '../../../lib/mounts'
import { pathProblem } from '../../../lib/paths'
import { pathsFromArgs } from '../../../lib/rclone/templatePaths'
import { useSettings, type Settings } from '../../../lib/settings'
import { homeDir, message, platform, revealPath } from '../../../lib/shell'
import { SectionTitle } from '../../components/look/SectionTitle'
import OperationWindowContent, { OperationPage } from '../../components/OperationWindowContent'
import OperationWindowFooter from '../../components/OperationWindowFooter'
import OperationFooter from '../../components/operation/OperationFooter'
import OperationHeader from '../../components/operation/OperationHeader'
import { OptionsSection } from '../../components/operation/OptionsAccordion'
import { mountLine, placeWords, segments } from '../../components/operation/summary'
import { useOperationSubmission } from '../../components/operation/useOperationSubmission'
import { useOptionGroups } from '../../components/operation/useOptionGroups'
import { useOptionItems } from '../../components/operation/useOptionItems'
import { PathFinder } from '../../components/PathFinder'
import { toastSuccess } from '../../components/toast'
import { usePageStart, useReportEdited } from '../../route'
import CacheMode from './CacheMode'
import {
    cloudFilesPathProblem,
    isDrive,
    isDriveOrRoot,
    mountPointOf,
    suggestedCloudFilesPoint,
    suggestedMountPoint,
    tildePath,
} from './mountPoint'
import { MountList, MountSupportNotice, StoppedMounts } from './running'

/**
 * The options that the page starts from: the preset's, with the shared cache settings filling in
 * the VFS cache options that the preset leaves out. A mount's own values still win.
 */
function withSharedCache(
    preset: Operations.Groups | undefined,
    cache: Settings['mounts']
): Operations.Groups | undefined {
    const vfs: Record<string, string> = {}
    if (cache.cacheMode) vfs.vfs_cache_mode = cache.cacheMode
    if (cache.cacheMaxSize) vfs.vfs_cache_max_size = cache.cacheMaxSize
    if (cache.cacheMaxAge) vfs.vfs_cache_max_age = cache.cacheMaxAge
    if (Object.keys(vfs).length === 0) return preset
    return { ...preset, vfs: { ...vfs, ...preset?.vfs } }
}

export default function Mount() {
    const { settings } = useSettings()
    // The page snapshots the options once, from the shared cache settings, so it must wait for
    // them: otherwise its cache control would show a value that the mount won't use.
    if (!settings) return null
    return <MountForm sharedCache={settings.mounts} />
}

function MountForm({ sharedCache }: { sharedCache: Settings['mounts'] }) {
    const home = homeDir()
    const windows = platform() === 'windows'
    const start = usePageStart('mount')
    const presetArgs = start.preset?.mount ?? undefined
    const { globalFlags } = useFlags()

    const [source, setSource] = useState<string | undefined>(start.sources?.[0])
    const [dest, setDest] = useState<string | undefined>(start.destination)
    const [cloudFiles, setCloudFiles] = useState<boolean>(Boolean(presetArgs?.options?.cloudFiles))
    const [opened] = useState({ source, dest, cloudFiles })

    const remote = useMemo(() => {
        const name = getRemoteName(source)
        return name?.startsWith(':') ? name.slice(1) : (name ?? undefined)
    }, [source])
    const suggestion = remote
        ? cloudFiles && windows
            ? suggestedCloudFilesPoint(remote, home)
            : suggestedMountPoint(remote, home, windows)
        : undefined
    const mountPoint =
        cloudFiles && windows ? dest || suggestion : mountPointOf(dest, suggestion, windows)

    const optionState = useOptionGroups({
        operation: 'mount',
        groups: ['mount', 'vfs', 'filter', 'config', 'metadata'],
        initial: withSharedCache(presetArgs?.options, sharedCache),
    })
    const {
        jsonError,
        edited: optionsEdited,
        groups,
        applyTemplate,
        getMergedOptions,
        resetJson,
    } = optionState

    const buildArgs = () => ({
        source: source ?? '',
        destination: mountPoint ?? '',
        options: {
            ...(cloudFiles && windows ? { cloudFiles: true } : {}),
            mount: cloudFiles ? undefined : groups.mount.sent,
            vfs: cloudFiles ? undefined : groups.vfs.sent,
            filter: cloudFiles ? undefined : groups.filter.sent,
            config: cloudFiles ? undefined : groups.config.sent,
            metadata: cloudFiles ? undefined : groups.metadata.sent,
        },
    })

    const submission = useOperationSubmission({
        operation: 'mount',
        start: startMount,
        pendingLabel: t`Mounting…`,
        problem: () => {
            if (!source) return t`Please select a source path`
            if (!mountPoint) return t`Please select a mount point`
            if (cloudFiles && isDriveOrRoot(mountPoint, windows)) {
                return 'Chế độ Cloud Files cần đường dẫn thư mục thật (ví dụ F:\\CloudDrive), không chọn ổ đĩa trống.'
            }
            if (source === mountPoint) return t`Source and destination cannot be the same`
            return undefined
        },
        paths: (args) => ({
            source: args.source,
            destination:
                !cloudFiles && isDrive(args.destination ?? '', windows)
                    ? undefined
                    : args.destination,
        }),
        jsonError,
        buildArgs,
        error: async (failure) => {
            if (
                !cloudFiles &&
                cannotMount(failure) &&
                (await explainMountSupport().catch(() => false))
            ) {
                return
            }
            if (cloudFiles || !cannotMount(failure)) {
                await message(formatErrorMessage(failure), {
                    title: t`The mount failed`,
                    kind: 'error',
                })
                return
            }
            console.error('[Mount] Failed to start mount:', failure)
            await reportError(failure, {
                title: t`Mount Error`,
                fallback: t`Failed to start mount operation`,
            })
        },
        reset: {
            paths: () => {
                setSource(undefined)
                setDest(undefined)
            },
        },
        groups: { resetJson },
    })
    const mounted = submission.startMutation.data
    const resetStart = submission.startMutation.reset

    useReportEdited(
        !mounted &&
            (optionsEdited ||
                source !== opened.source ||
                dest !== opened.dest ||
                cloudFiles !== opened.cloudFiles)
    )

    const { mounts } = useMounts()
    const startedId = mounted?.id
    const listed = !!startedId && mounts.some((m) => m.id === startedId)
    const [seen, setSeen] = useState(false)
    useEffect(() => {
        if (listed) {
            setSeen(true)
        } else if (seen) {
            setSeen(false)
            resetStart()
        }
    }, [listed, seen, resetStart])

    const openMount = async () => {
        const at = mounted?.mountPoint
        if (!at) return
        try {
            await revealPath(at)
        } catch (error) {
            console.error('[Mount] Error opening path:', error)
            const reason = formatErrorMessage(error)
            await message(t`Failed to open ${at} (${reason})`, {
                title: t`Open Error`,
                kind: 'error',
            })
        }
    }

    const unmount = async () => {
        const id = mounted?.id
        if (!id) return
        try {
            await stopMount(id)
            const place = mounted.mountPoint
            toastSuccess(t`Unmounted ${place}`)
            startTransition(() => {
                setSeen(false)
                resetStart()
            })
        } catch (error) {
            await reportError(error, {
                title: t`Unmount`,
                fallback: t`Couldn't unmount`,
            })
        }
    }

    const accordionItems = useOptionItems(optionState, {
        refusals: submission.refusals,
        mapperPaths: { destination: source },
    })

    const appWideCache = globalFlags?.vfs?.vfs_cache_mode

    const mountedAt = mounted ? placeWords(tildePath(mounted.mountPoint, home)) : ''
    const mountedLine = mounted
        ? {
              title: segments(t`Mounted at ${mountedAt}`),
              detail: t`The files are now available to any app.`,
          }
        : undefined

    return (
        <OperationPage>
            <OperationWindowContent>
                <OperationHeader
                    command={submission.command}
                    operation="mount"
                    intro={t`Shows your storage as a folder on this computer, so any app can open its files.`}
                    templates={{
                        isDisabled: submission.templatesDisabled,
                        onSelect: applyTemplate,
                        getOptions: getMergedOptions,
                        paths: {
                            get: () => pathsFromArgs({ source, destination: dest }),
                            set: (paths) => {
                                setSource(paths.sources?.[0] || undefined)
                                if (paths.destination) setDest(paths.destination)
                            },
                        },
                    }}
                />

                <MountSupportNotice />
                <StoppedMounts />
                <MountList />

                <section aria-label={t`New mount`} className="flex flex-col gap-3">
                    {mounts.length > 0 && <SectionTitle className="px-1" title={t`New mount`} />}
                    <PathFinder
                        sourcePath={source}
                        setSourcePath={setSource}
                        destPath={dest ?? suggestion}
                        setDestPath={(path) => setDest(path ?? '')}
                        switchable={false}
                        sourceOptions={{
                            label: t`Remote path`,
                            showPicker: true,
                            placeholder: t`Root path inside the remote`,
                            clearable: true,
                            allowedKeys: ['REMOTES', 'FAVORITES'],
                            showFiles: false,
                            remember: 'source',
                        }}
                        destOptions={{
                            label: t`Mount point`,
                            showPicker: true,
                            placeholder: windows
                                ? cloudFiles
                                    ? 'Ví dụ F:\\CloudDrive'
                                    : t`Next free drive letter`
                                : t`The local path to mount the remote to`,
                            clearable: true,
                            allowedKeys: ['LOCAL_FS', 'LOCAL_FS_EXTRA'],
                            showFiles: false,
                            problemOf: (path) =>
                                cloudFiles
                                    ? cloudFilesPathProblem(path, windows, pathProblem)
                                    : isDrive(path, windows)
                                      ? undefined
                                      : pathProblem(path),
                        }}
                        note={{
                            kind: 'info',
                            text: windows
                                ? cloudFiles
                                    ? 'Chọn một thư mục thật trên ổ NTFS (vd F:\\CloudDrive). File đã tải vẫn giữ nguyên kể cả khi tắt hoặc văng app.'
                                    : t`A drive letter like M:, or empty for the next free one.`
                                : t`An empty folder. It is made if it is missing.`,
                        }}
                    />
                </section>

                {windows && (
                    <div className="flex items-center justify-between gap-4 px-4 py-3.5 rounded-2xl bg-content1 shadow-[0_0_0_1px_rgb(0_0_0/0.06)] dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08)]">
                        <div className="flex flex-col gap-0.5">
                            <span className="font-medium text-small">
                                Chế độ Windows Cloud Files (Giống Dropbox — OpenCfDrive)
                            </span>
                            <span className="text-xs text-default-500">
                                Không cần WinFsp. Thư mục &amp; file đã tải offline vẫn còn nguyên
                                trên ổ đĩa khi app tắt hoặc văng; chuột phải trong Explorer để giữ
                                offline hoặc giải phóng dung lượng.
                            </span>
                        </div>
                        <Switch
                            size="sm"
                            isSelected={cloudFiles}
                            onValueChange={(next) => {
                                setCloudFiles(next)
                                if (next && dest && isDriveOrRoot(dest, windows)) {
                                    setDest(undefined)
                                }
                            }}
                            data-focus-visible="false"
                            classNames={{ wrapper: 'me-0' }}
                        />
                    </div>
                )}

                {!cloudFiles && (
                    <>
                        <CacheMode
                            group={groups.vfs}
                            fallback={typeof appWideCache === 'string' ? appWideCache : undefined}
                        />

                        <OptionsSection items={accordionItems} />
                    </>
                )}
            </OperationWindowContent>

            <OperationWindowFooter>
                <OperationFooter
                    {...submission.footer}
                    line={mountLine(source, mountPoint ?? '')}
                    startedLine={mountedLine}
                    startedAction={{
                        label: t`Open`,
                        icon: <FolderIcon className="size-5" />,
                        onPress: openMount,
                    }}
                    startedExtra={
                        <Button
                            size="lg"
                            variant="flat"
                            color="danger"
                            onPress={unmount}
                            className="font-medium"
                            data-focus-visible="false"
                        >
                            <Trans>Unmount</Trans>
                        </Button>
                    }
                    newLabel={t`New mount`}
                    newButtonPrimary={false}
                    showViewTransfers={false}
                />
            </OperationWindowFooter>
        </OperationPage>
    )
}
