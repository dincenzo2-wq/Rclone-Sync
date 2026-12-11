import { Button, cn, Drawer, DrawerBody, DrawerContent, Input } from '@heroui/react'
import { useMutation } from '@tanstack/react-query'
import { PlugSimple as PlugSimpleIcon } from '@zappicon/react'
import { type MutableRefObject, useEffect, useRef, useState } from 'react'
import { coreError, formatErrorMessage, refusedFields, reportError } from '../../../lib/errors'
import { followSession, sessionFailure } from '../../../lib/reconnect'
import {
    cancelSession,
    checkRemote,
    startSession,
    useNameProblem,
    useRemoteConfig,
    useRemoteHealth,
} from '../../../lib/remotes'
import { message } from '../../../lib/shell'
import Alert from '../../components/Alert'
import { BackendTile, backendLabel } from '../../components/BackendIcon'
import EmptyState from '../../components/EmptyState'
import { toneButton } from '../../components/look/buttons'
import { Panel } from '../../components/look/Panel'
import { SectionTitle } from '../../components/look/SectionTitle'
import { StatusDot } from '../../components/look/Status'
import { SHEET_COLUMN, SheetFooter, SheetHeader, sheetClass } from '../../components/SettingsWindow'
import { useUnsavedChanges } from '../../components/unsaved'
import { WINDOWS } from '../../routes'
import { healthStatus, reconnect } from './RemoteCard'
import RemoteFields, { useRemoteForm, valuesAsText } from './RemoteFields'

const LOCKED_FIELDS = ['provider'] as const

export default function RemoteEditDrawer({
    remoteName,
    onClose,
    isOpen,
}: {
    remoteName: string
    onClose: () => void
    isOpen: boolean
}) {
    const { data: saved, isFetchedAfterMount, isError, error } = useRemoteConfig(remoteName)
    const missing = isError && coreError(error)?.code === 'not_found'

    const { refetch: refetchHealth } = useRemoteHealth()
    useEffect(() => {
        if (!isOpen) return
        checkRemote(remoteName)
            .then(() => refetchHealth())
            .catch((e: unknown) => console.warn('[remotes] checking the remote', e))
    }, [isOpen, remoteName, refetchHealth])
    const [seededFor, setSeededFor] = useState<string>()
    const seeded = seededFor === remoteName
    if (!seeded && saved && isFetchedAfterMount && !isError) setSeededFor(remoteName)

    const session = useRef<string | null>(null)
    const closed = () => {
        if (session.current) cancelSession(session.current)
        session.current = null
        onClose()
    }

    const [edited, setEdited] = useState(false)
    const unsaved = useUnsavedChanges(isOpen && edited)
    const requestClose = async () => {
        if (await unsaved.confirm()) closed()
    }

    return (
        <Drawer
            isOpen={isOpen}
            placement={'bottom'}
            size="full"
            onClose={requestClose}
            hideCloseButton={true}
        >
            <DrawerContent className={sheetClass()}>
                {(close) =>
                    seeded && saved ? (
                        <EditForm
                            key={remoteName}
                            remoteName={remoteName}
                            saved={saved}
                            session={session}
                            close={close}
                            onEdited={setEdited}
                            forget={unsaved.forget}
                        />
                    ) : missing ? (
                        <DrawerBody>
                            <EmptyState
                                icon={PlugSimpleIcon}
                                tone={WINDOWS.remotes.tone}
                                title="Không tìm thấy tài khoản"
                                description={`Rclone không có tài khoản nào tên "${remoteName}". Có thể tài khoản đã bị đổi tên hoặc xóa.`}
                                actions={
                                    <Button
                                        variant="flat"
                                        onPress={close}
                                        data-focus-visible="false"
                                    >
                                        Đóng
                                    </Button>
                                }
                            />
                        </DrawerBody>
                    ) : (
                        <>
                            <SheetHeader
                                tile={<BackendTile type={undefined} size="xl" />}
                                title={`Chỉnh sửa ${remoteName}`}
                                description={
                                    isError
                                        ? 'Không đọc được cấu hình tài khoản.'
                                        : 'Đang tải cấu hình…'
                                }
                            />
                            <DrawerBody>
                                <div className={cn(SHEET_COLUMN, 'flex flex-col gap-6 py-2')}>
                                    {isError ? (
                                        <Alert
                                            color="danger"
                                            variant="faded"
                                            title="Không đọc được cấu hình tài khoản"
                                        >
                                            <p className="text-small [overflow-wrap:anywhere]">
                                                {formatErrorMessage(error)}
                                            </p>
                                        </Alert>
                                    ) : (
                                        <FormSkeleton />
                                    )}
                                </div>
                            </DrawerBody>
                            {isError && (
                                <SheetFooter>
                                    <Button
                                        variant="flat"
                                        onPress={close}
                                        data-focus-visible="false"
                                    >
                                        Đóng
                                    </Button>
                                </SheetFooter>
                            )}
                        </>
                    )
                }
            </DrawerContent>
        </Drawer>
    )
}

function EditForm({
    remoteName,
    saved,
    session,
    close,
    onEdited,
    forget,
}: {
    remoteName: string
    saved: Record<string, string>
    session: MutableRefObject<string | null>
    close: () => void
    onEdited: (edited: boolean) => void
    forget: () => void
}) {
    const [seed] = useState(saved)
    const [name, setName] = useState(remoteName)
    const renaming = name !== remoteName
    const nameProblem = useNameProblem(name, renaming)
    const [renameError, setRenameError] = useState<string>()
    const nameError = nameProblem || renameError

    const [showMore, setShowMore] = useState(false)
    const health = useRemoteHealth().data?.[remoteName]
    const [fault, setFault] = useState<string>()
    const nextFault =
        health?.state === 'faulty' ? health.error : health?.state === 'checking' ? fault : undefined
    if (nextFault !== fault) setFault(nextFault)

    const form = useRemoteForm({ saved: seed })
    const { pending: config, setPending: setConfig, effective, fields, missingCredentials } = form

    const edited =
        renaming || Object.entries(config).some(([k, v]) => String(v ?? '') !== (seed[k] ?? ''))
    useEffect(() => {
        onEdited(edited)
    }, [edited, onEdited])
    useEffect(() => () => onEdited(false), [onEdited])

    const updateRemoteMutation = useMutation({
        mutationFn: async () => {
            const first = await startSession({
                kind: 'update',
                name: remoteName,
                newName: renaming ? name : '',
                values: valuesAsText(config),
            })
            session.current = first.id
            const end = await followSession(first, remoteName)
            if (end?.state === 'failed') {
                if (end.field === 'newName' && end.error) {
                    setRenameError(end.error)
                    return null
                }
                throw new Error(sessionFailure(end, 'Đã xảy ra lỗi không xác định'))
            }
            return end
        },
        onSuccess: async (end) => {
            if (end?.state !== 'done') return
            if (end.notRewritten.length > 0) {
                const newName = end.resultName
                const places = end.notRewritten.join('\n')
                await message(
                    `Tài khoản đã được đổi tên thành "${newName}", nhưng các mục sau vẫn giữ tên "${remoteName}":\n\n${places}`,
                    {
                        title: 'Đã đổi tên',
                        kind: 'warning',
                    }
                )
            }
            forget()
            close()
        },
        onError: async (error) => {
            const refused = refusedFields(error).newName
            if (refused) {
                setRenameError(refused)
                return
            }
            await reportError(error, {
                title: 'Không thể cập nhật tài khoản',
                fallback: 'Đã xảy ra lỗi không xác định',
                log: ['Failed to update remote:'],
            })
        },
    })

    const type = seed.type
    const backend = backendLabel(type)
    const status = healthStatus(health)
    const isDrive = type === 'drive'

    return (
        <>
            <SheetHeader
                tile={<BackendTile type={type} alt={backendLabel(type)} size="xl" />}
                title={`Chỉnh sửa ${remoteName}`}
                description={
                    <span className="flex items-center gap-1.5">
                        {backend}
                        {status && (
                            <>
                                <span aria-hidden={true}>·</span>
                                <StatusDot kind={status.kind} />
                                {status.label}
                            </>
                        )}
                    </span>
                }
            />
            <DrawerBody>
                <div className={cn(SHEET_COLUMN, 'flex flex-col gap-6 py-2')}>
                    {fault !== undefined && (
                        <Alert
                            color="danger"
                            variant="faded"
                            title="Tài khoản này đang gặp lỗi kết nối"
                            endContent={
                                health?.state === 'faulty' &&
                                health.canReconnect && (
                                    <Button
                                        size="sm"
                                        color="danger"
                                        variant="flat"
                                        className="self-center shrink-0"
                                        startContent={<PlugSimpleIcon className="size-4" />}
                                        onPress={() => reconnect(remoteName)}
                                    >
                                        Đăng nhập lại
                                    </Button>
                                )
                            }
                        >
                            <p className="text-small [overflow-wrap:anywhere]">{fault}</p>
                        </Alert>
                    )}
                    <Panel className="flex flex-col gap-4 p-5">
                        <Input
                            id="edit-remote-name"
                            name="name"
                            label="Tên gợi nhớ"
                            labelPlacement="outside"
                            placeholder="VD: Drive công việc, Team Media..."
                            value={name}
                            onValueChange={(value) => {
                                setName(value)
                                setRenameError(undefined)
                            }}
                            isInvalid={!!nameError}
                            errorMessage={nameError}
                            description={
                                renaming && !nameError
                                    ? 'Lưu lại sẽ đổi tên tài khoản. Các mục yêu thích và cấu hình gắn ổ đĩa sẽ tự cập nhật theo tên mới.'
                                    : undefined
                            }
                            autoComplete="off"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                        />
                    </Panel>

                    {(fields.normal.length > 0 || fields.advanced.length > 0) && (
                        <section
                            aria-labelledby="edit-remote-options"
                            className="flex flex-col gap-3"
                        >
                            <SectionTitle
                                id="edit-remote-options"
                                title={
                                    isDrive
                                        ? 'Cấu hình Google Drive'
                                        : backend
                                          ? `Cấu hình ${backend}`
                                          : 'Cấu hình tài khoản'
                                }
                                description={
                                    isDrive
                                        ? 'Chọn nhanh Ổ đĩa của tôi, Được chia sẻ với tôi hoặc Team Drive.'
                                        : 'Chỉ những mục bạn thay đổi mới được lưu lại.'
                                }
                            />
                            <Panel className="flex flex-col gap-4 p-5">
                                <RemoteFields
                                    mode="edit"
                                    editingRemoteName={remoteName}
                                    fields={fields}
                                    values={effective}
                                    saved={seed}
                                    setValues={setConfig}
                                    disabledFields={LOCKED_FIELDS}
                                    showMore={showMore}
                                    onToggleMore={() => setShowMore((prev) => !prev)}
                                />
                            </Panel>
                        </section>
                    )}
                </div>
            </DrawerBody>
            <SheetFooter>
                <Button variant="flat" onPress={close} data-focus-visible="false">
                    Đóng
                </Button>
                <Button
                    color="primary"
                    className={toneButton(WINDOWS.remotes.tone)}
                    isLoading={updateRemoteMutation.isPending}
                    isDisabled={
                        missingCredentials.length > 0 ||
                        !!nameProblem ||
                        !edited
                    }
                    data-focus-visible="false"
                    onPress={() => updateRemoteMutation.mutate()}
                >
                    {updateRemoteMutation.isPending ? 'Đang lưu…' : 'Lưu thay đổi'}
                </Button>
            </SheetFooter>
        </>
    )
}

function FormSkeleton() {
    const bar = 'rounded-full bg-default-200/70 animate-pulse motion-reduce:animate-none'
    return (
        <div
            aria-busy={true}
            aria-label="Đang đọc cấu hình tài khoản"
            className="flex flex-col gap-6"
        >
            {[1, 3].map((count) => (
                <Panel key={count} className="flex flex-col gap-5 p-5">
                    {Array.from({ length: count }, (_, i) => (
                        <div key={i} className="flex flex-col gap-2.5">
                            <span className={cn(bar, 'w-24 h-3')} />
                            <span className="h-10 rounded-xl bg-default-100 animate-pulse motion-reduce:animate-none" />
                        </div>
                    ))}
                </Panel>
            ))}
        </div>
    )
}
