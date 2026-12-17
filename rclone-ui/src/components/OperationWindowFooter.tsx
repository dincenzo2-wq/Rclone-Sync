export default function OperationWindowFooter({ children }: { children: React.ReactNode }) {
    return (
        <div className="sticky bottom-0 z-50 w-full max-w-3xl px-5 pt-6 pb-4 mx-auto pointer-events-none">
            <div
                aria-hidden={true}
                className="absolute inset-x-0 bottom-0 -z-10 top-0 bg-linear-to-t from-background from-55% to-transparent dark:from-[#0e1116]"
            />
            <div className="flex items-center gap-2 p-2 pointer-events-auto rounded-xl bg-content1 ring-1 ring-black/[0.07] shadow-[0_8px_24px_-12px_rgb(0_0_0/0.3)] dark:ring-white/[0.09] dark:shadow-[0_8px_24px_-12px_rgb(0_0_0/0.7)]">
                {children}
            </div>
        </div>
    )
}
