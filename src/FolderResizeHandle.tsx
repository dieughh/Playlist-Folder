import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { AddonApi } from '@pulsesync/addon-sdk'

const STORAGE_KEY = 'folder-panel-height-v1'
const COLLAPSED_MIN_HEIGHT = 94
const KEY_STEP = 24

function minHeight(handle: Element) {
    return Number.parseFloat(getComputedStyle(handle).getPropertyValue('--ps-folders-min-height')) || COLLAPSED_MIN_HEIGHT
}

function maxHeight(panel: Element, min: number) {
    const sidebar = panel.closest('[data-test-id="NAVBAR"]')
    const nativeList = sidebar?.querySelector('[class*="NavbarDesktop_scrollableContainer"]')
    const nativeContent = nativeList?.querySelector('[class*="NavbarDesktop_scrollableContent"]')
    const navigation = nativeContent?.querySelector(':scope > nav')
    const firstPin = [...(nativeContent?.querySelectorAll('[data-test-id="PIN_ITEM"]') ?? [])].find(pin => pin.getBoundingClientRect().height > 0)
    const top = nativeList?.getBoundingClientRect().top ?? sidebar?.getBoundingClientRect().top ?? 0
    const anchor = firstPin ?? navigation
    let anchorBottom = anchor?.getBoundingClientRect().bottom ?? top + 82
    for (let container = anchor?.parentElement; container && container !== nativeList; container = container.parentElement) {
        anchorBottom += container.scrollTop
    }
    const boundary = anchorBottom + (firstPin ? 2 : 16)
    return Math.max(min, Math.floor(panel.getBoundingClientRect().bottom - boundary))
}

export function useFolderPanelHeight(api: AddonApi) {
    const [height, setHeight] = useState<number>()
    const [bounds, setBounds] = useState({ min: COLLAPSED_MIN_HEIGHT, max: undefined as number | undefined })
    const panelRef = useRef<HTMLElement>(null)
    const changed = useRef(false)

    useEffect(() => {
        void api.storage
            .get<number>(STORAGE_KEY)
            .then(value => {
                if (!api.signal.aborted && !changed.current && typeof value === 'number' && Number.isFinite(value)) {
                    setHeight(value)
                }
            })
            .catch(error => {
                if (!api.signal.aborted) api.logger.warn('Не удалось загрузить высоту списка папок', error)
            })
    }, [api])

    useEffect(() => {
        const panel = panelRef.current
        const sidebar = panel?.closest('[data-test-id="NAVBAR"]')
        const handle = panel?.querySelector('.ps-playlist-folders__resize')
        if (!panel || !sidebar || !handle) return
        let frame = 0
        const measure = () => {
            frame = 0
            const min = minHeight(handle)
            const max = maxHeight(panel, min)
            setBounds(previous => (previous.min === min && previous.max === max ? previous : { min, max }))
        }
        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(measure)
        }
        const scroller = sidebar.querySelector('[class*="NavbarDesktop_scrollableContent"]')
        const geometry = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : undefined
        geometry?.observe(sidebar)
        geometry?.observe(panel)
        if (scroller) geometry?.observe(scroller)
        const observer = new MutationObserver(schedule)
        observer.observe(sidebar, { attributes: true, attributeFilter: ['class'] })
        if (scroller) observer.observe(scroller, { childList: true, subtree: true })
        const stopResize = api.listen(window, 'resize', schedule)
        const stopRoute = api.router.onChange(schedule)
        const stopScroll = api.listen(
            sidebar,
            'scroll',
            event => {
                if (event.target instanceof Element && !panel.contains(event.target)) schedule()
            },
            { capture: true, passive: true },
        )
        measure()
        return () => {
            geometry?.disconnect()
            observer.disconnect()
            cancelAnimationFrame(frame)
            stopResize()
            stopRoute()
            stopScroll()
        }
    }, [api])

    const resize = useCallback(
        (value: number, persist = false) => {
            changed.current = true
            setHeight(value)
            if (persist)
                void api.storage.set(STORAGE_KEY, value).catch(error => {
                    if (!api.signal.aborted) api.logger.warn('Не удалось сохранить высоту списка папок', error)
                })
        },
        [api],
    )

    const visibleHeight = height === undefined ? undefined : clamp(height, bounds.min, bounds.max ?? Infinity)
    return { height: visibleHeight, resize, minimum: bounds.min, limit: bounds.max, panelRef }
}

function measure(handle: HTMLElement) {
    const panel = handle.closest('.ps-playlist-folders')
    if (!panel) return null
    const rect = panel.getBoundingClientRect()
    const min = minHeight(handle)
    return { height: rect.height, min, max: maxHeight(panel, min) }
}

function clamp(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, Math.round(value)))
}

export function FolderResizeHandle({
    height,
    minimum,
    onResize,
}: {
    height?: number
    minimum: number
    onResize: (height: number, persist?: boolean) => void
}) {
    const drag = useRef<{ id: number; y: number; height: number; min: number; max: number; last?: number } | null>(null)
    const [resizing, setResizing] = useState(false)

    function finish(event: ReactPointerEvent<HTMLDivElement>) {
        const current = drag.current
        if (!current || current.id !== event.pointerId) return
        drag.current = null
        setResizing(false)
        if (current.last !== undefined) onResize(current.last, true)
    }

    return (
        <div
            className="ps-playlist-folders__resize"
            role="separator"
            tabIndex={0}
            aria-orientation="horizontal"
            aria-label="Высота списка папок"
            aria-valuemin={minimum}
            aria-valuenow={height}
            title="Потяни вверх или вниз, чтобы изменить высоту списка"
            data-resizing={resizing}
            onPointerDown={event => {
                if (event.button !== 0) return
                const size = measure(event.currentTarget)
                if (!size) return
                event.preventDefault()
                event.currentTarget.setPointerCapture(event.pointerId)
                drag.current = { id: event.pointerId, y: event.clientY, ...size }
                setResizing(true)
            }}
            onPointerMove={event => {
                const current = drag.current
                if (!current || current.id !== event.pointerId) return
                if (!(event.buttons & 1)) {
                    finish(event)
                    return
                }
                const next = clamp(current.height + current.y - event.clientY, current.min, current.max)
                if (next === current.last) return
                current.last = next
                onResize(next)
            }}
            onPointerUp={finish}
            onPointerCancel={finish}
            onLostPointerCapture={finish}
            onKeyDown={event => {
                if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
                const size = measure(event.currentTarget)
                if (!size) return
                event.preventDefault()
                const next =
                    event.key === 'Home' ? size.min : event.key === 'End' ? size.max : size.height + (event.key === 'ArrowUp' ? KEY_STEP : -KEY_STEP)
                onResize(clamp(next, size.min, size.max), true)
            }}
        />
    )
}
