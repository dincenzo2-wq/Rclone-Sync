import { cn } from '@heroui/react'
import type { CSSProperties } from 'react'

const LOGO_MASK: CSSProperties = {
    maskImage: 'url(/logo-mark.png)',
    maskSize: 'contain',
    maskRepeat: 'no-repeat',
    maskPosition: 'center',
}

/** The Z-Cloud mark: signal green on its own dark tile, in every theme. */
export function BrandMark({ className }: { className?: string }) {
    return (
        <span
            aria-hidden={true}
            className={cn('grid shrink-0 place-items-center bg-brand-tile', className)}
        >
            <div className="bg-brand-mark" style={LOGO_MASK} />
        </span>
    )
}
