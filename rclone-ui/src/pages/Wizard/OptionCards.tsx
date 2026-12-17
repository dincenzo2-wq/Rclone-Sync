import { cn } from '@heroui/react'
import { Check as CheckIcon } from '@zappicon/react'
import { IconTile } from '../../components/look/IconTile'
import { SURFACE, SURFACE_HOVER } from '../../components/look/Panel'
import type { Tone } from '../../components/look/tones'
import type { Choice } from './flow'

const NEUTRAL: Tone = 'blue'

export default function OptionCards<K extends string>({
    labelledBy,
    choices,
    value,
    onPick,
}: {
    labelledBy: string
    choices: Choice<K>[]
    value?: K
    onPick: (key: K) => void
}) {
    return (
        <fieldset aria-labelledby={labelledBy} className="grid min-w-0 grid-cols-2 gap-3">
            {choices.map((choice) => {
                const picked = choice.key === value
                const tone = choice.tone ?? NEUTRAL
                return (
                    <button
                        key={choice.key}
                        type="button"
                        aria-pressed={picked}
                        onClick={() => onPick(choice.key)}
                        className={cn(
                            SURFACE,
                            'relative flex items-start gap-3.5 p-4 text-left outline-none transition-colors duration-150',
                            'focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                            SURFACE_HOVER,
                            picked && 'ring-2 ring-primary'
                        )}
                    >
                        {choice.icon && <IconTile icon={choice.icon} tone={tone} size="lg" />}
                        <span className="flex flex-col flex-1 min-w-0 gap-0.5 pr-5">
                            <span className="font-semibold leading-snug">{choice.title}</span>
                            <span className="leading-snug text-small text-default-500 text-pretty">
                                {choice.description}
                            </span>
                        </span>
                        <span
                            aria-hidden={true}
                            className={cn(
                                'absolute grid rounded-full top-3 right-3 size-5 place-items-center',
                                picked
                                    ? 'bg-primary text-primary-foreground'
                                    : 'ring-1 ring-inset ring-default-300 dark:ring-default-200'
                            )}
                        >
                            {picked && <CheckIcon className="size-3.5" />}
                        </span>
                    </button>
                )
            })}
        </fieldset>
    )
}
