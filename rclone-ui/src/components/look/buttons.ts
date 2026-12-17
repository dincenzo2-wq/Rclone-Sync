import type { Tone } from './tones'

/**
 * Flat action colours: destructive actions are red, everything else uses the one primary accent.
 * Tone names from routes still work as inputs, so callers do not need to change.
 */
export function toneButton(tone: Tone): string {
    return tone === 'red'
        ? 'bg-danger text-danger-foreground data-[hover=true]:bg-danger/90'
        : 'bg-primary text-primary-foreground data-[hover=true]:bg-primary/90'
}
