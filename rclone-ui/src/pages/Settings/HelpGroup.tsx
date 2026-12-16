import { t } from '@lingui/core/macro'
import { useQuery } from '@tanstack/react-query'
import {
    ArrowRightSmall as ArrowRightIcon,
    Bug as BugIcon,
    Clipboard as ClipboardIcon,
    Folder as FolderIcon,
    MessagePlus as MessagePlusIcon,
} from '@zappicon/react'
import { type ComponentType, useMemo, useState } from 'react'
import { clipboard, message, openUrl, revealPath } from '../../../lib/shell'
import { IconTile } from '../../components/look/IconTile'
import type { Tone } from '../../components/look/tones'
import { toastSuccess } from '../../components/toast'
import { useAbout } from './AboutHeader'
import { FeatureRequestNotice } from './FeatureRequestNotice'
import { lastLogLines } from './logs'

export default function HelpGroup() {
    const { debug, logsFile } = useAbout()
    const logsQuery = useQuery({
        queryKey: ['about', 'logs'],
        queryFn: () => lastLogLines(30),
    })
    const jsonStringified = useMemo(() => (debug ? JSON.stringify(debug, null, 2) : ''), [debug])
    const [noticeOpen, setNoticeOpen] = useState(false)

    return (
        <>
            <div className="grid grid-cols-1 gap-3 min-[560px]:grid-cols-2">
                <HelpTile
                    icon={MessagePlusIcon}
                    tone="orange"
                    title={t`Request a feature`}
                    description={t`Suggest an idea on GitHub.`}
                    onPress={() => setNoticeOpen(true)}
                />
                <HelpTile
                    icon={BugIcon}
                    tone="red"
                    title={t`Report a problem`}
                    description={t`Opens a GitHub issue with your debug info and recent logs.`}
                    isDisabled={!debug}
                    onPress={() => {
                        const body = `ENTER YOUR DESCRIPTION OF THE ISSUE HERE


Debug Info:
\`\`\`json
${jsonStringified}
\`\`\`

Logs (last 30 lines):
\`\`\`
${logsQuery.data?.join('\n') ?? ''}
\`\`\`
`
                        openUrl(
                            `https://github.com/dincenzo2-wq/Rclone-Sync/issues/new?body=${encodeURIComponent(body)}`
                        )
                    }}
                />
                <HelpTile
                    icon={FolderIcon}
                    tone="blue"
                    title={t`Open the logs folder`}
                    description={t`See what Z-Cloud recorded as it ran.`}
                    onPress={async () => {
                        if (!logsFile) {
                            await message(t`Z-Cloud couldn't find its logs folder.`, {
                                title: t`Logs`,
                                kind: 'warning',
                            })
                            return
                        }
                        await revealPath(logsFile)
                    }}
                />
                <HelpTile
                    icon={ClipboardIcon}
                    tone="graphite"
                    title={t`Copy debug info`}
                    description={t`Versions and folders, to paste into a report.`}
                    isDisabled={!debug}
                    onPress={async () => {
                        await clipboard.setText(jsonStringified)
                        toastSuccess(t`Debug info copied`)
                    }}
                />
            </div>
            <FeatureRequestNotice isOpen={noticeOpen} onOpenChange={setNoticeOpen} />
        </>
    )
}

function HelpTile({
    icon,
    tone,
    title,
    description,
    isDisabled,
    onPress,
}: {
    icon: ComponentType<{ className?: string }>
    tone: Tone
    title: string
    description: string
    isDisabled?: boolean
    onPress: () => void
}) {
    return (
        <button
            type="button"
            disabled={isDisabled}
            onClick={onPress}
            className="group flex items-start gap-3 rounded-2xl bg-content1 p-4 text-left ring-1 ring-black/[0.055] transition-[box-shadow,transform,background-color] duration-150 hover:-translate-y-0.5 hover:shadow-[0_12px_26px_-18px_rgb(0_0_0/0.35)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:pointer-events-none disabled:opacity-50 dark:ring-white/[0.08] dark:hover:bg-white/[0.04]"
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
    )
}
