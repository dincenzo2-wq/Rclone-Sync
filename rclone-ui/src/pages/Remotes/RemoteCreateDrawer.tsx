import {
    Autocomplete,
    AutocompleteItem,
    Button,
    cn,
    Drawer,
    DrawerBody,
    DrawerContent,
    Input,
} from '@heroui/react'
import { useMutation } from '@tanstack/react-query'
import { ArrowsRotate as ArrowsRotateIcon, Cloud as CloudIcon } from '@zappicon/react'
import { type Key, startTransition, useCallback, useEffect, useRef, useState } from 'react'
import { formatErrorMessage, refusedFields } from '../../../lib/errors'
import { followSession, sessionFailure } from '../../../lib/reconnect'
import { cancelSession, startSession, useNameProblem } from '../../../lib/remotes'
import { message } from '../../../lib/shell'
import BackendIcon, { BackendTile, backendLabel } from '../../components/BackendIcon'
import { toneButton } from '../../components/look/buttons'
import { IconTile } from '../../components/look/IconTile'
import { Panel, SURFACE, SURFACE_HOVER } from '../../components/look/Panel'
import { SectionTitle } from '../../components/look/SectionTitle'
import { SHEET_COLUMN, SheetFooter, SheetHeader, sheetClass } from '../../components/SettingsWindow'
import { useUnsavedChanges } from '../../components/unsaved'
import { WINDOWS } from '../../routes'
import RemoteFields, { shownValues, useRemoteForm, valuesAsText } from './RemoteFields'

const LOOK = WINDOWS.remotes

export const POPULAR = ['drive', 'dropbox', 'onedrive', 's3', 'b2', 'iclouddrive', 'sftp', 'webdav']

export default function RemoteCreateDrawer({
    isOpen,
    type,
    onClose,
}: {
    isOpen: boolean
    type?: string
    onClose: () => void
}) {
    const form = useRemoteForm()
    const {
        pending: config,
        setPending: setConfig,
        backends,
        fields,
        fieldsReady,
        missingCredentials,
    } = form

    // rclone's config/create overwrites a section with the same name before it runs any login,
    // so a name clash is caught while typing.
    const nameError = useNameProblem(config.name ?? '', !!config.name)

    const [refused, setRefused] = useState<{ name?: string; type?: string }>({})
    const [showMore, setShowMore] = useState(false)
    const lastSuggestedName = useRef<string>('')

    const optionsFilled = Object.entries(config).some(
        ([k, v]) => k !== 'name' && k !== 'type' && v !== undefined && v !== null && v !== ''
    )

    const session = useRef<string | null>(null)

    const edited = Object.values(config).some((v) => v !== undefined && v !== null && v !== '')
    const unsaved = useUnsavedChanges(isOpen && edited)

    const createRemoteMutation = useMutation({
        mutationFn: async ({
            name,
            type,
            values,
        }: {
            name: string
            type: string
            values: Record<string, string>
        }) => {
            const first = await startSession({ kind: 'create', name, type, values })
            session.current = first.id
            const end = await followSession(first, name)
            if (end?.state === 'failed') {
                throw new Error(sessionFailure(end, 'Đã xảy ra lỗi không xác định'))
            }
            return end?.state === 'done'
        },
        onSuccess: (created) => {
            if (!created) return
            unsaved.forget()
            close()
        },
        onError: async (error) => {
            console.error('Failed to create remote:', error)
            const fields = refusedFields(error)
            if (fields.name || fields.type) {
                setRefused({ name: fields.name, type: fields.type })
                return
            }
            await message(formatErrorMessage(error, 'Đã xảy ra lỗi không xác định'), {
                title: 'Không thể tạo tài khoản',
                kind: 'error',
            })
        },
    })

    const reset = useCallback(() => {
        setConfig({})
        setRefused({})
        lastSuggestedName.current = ''
        createRemoteMutation.reset()
    }, [setConfig, createRemoteMutation])

    const close = () => {
        if (session.current) cancelSession(session.current)
        session.current = null
        startTransition(reset)
        onClose()
    }

    const requestClose = async () => {
        if (await unsaved.confirm()) close()
    }

    const handleTypeChange = useCallback(
        (key: Key | null) => {
            const newType = key ? String(key) : undefined
            setConfig((prev) => ({ name: prev.name, type: newType }))
            setRefused((prev) => ({ ...prev, type: undefined }))
        },
        [setConfig]
    )

    const handleSuggestName = useCallback(
        (suggested: string) => {
            setConfig((prev) => {
                const current = String(prev.name ?? '').trim()
                if (!current || current === lastSuggestedName.current) {
                    lastSuggestedName.current = suggested
                    return { ...prev, name: suggested }
                }
                return prev
            })
        },
        [setConfig]
    )

    useEffect(() => {
        if (isOpen && type) handleTypeChange(type)
    }, [isOpen, type, handleTypeChange])

    const chosen = config.type
    const backend = chosen ? backendLabel(chosen) : ''
    const isDrive = chosen === 'drive'
    const popular = POPULAR.filter((type) => backends.some((b) => b.name === type))

    return (
        <Drawer
            isOpen={isOpen}
            placement={'bottom'}
            size="full"
            onClose={requestClose}
            hideCloseButton={true}
        >
            <DrawerContent className={sheetClass()}>
                {(closeDrawer) => (
                    <>
                        <SheetHeader
                            tile={
                                chosen ? (
                                    <BackendTile type={chosen} size="xl" />
                                ) : (
                                    <IconTile icon={CloudIcon} tone={LOOK.tone} size="xl" />
                                )
                            }
                            title={chosen ? `Thêm tài khoản ${backend}` : 'Thêm tài khoản mới'}
                            description={
                                isDrive
                                    ? 'Chọn loại dữ liệu (My Drive, Share, Team Drive), đặt tên và bấm Tạo.'
                                    : chosen
                                      ? 'Điền thông tin cần thiết rồi bấm Tạo. Bạn chỉ cần đăng nhập một lần.'
                                      : 'Đặt tên gợi nhớ, chọn loại lưu trữ đám mây và làm theo hướng dẫn.'
                            }
                            actions={
                                <Button
                                    size="sm"
                                    variant="light"
                                    startContent={<ArrowsRotateIcon className="size-3.5" />}
                                    onPress={() => {
                                        setConfig({})
                                        setRefused({})
                                        lastSuggestedName.current = ''
                                    }}
                                    isDisabled={!edited}
                                    data-focus-visible="false"
                                >
                                    Làm lại
                                </Button>
                            }
                        />
                        <DrawerBody id="create-form-body">
                            <div className={cn(SHEET_COLUMN, 'flex flex-col gap-6 py-2')}>
                                <Panel className="flex flex-col gap-4 p-5">
                                    <Input
                                        id="remote-name"
                                        name="name"
                                        label="Tên gợi nhớ"
                                        labelPlacement="outside"
                                        placeholder="VD: Drive công việc, Team Media..."
                                        value={config.name || ''}
                                        onValueChange={(value) => {
                                            setConfig({ ...config, name: value })
                                            setRefused((prev) => ({ ...prev, name: undefined }))
                                        }}
                                        isRequired={true}
                                        isInvalid={!!(nameError || refused.name)}
                                        errorMessage={nameError || refused.name}
                                        autoComplete="off"
                                        autoCapitalize="off"
                                        autoCorrect="off"
                                        spellCheck="false"
                                    />

                                    <Autocomplete
                                        id="remote-type"
                                        name="type"
                                        label="Loại lưu trữ"
                                        labelPlacement="outside"
                                        placeholder="Chọn loại lưu trữ hoặc gõ để tìm"
                                        selectedKey={config.type ?? null}
                                        onSelectionChange={handleTypeChange}
                                        isRequired={true}
                                        isInvalid={!!refused.type}
                                        errorMessage={refused.type}
                                        description={
                                            optionsFilled
                                                ? 'Đổi loại lưu trữ sẽ xóa các cấu hình đã điền bên dưới.'
                                                : undefined
                                        }
                                        startContent={
                                            chosen ? (
                                                <BackendIcon
                                                    type={chosen}
                                                    className="size-5 shrink-0"
                                                />
                                            ) : undefined
                                        }
                                        itemHeight={42}
                                        autoCapitalize="off"
                                        autoComplete="off"
                                        autoCorrect="off"
                                        spellCheck="false"
                                    >
                                        {backends.map((backend) => (
                                            <AutocompleteItem
                                                key={backend.name}
                                                startContent={
                                                    <BackendIcon
                                                        type={backend.name}
                                                        alt={backend.name}
                                                        className="size-8"
                                                    />
                                                }
                                            >
                                                {backend.description || backend.name}
                                            </AutocompleteItem>
                                        ))}
                                    </Autocomplete>
                                </Panel>

                                {!chosen && popular.length > 0 && (
                                    <section
                                        aria-labelledby="popular-types"
                                        className="flex flex-col gap-3"
                                    >
                                        <SectionTitle
                                            id="popular-types"
                                            title="Phổ biến"
                                            description="Chọn nhanh dịch vụ bên dưới hoặc tìm trong danh sách ở trên."
                                        />
                                        <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                                            {popular.map((type) => (
                                                <li key={type}>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleTypeChange(type)}
                                                        className={cn(
                                                            'flex flex-col items-center w-full gap-2.5 px-3 py-4 outline-none',
                                                            SURFACE,
                                                            SURFACE_HOVER,
                                                            'transition-[translate,scale,box-shadow] duration-150 ease-out hover:-translate-y-0.5 active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-primary motion-reduce:transition-none motion-reduce:hover:translate-y-0'
                                                        )}
                                                    >
                                                        <BackendTile type={type} size="xl" />
                                                        <span className="font-medium text-small">
                                                            {backendLabel(type)}
                                                        </span>
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                )}

                                {chosen &&
                                    (fields.normal.length > 0 || fields.advanced.length > 0) && (
                                        <section
                                            aria-labelledby="remote-options"
                                            className="flex flex-col gap-3"
                                        >
                                            <SectionTitle
                                                id="remote-options"
                                                title={
                                                    isDrive
                                                        ? 'Cấu hình Google Drive'
                                                        : `Cấu hình ${backend}`
                                                }
                                                description={
                                                    isDrive
                                                        ? 'Thiết lập nhanh cho Drive cá nhân, mục Được chia sẻ hoặc Team Drive.'
                                                        : 'Phần lớn có thể giữ nguyên mặc định. Trình duyệt sẽ mở để đăng nhập khi bạn bấm Tạo.'
                                                }
                                            />
                                            <Panel className="flex flex-col gap-4 p-5">
                                                <RemoteFields
                                                    key={config.type ?? ''}
                                                    mode="create"
                                                    fields={fields}
                                                    values={config}
                                                    setValues={setConfig}
                                                    showMore={showMore}
                                                    onToggleMore={() =>
                                                        setShowMore((prev) => !prev)
                                                    }
                                                    onSuggestName={handleSuggestName}
                                                />
                                            </Panel>
                                        </section>
                                    )}
                            </div>
                        </DrawerBody>
                        <SheetFooter>
                            <Button variant="flat" onPress={closeDrawer} data-focus-visible="false">
                                Hủy
                            </Button>
                            <Button
                                color="primary"
                                className={toneButton(LOOK.tone)}
                                isLoading={createRemoteMutation.isPending}
                                isDisabled={
                                    missingCredentials.length > 0 ||
                                    !config.name ||
                                    !!nameError ||
                                    !fieldsReady
                                }
                                data-focus-visible="false"
                                onPress={() => {
                                    const { name, type, ...values } = config
                                    setRefused({})
                                    const filtered = {
                                        ...shownValues(values, fields),
                                        ...(values.token ? { token: values.token } : {}),
                                    }
                                    createRemoteMutation.mutate({
                                        name,
                                        type: type ?? '',
                                        values: valuesAsText(filtered),
                                    })
                                }}
                            >
                                {createRemoteMutation.isPending ? 'Đang tạo…' : 'Tạo tài khoản'}
                            </Button>
                        </SheetFooter>
                    </>
                )}
            </DrawerContent>
        </Drawer>
    )
}
