import { t } from '@lingui/core/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { TerminalSquare as TerminalSquareIcon } from '@zappicon/react'
import { reportError } from '../../../lib/errors'
import { shellKeys } from '../../../lib/live'
import { pathLink } from '../../../lib/shell'
import BandwidthRow from './BandwidthRow'
import ProxyRows from './ProxyRows'
import { SettingsCard, SwitchRow } from './SettingsGroup'

export default function RcloneGroup() {
    return <PathLinkRow />
}

export function NetworkGroup() {
    return (
        <>
            <BandwidthRow />
            <ProxyRows />
        </>
    )
}

function PathLinkRow() {
    const queryClient = useQueryClient()
    const statusQuery = useQuery({ queryKey: shellKeys.pathLink, queryFn: () => pathLink.status() })

    const toggleMutation = useMutation({
        mutationFn: (enable: boolean) => (enable ? pathLink.enable() : pathLink.disable()),
        onError: async (e) => {
            await reportError(e, { title: t`PATH integration`, fallback: String(e) })
            await queryClient.invalidateQueries({ queryKey: shellKeys.pathLink })
        },
    })

    const status = statusQuery.data

    return (
        <SettingsCard
            icon={TerminalSquareIcon}
            tone="sky"
            title={t`Terminal command`}
            description={t`Add Z-Cloud to your system PATH so you can use its command from any terminal window.`}
        >
            <SwitchRow
                title={t`Add the command to PATH`}
                description={
                    <>
                        {status && !status.supported
                            ? t`This copy of Z-Cloud is missing its command-line helper. Install Z-Cloud or use the portable version to add this command.`
                            : t`Once enabled, you can run the Z-Cloud command from any folder.`}
                        {status?.warning && (
                            <span className="block mt-1 text-warning">{status.warning}</span>
                        )}
                    </>
                }
                isSelected={status?.enabled ?? false}
                isDisabled={toggleMutation.isPending || !status?.supported}
                onValueChange={(checked) => toggleMutation.mutate(checked)}
            />
        </SettingsCard>
    )
}
