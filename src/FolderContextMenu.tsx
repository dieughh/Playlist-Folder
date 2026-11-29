import { useLayoutEffect, useRef } from 'react'
import { YandexMusicIcon } from '@pulsesync/addon-sdk'
import type { YandexMusicIconName } from '@pulsesync/addon-sdk'

export type FolderMenuItem = {
    label: string
    icon: YandexMusicIconName
    disabled?: boolean
    flip?: boolean
    run: () => void
}

export function FolderContextMenu({ x, y, items, onClose }: { x: number; y: number; items: FolderMenuItem[]; onClose: () => void }) {
    const ref = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const menu = ref.current
        if (!menu) return
        menu.showPopover()
        const { offsetWidth, offsetHeight } = menu
        menu.style.left = `${Math.max(8, Math.min(x, document.documentElement.clientWidth - offsetWidth - 8))}px`
        menu.style.top = `${Math.max(8, Math.min(y, document.documentElement.clientHeight - offsetHeight - 8))}px`
        menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    }, [x, y])

    return (
        <div
            ref={ref}
            popover="auto"
            role="menu"
            aria-label="Действия в папках"
            className="ps-folders-menu"
            onToggle={event => {
                if (event.newState === 'closed') onClose()
            }}
            onKeyDown={event => {
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
                event.preventDefault()
                const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
                const current = buttons.findIndex(button => button === document.activeElement)
                const index =
                    event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? buttons.length - 1
                          : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
                buttons[index]?.focus()
            }}
        >
            {items.map(item => (
                <button
                    type="button"
                    role="menuitem"
                    key={item.label}
                    disabled={item.disabled}
                    onClick={() => {
                        onClose()
                        item.run()
                    }}
                >
                    <YandexMusicIcon name={item.icon} size="xxs" className={item.flip ? 'ps-folders-menu__flip' : undefined} />
                    <span>{item.label}</span>
                </button>
            ))}
        </div>
    )
}
