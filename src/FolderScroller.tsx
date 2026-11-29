import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

export function FolderScroller({ children }: { children: ReactNode }) {
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const thumb = useRef<HTMLDivElement>(null)
    useEffect(() => () => clearTimeout(timer.current), [])
    return (
        <div className="ps-folders-scroller">
            <div
                className="ps-playlist-folders__scroll"
                onScroll={event => {
                    const indicator = thumb.current
                    if (!indicator) return
                    const { clientHeight, scrollHeight, scrollTop } = event.currentTarget
                    clearTimeout(timer.current)
                    if (scrollHeight <= clientHeight) {
                        delete indicator.dataset.visible
                        return
                    }
                    const height = Math.min(clientHeight, Math.max(20, (clientHeight * clientHeight) / scrollHeight))
                    const offset = (scrollTop * (clientHeight - height)) / (scrollHeight - clientHeight)
                    indicator.style.height = `${height}px`
                    indicator.style.transform = `translateY(${offset}px)`
                    indicator.dataset.visible = 'true'
                    timer.current = setTimeout(() => delete indicator.dataset.visible, 720)
                }}
            >
                {children}
            </div>
            <div ref={thumb} className="ps-folders-scroller__thumb" aria-hidden="true" />
        </div>
    )
}
