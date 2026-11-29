import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { DragEvent, MouseEvent, RefObject } from 'react'
import { defineAddon, YandexMusicIcon } from '@pulsesync/addon-sdk'
import type { AddonApi, AddonComponentProps } from '@pulsesync/addon-sdk'

import addonConfig from '../addon.config.mjs'
import { FolderContextMenu } from './FolderContextMenu'
import type { FolderMenuItem } from './FolderContextMenu'
import { FolderEditor } from './FolderEditor'
import { FolderIcon } from './FolderIcon'
import { FolderPicker } from './FolderPicker'
import { FolderResizeHandle, useFolderPanelHeight } from './FolderResizeHandle'
import { FolderScroller } from './FolderScroller'
import { createFolderStore, moveFolderTo, movePlaylist, playlistFromMenu, playlistPath } from './folders'
import type { Folder, FolderDetails, Playlist } from './folders'
import { canPlayPath, playPath } from './playback'
import {
    coverForLink,
    ENTITY_CARD,
    entitySubtitle,
    findNativePlaylists,
    pageEntry,
    playlistLinkFrom,
    playlistTitleForLink,
    WAVE_PLAYER_COVER,
} from './playlist-covers'
import { enrichWave, pinnedWaves, playWave, waveFromPin, waveFromTarget, waveFromTitle } from './waves'
import './styles.css'

const NAVBAR = '[data-test-id="NAVBAR"]'
const SIDEBAR = `${NAVBAR} [class*="NavbarDesktop_scrollableContainer"]`
const MOUNT_ATTRIBUTE = 'data-ps-playlist-folders-mount'
const FOLDER_DRAG = 'application/x-pulsesync-playlist-folder'
const PLAYLIST_DRAG = 'application/x-pulsesync-folder-playlist'

let store: ReturnType<typeof createFolderStore>
let nativeDrag: Playlist | null = null

async function reportError(api: AddonApi, error: unknown) {
    if (api.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return
    api.logger.error('Ошибка папок плейлистов', error)
    await api.notifications.error('Не удалось обновить папки плейлистов.')
}

async function editFolderDetails(api: AddonApi, initial?: FolderDetails) {
    let details: FolderDetails | undefined
    const saved = await api.modals.open(props => (
        <FolderEditor
            {...props}
            initial={initial}
            onSave={value => {
                details = value
            }}
        />
    ))
    return saved ? details : undefined
}

async function createFolder(api: AddonApi, playlist?: Playlist) {
    const details = await editFolderDetails(api)
    if (!details) return
    const folder: Folder = { id: crypto.randomUUID(), ...details, playlists: [], expanded: !playlist }
    await store.update(folders => {
        const next = [...folders, folder]
        return playlist ? movePlaylist(next, playlist, folder.id) : next
    })
}

async function chooseDestination(api: AddonApi, playlist: Playlist) {
    await store.load()
    const folders = store.getSnapshot()
    if (!folders.length) {
        await createFolder(api, await enrichWave(api, playlist))
        return
    }
    const current = folders.find(folder => folder.playlists.some(item => item.path === playlist.path))
    let destination = ''
    const confirmed = await api.modals.open(props => (
        <FolderPicker
            {...props}
            folders={folders}
            title={playlist.title}
            current={current?.id}
            onChoose={id => {
                destination = id
            }}
        />
    ))
    if (!confirmed) return
    if (destination === 'new') await createFolder(api, await enrichWave(api, playlist))
    else if (destination && destination !== current?.id) {
        const entry = await enrichWave(api, playlist)
        await store.update(state => movePlaylist(state, entry, destination))
    }
}

function playlistFromTarget(target: Element, cardOnly = false): Playlist | null {
    if (target.closest('.ps-playlist-folders')) return null
    const wave = waveFromTarget(target)
    if (wave) return wave
    const card = target.closest(ENTITY_CARD)
    if (cardOnly && !card) return null
    const anchor = playlistLinkFrom(target)
    if (!anchor) return null
    const path = playlistPath(anchor.href, location.origin)
    if (!path) return null
    const title = playlistTitleForLink(anchor) || target.closest('[data-test-id="PLAYLIST_CARD"]')?.querySelector('img')?.alt.trim()
    if (!title) return null
    const cover = coverForLink(anchor)
    const subtitle = entitySubtitle(path, card ?? undefined)
    return { path, title, ...(cover ? { cover } : {}), ...(subtitle ? { subtitle } : {}) }
}

function handleNativeDrag(event: globalThis.DragEvent) {
    if (!(event.target instanceof Element)) return
    const playlist = playlistFromTarget(event.target)
    if (!playlist) return
    nativeDrag = playlist
    event.dataTransfer?.setData(PLAYLIST_DRAG, playlist.path)
}

type DragPreview = { playlist: Playlist; x: number; y: number; overFolder: boolean }

function watchCoverDrag(api: AddonApi, onDrop: (playlist: Playlist, folder: string) => void, onPreview: (preview: DragPreview | null) => void) {
    let gesture: { playlist: Playlist; pointer: number; x: number; y: number; moving: boolean } | null = null
    let target: HTMLElement | null = null
    let subscriptions: (() => void)[] = []
    let pendingMove: { x: number; y: number } | undefined
    let frame = 0
    const clear = () => {
        if (!gesture) return
        subscriptions.forEach(stop => stop())
        subscriptions = []
        cancelAnimationFrame(frame)
        frame = 0
        pendingMove = undefined
        if (gesture?.moving) onPreview(null)
        gesture = null
        target?.removeAttribute('data-ps-pointer-over')
        target = null
    }
    const destination = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-ps-folder-drop]') ?? null
    function showMove() {
        frame = 0
        const point = pendingMove
        if (!gesture || !point) return
        const next = destination(point.x, point.y)
        onPreview({ playlist: gesture.playlist, ...point, overFolder: !!next })
        if (next === target) return
        target?.removeAttribute('data-ps-pointer-over')
        target = next
        target?.setAttribute('data-ps-pointer-over', '')
    }

    const capture = { capture: true }
    const start = api.listen(
        document,
        'pointerdown',
        raw => {
            const event = raw as PointerEvent
            clear()
            const element = event.target
            if (event.button !== 0 || event.pointerType !== 'mouse' || !(element instanceof Element)) return
            if (element.closest('[data-test-id$="CONTEXT_MENU_BUTTON"], [data-test-id="PIN_BUTTON"], [data-test-id="LIKE_BUTTON"]')) return
            const playlist = playlistFromTarget(element, true)
            if (!playlist) return
            gesture = { playlist, pointer: event.pointerId, x: event.clientX, y: event.clientY, moving: false }
            subscriptions = [
                api.listen(
                    document,
                    'pointermove',
                    raw => {
                        const move = raw as PointerEvent
                        if (!gesture || move.pointerId !== gesture.pointer) return
                        if (!(move.buttons & 1)) return clear()
                        if (!gesture.moving) {
                            if (Math.hypot(move.clientX - gesture.x, move.clientY - gesture.y) < 6) return
                            gesture.moving = true
                            document.getSelection()?.removeAllRanges()
                        }
                        pendingMove = { x: move.clientX, y: move.clientY }
                        if (!frame) frame = requestAnimationFrame(showMove)
                    },
                    capture,
                ),
                api.listen(
                    document,
                    'pointerup',
                    raw => {
                        const up = raw as PointerEvent
                        if (!gesture || up.pointerId !== gesture.pointer) return
                        const { x, y } = gesture
                        const folder = destination(up.clientX, up.clientY)?.dataset.psFolderDrop
                        clear()
                        if (folder && Math.hypot(up.clientX - x, up.clientY - y) >= 6) onDrop(playlist, folder)
                    },
                    capture,
                ),
                api.listen(document, 'pointercancel', clear, capture),
                api.listen(
                    document,
                    'dragstart',
                    event => {
                        event.preventDefault()
                        nativeDrag = null
                    },
                    capture,
                ),
                api.listen(document, 'selectstart', event => event.preventDefault(), capture),
            ]
        },
        capture,
    )
    return () => {
        start()
        clear()
    }
}

async function openEntry(api: AddonApi, event: MouseEvent<HTMLAnchorElement>, path: string) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (playlistPath(location.href, location.origin) === path) return

    // Current WebHost exposes this method ahead of the installed SDK typings.
    const router = api.router as AddonApi['router'] & { navigate?: (path: string) => Promise<boolean> }
    try {
        if (await router.navigate?.(path)) return
    } catch (error) {
        if (api.signal.aborted) return
        api.logger.warn('Не удалось открыть страницу через роутер Яндекс Музыки', error)
    }
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>('[data-test-id="PIN_ITEM"] a[href]')) {
        if (playlistPath(anchor.href, location.origin) === path) {
            anchor.click()
            return
        }
    }
    await api.notifications.info('Не удалось открыть страницу внутри Яндекс Музыки.')
}

function EntryArtwork({ playlist }: { playlist: Playlist }) {
    return (
        <span className="ps-playlist-folders__cover" data-wave={!!playlist.wave} style={{ backgroundColor: playlist.wave?.color }}>
            <YandexMusicIcon name={playlist.wave ? 'vibe' : 'playlist'} size="xs" aria-hidden="true" />
            {playlist.cover && (
                <img
                    src={playlist.cover}
                    alt=""
                    draggable={false}
                    onError={event => {
                        event.currentTarget.hidden = true
                    }}
                />
            )}
        </span>
    )
}

function positionDragPreview(element: HTMLDivElement, preview: DragPreview) {
    element.style.transform = `translate3d(${preview.x + 14}px, ${preview.y + 16}px, 0)`
    const overFolder = String(preview.overFolder)
    if (element.dataset.overFolder !== overFolder) element.dataset.overFolder = overFolder
}

function PointerDragPreview({
    playlist,
    element,
    position,
}: {
    playlist: Playlist
    element: RefObject<HTMLDivElement | null>
    position: RefObject<DragPreview | null>
}) {
    useLayoutEffect(() => {
        if (!element.current || !position.current) return
        positionDragPreview(element.current, position.current)
        element.current.showPopover()
    }, [element, position])
    return (
        <div ref={element} popover="manual" className="ps-folders-drag-preview" aria-hidden="true">
            <EntryArtwork playlist={playlist} />
            <span className="ps-playlist-folders__meta">
                <span>{playlist.title}</span>
                <span>{playlist.wave?.subtitle ?? playlist.subtitle ?? 'Плейлист'}</span>
            </span>
        </div>
    )
}

function FolderEntry({
    playlist,
    onOpen,
    onPlay,
}: {
    playlist: Playlist
    onOpen: (event: MouseEvent<HTMLAnchorElement>) => void
    onPlay: () => void
}) {
    const props = {
        className: 'ps-playlist-folders__entry',
        title: playlist.title,
        'aria-label': playlist.title,
        draggable: true,
        onDragStart(event: DragEvent) {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData(PLAYLIST_DRAG, playlist.path)
        },
    }
    const content = (
        <>
            <EntryArtwork playlist={playlist} />
            <span className="ps-playlist-folders__meta">
                <span>{playlist.title}</span>
                <span>{playlist.wave?.subtitle ?? playlist.subtitle ?? 'Плейлист'}</span>
            </span>
        </>
    )
    return (
        <>
            {playlist.wave ? (
                <button {...props} type="button" onClick={onPlay}>
                    {content}
                </button>
            ) : (
                <a {...props} href={playlist.path} onClick={onOpen}>
                    {content}
                </a>
            )}
            {(playlist.wave || canPlayPath(playlist.path)) && (
                <button
                    type="button"
                    className="ps-playlist-folders__play"
                    data-wave={!!playlist.wave}
                    aria-label={`Воспроизвести «${playlist.title}»`}
                    draggable
                    onDragStart={props.onDragStart}
                    onClick={onPlay}
                >
                    <YandexMusicIcon name="play_filled" size="xs" aria-hidden="true" />
                </button>
            )}
        </>
    )
}

function createNativeFolderAction(template: HTMLButtonElement) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = template.className
    button.setAttribute('role', 'menuitem')

    // Keep the native icon classes and text wrapper, including the spacing at the current UI scale.
    const sourceIcon = template.querySelector('svg')
    const sourceContent = sourceIcon?.parentElement
    const content = sourceContent && sourceContent !== template ? sourceContent.cloneNode(false) : button
    const icon = sourceIcon?.cloneNode(true) as SVGSVGElement | undefined
    const glyph = icon?.querySelector('use')
    if (icon && glyph) {
        const add = '/icons/sprite.svg#add_xxs'
        glyph.setAttribute('href', add)
        glyph.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', add)
        content.appendChild(icon)
    }
    content.appendChild(document.createTextNode('В папку плейлистов'))
    if (content !== button) button.appendChild(content)
    return button
}

const extraMenus = {
    PIN_CONTEXT_MENU: ['PIN_CONTEXT_MENU_BUTTON'],
    ARTIST_CONTEXT_MENU: ['ARTIST_HEADER_CONTEXT_MENU_BUTTON', 'ARTIST_CONTEXT_MENU_BUTTON'],
    VIBE_PAGE_CONTEXT_MENU: ['VIBE_PAGE_CONTEXT_MENU_BUTTON'],
    VIBE_CONTEXT_MENU: ['VIBE_CONTEXT_MENU_BUTTON'],
    WHEEL_ITEM_CONTEXT_MENU: ['WHEEL_ITEM_CONTEXT_MENU_BUTTON'],
    VIBE_AGENT_CONTEXT_MENU: ['VIBE_AGENT_CONTEXT_MENU_BUTTON'],
    VIBE_ROOM_CONTEXT_MENU: ['VIBE_ROOM_CONTEXT_MENU_BUTTON'],
    HORIZONTAL_VIBE_CONTEXT_MENU: ['HORIZONTAL_VIBE_CONTEXT_MENU_BUTTON'],
} as const

function installNativeMenus(api: AddonApi) {
    const marker = (id: string) => `[data-test-id="${id}"]`
    const triggerMenus = new Map<string, string>(
        Object.entries(extraMenus).flatMap(([id, triggers]) => triggers.map(trigger => [trigger, id] as const)),
    )
    const triggerSelector = [...triggerMenus.keys()].map(marker).join(',')
    let active: { id: string; source: Element; action?: HTMLButtonElement } | undefined
    let stopWaiting: (() => void) | undefined
    function menuFor(id: string, trigger: Element) {
        if (id !== 'HORIZONTAL_VIBE_CONTEXT_MENU') return document.querySelector(marker(id))
        const controls = trigger.getAttribute('aria-controls')
        const menu = controls && document.getElementById(controls)
        return menu && trigger.getAttribute('aria-expanded') === 'true' ? (menu.querySelector('[role="menuitem"]')?.parentElement ?? null) : null
    }

    function resolve(id: string, source: Element) {
        if (id === 'PIN_CONTEXT_MENU') return playlistFromTarget(source)
        if (id === 'ARTIST_CONTEXT_MENU') {
            const fromCard = playlistFromTarget(source)
            if (fromCard?.path.startsWith('/artist?')) return fromCard
            const current = pageEntry()
            return current?.path.startsWith('/artist?') ? current : null
        }
        const entry = waveFromTarget(source)
        if (entry) return entry
        if (id !== 'VIBE_PAGE_CONTEXT_MENU' && id !== 'VIBE_CONTEXT_MENU') return null
        const trigger = document.querySelector(marker('VIBE_PAGE_CONTEXT_MENU_BUTTON'))
        const label = trigger?.getAttribute('aria-label') ?? trigger?.textContent
        const title = label?.replace(/(?:^|: )(?:Контекстное меню|Context menu)$/i, '').trim()
        return title ? waveFromTitle(title) : null
    }

    function refresh() {
        if (!active) return
        const { action, id, source } = active
        const trigger = source.matches('[aria-expanded]') ? source : source.querySelector('button[aria-expanded]')
        if (!source.isConnected || (action && trigger?.getAttribute('aria-expanded') === 'false')) return reset()
        if (action?.isConnected) return
        const menu = menuFor(id, source)
        if (!menu && action) return reset()
        const template = menu?.querySelector<HTMLButtonElement>(id === 'PIN_CONTEXT_MENU' ? marker('CONTEXT_MENU_UNPIN_BUTTON') : 'button')
        if (!template || !resolve(id, source)) return
        const button = createNativeFolderAction(template)
        button.setAttribute(id === 'PIN_CONTEXT_MENU' ? 'data-ps-pin-folder-action' : 'data-ps-extra-folder-action', id)
        active.action = button
        stopWaiting?.()
        stopWaiting = undefined
        menu?.append(button)
    }

    let scheduled = false
    const schedule = () => {
        if (scheduled) return
        scheduled = true
        void Promise.resolve().then(() => {
            scheduled = false
            refresh()
        })
    }
    const observer = new MutationObserver(records => {
        if (!active?.action?.isConnected || !active.source.isConnected || records.some(record => record.type === 'attributes')) schedule()
    })
    function reset() {
        observer.disconnect()
        stopWaiting?.()
        stopWaiting = undefined
        active?.action?.remove()
        active = undefined
    }
    const capture = (event: Event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        const source = target.closest(triggerSelector)
        const key = source?.getAttribute('data-test-id')
        const id = key && triggerMenus.get(key)
        if (!id || !source || active?.source === source) return
        reset()
        active = { id, source }
        observer.observe(document.body, { childList: true, subtree: true })
        observer.observe(source, { attributes: true, subtree: true, attributeFilter: ['aria-expanded', 'aria-controls'] })
        stopWaiting = api.setTimeout(reset, 1500)
        schedule()
    }
    api.listen(document, 'pointerdown', capture, { capture: true })
    api.listen(
        document,
        'keydown',
        event => {
            if (event instanceof KeyboardEvent && ['Enter', ' ', 'ArrowDown', 'ContextMenu', 'F10'].includes(event.key)) capture(event)
        },
        { capture: true },
    )
    api.listen(
        document,
        'click',
        event => {
            capture(event)
            const button = active?.action
            if (!active || !button || !(event.target instanceof Node) || !button.contains(event.target)) return
            const entry = resolve(active.id, active.source)
            if (!entry) return
            event.preventDefault()
            event.stopPropagation()
            button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
            void chooseDestination(api, entry).catch(error => reportError(api, error))
        },
        { capture: true },
    )
    api.onCleanup(reset)
}

function FolderPanel({ api }: AddonComponentProps) {
    const folders = useSyncExternalStore(store.subscribe, store.getSnapshot)
    const { height, resize, minimum, limit, panelRef } = useFolderPanelHeight(api)
    const [fitOpenFolders, setFitOpenFolders] = useState(true)
    const handleResize = useCallback(
        (value: number, persist?: boolean) => {
            setFitOpenFolders(false)
            resize(value, persist)
        },
        [resize],
    )
    const [menu, setMenu] = useState<{ x: number; y: number; folderId: string; entry?: string } | null>(null)
    const [cardMenu, setCardMenu] = useState<{ x: number; y: number; entry: Playlist } | null>(null)
    const [preview, setPreview] = useState<Playlist | null>(null)
    const previewElement = useRef<HTMLDivElement>(null)
    const previewPosition = useRef<DragPreview | null>(null)
    const [dropTarget, setDropTarget] = useState<string | null>(null)
    const [draggedFolder, setDraggedFolder] = useState<string | null>(null)
    const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
    const [retry, setRetry] = useState(0)
    const playbackRequest = useRef<AbortController | null>(null)

    useEffect(() => {
        return api.listen(document, 'contextmenu', event => {
            const target = event.target
            if (!(event instanceof window.MouseEvent) || event.defaultPrevented || !(target instanceof Element)) return
            const entry = playlistFromTarget(target, true)
            if (!entry) return
            event.preventDefault()
            const rect = target.getBoundingClientRect()
            const fromPointer = event.clientX !== 0 || event.clientY !== 0
            setCardMenu({ x: fromPointer ? event.clientX : rect.left, y: fromPointer ? event.clientY : rect.bottom, entry })
        })
    }, [api])

    useEffect(() => {
        return watchCoverDrag(
            api,
            (playlist, folder) => {
                void store.update(current => movePlaylist(current, playlist, folder, { expand: true })).catch(error => reportError(api, error))
            },
            next => {
                if (previewPosition.current?.playlist !== next?.playlist) setPreview(next?.playlist ?? null)
                previewPosition.current = next
                if (next && previewElement.current) positionDragPreview(previewElement.current, next)
            },
        )
    }, [api])

    useEffect(() => {
        const pinSelector = '[data-test-id="PIN_ITEM"]'
        let paths = new Set<string>()
        const loadedCards = new Set<Element>()
        let scanPage = false
        let cancelRefresh: (() => void) | undefined
        const refresh = () => {
            cancelRefresh = undefined
            const cards = scanPage ? undefined : [...loadedCards].filter(card => card.isConnected)
            loadedCards.clear()
            scanPage = false
            if (!paths.size) return
            const entries = findNativePlaylists(paths, cards)
            const waves = cards ? cards.filter(card => card.matches(pinSelector)).map(waveFromPin) : pinnedWaves()
            for (const wave of waves) {
                if (wave && paths.has(wave.path)) entries.set(wave.path, wave)
            }
            if (!entries.size) return
            void store
                .update(current => {
                    const next = current.map(folder => {
                        const playlists = folder.playlists.map(item => {
                            const entry = entries.get(item.path)
                            if (!entry) return item
                            const cover = item.cover ?? entry.cover
                            const wave = entry.wave ? { ...item.wave, ...entry.wave } : item.wave
                            const genericSubtitle =
                                (item.subtitle === 'Альбом' && ['Аудиокнига', 'Подкаст'].includes(entry.subtitle ?? '')) ||
                                (item.subtitle === 'Трек' && ['Глава аудиокниги', 'Выпуск подкаста'].includes(entry.subtitle ?? ''))
                            const subtitle = genericSubtitle ? entry.subtitle : (item.subtitle ?? entry.subtitle)
                            if (item.title === entry.title && cover === item.cover && wave?.color === item.wave?.color && subtitle === item.subtitle)
                                return item
                            return {
                                ...item,
                                title: entry.title,
                                ...(cover ? { cover } : {}),
                                ...(wave ? { wave } : {}),
                                ...(subtitle ? { subtitle } : {}),
                            }
                        })
                        return playlists.some((item, index) => item !== folder.playlists[index]) ? { ...folder, playlists } : folder
                    })
                    return next.some((folder, index) => folder !== current[index]) ? next : current
                })
                .catch(error => reportError(api, error))
        }
        const schedule = () => {
            if (paths.size && !cancelRefresh) cancelRefresh = api.setTimeout(refresh, 32)
        }
        const onRoute = () => {
            scanPage = true
            schedule()
        }
        const updatePaths = () => {
            const next = new Set(store.getSnapshot().flatMap(folder => folder.playlists.map(item => item.path)))
            const added = [...next].some(path => !paths.has(path))
            paths = next
            if (added) onRoute()
        }
        const stop = api.listen(
            document,
            'load',
            event => {
                if (!paths.size || !(event.target instanceof HTMLImageElement)) return
                const card = event.target.closest(`${pinSelector}, [data-test-id="PLAYLIST_ITEM"], ${WAVE_PLAYER_COVER}`)
                if (!card) return
                loadedCards.add(card)
                schedule()
            },
            { capture: true },
        )
        const stopRoute = api.router.onChange(onRoute)
        const stopStore = store.subscribe(updatePaths)
        updatePaths()
        return () => {
            stop()
            stopRoute()
            stopStore()
            cancelRefresh?.()
        }
    }, [api])

    useEffect(() => {
        let active = true
        store.load().then(
            () => {
                if (active) setPhase('ready')
            },
            error => {
                if (!active || api.signal.aborted) return
                api.logger.error('Не удалось прочитать папки плейлистов', error)
                setPhase('error')
            },
        )
        return () => {
            active = false
        }
    }, [api, retry])

    function run(action: () => Promise<unknown>) {
        void action().catch(error => reportError(api, error))
    }

    function toggleFolder(folder: Folder) {
        if (!folder.expanded) setFitOpenFolders(true)
        run(() => store.update(current => current.map(item => (item.id === folder.id ? { ...item, expanded: !item.expanded } : item))))
    }

    function playEntry(playlist: Playlist) {
        playbackRequest.current?.abort()
        const request = new AbortController()
        playbackRequest.current = request
        const signal = AbortSignal.any([api.signal, request.signal])
        const playback = playlist.wave ? playWave(api, playlist, signal) : playPath(api, playlist.path, signal)
        void playback.catch(error => {
            if (signal.aborted) return
            api.logger.warn('Не удалось запустить воспроизведение из папки', error)
            return api.notifications.error('Не удалось запустить воспроизведение.')
        })
    }

    function acceptDrag(event: DragEvent, target: string, allowFolder: boolean) {
        const { types } = event.dataTransfer
        const folder = types.includes(FOLDER_DRAG)
        if (folder ? !allowFolder : !types.includes(PLAYLIST_DRAG)) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = nativeDrag ? 'copy' : 'move'
        setDropTarget(target)
    }

    function finishDrop(event: DragEvent, folder: Folder, before?: string) {
        const { dataTransfer } = event
        if (!dataTransfer.types.some(type => type === FOLDER_DRAG || type === PLAYLIST_DRAG)) return
        event.preventDefault()
        event.stopPropagation()
        setDropTarget(null)
        const sourceFolder = dataTransfer.getData(FOLDER_DRAG)
        if (sourceFolder) {
            setDraggedFolder(null)
            run(() => store.update(current => moveFolderTo(current, sourceFolder, folder.id)))
            return
        }
        const path = dataTransfer.getData(PLAYLIST_DRAG)
        if (!path) return
        const dragged = nativeDrag
        run(() =>
            store.update(current => {
                const playlist = dragged?.path === path ? dragged : current.flatMap(item => item.playlists).find(item => item.path === path)
                return playlist ? movePlaylist(current, playlist, folder.id, { before, expand: true }) : current
            }),
        )
    }

    function shiftFolder(id: string, direction: -1 | 1) {
        run(() =>
            store.update(current => {
                const index = current.findIndex(folder => folder.id === id)
                if (index < 0 || !current[index + direction]) return current
                return moveFolderTo(current, id, current[index + direction].id)
            }),
        )
    }

    function showMenu(event: MouseEvent<HTMLElement>, folderId: string, entry?: string) {
        event.preventDefault()
        event.stopPropagation()
        const rect = event.currentTarget.getBoundingClientRect()
        setMenu({ x: event.clientX || rect.left, y: event.clientY || rect.bottom, folderId, entry })
    }

    function menuItems(folder: Folder, path?: string): FolderMenuItem[] {
        if (path)
            return [
                {
                    icon: 'close',
                    label: 'Убрать из папки',
                    run: () =>
                        run(() =>
                            store.update(current =>
                                current.map(item =>
                                    item.id === folder.id ? { ...item, playlists: item.playlists.filter(playlist => playlist.path !== path) } : item,
                                ),
                            ),
                        ),
                },
            ]

        const index = folders.findIndex(item => item.id === folder.id)
        return [
            {
                icon: 'edit',
                label: 'Название и обложка',
                run: () =>
                    run(async () => {
                        const details = await editFolderDetails(api, folder)
                        if (details) await store.update(current => current.map(item => (item.id === folder.id ? { ...item, ...details } : item)))
                    }),
            },
            { icon: 'arrowDown', flip: true, label: 'Выше', disabled: index === 0, run: () => shiftFolder(folder.id, -1) },
            { icon: 'arrowDown', label: 'Ниже', disabled: index === folders.length - 1, run: () => shiftFolder(folder.id, 1) },
            {
                icon: 'bucket',
                label: 'Удалить папку',
                run: () =>
                    run(async () => {
                        if (
                            await api.modals.confirm({
                                title: `Удалить папку «${folder.name}»?`,
                                message: 'Плейлисты останутся в Коллекции.',
                                confirmLabel: 'Удалить',
                                cancelLabel: 'Отмена',
                            })
                        )
                            await store.update(current => current.filter(item => item.id !== folder.id))
                    }),
            },
        ]
    }

    const menuFolder = menu && folders.find(folder => folder.id === menu.folderId)
    const fitContents = fitOpenFolders && folders.some(folder => folder.expanded && folder.playlists.length > 0)

    return (
        <section
            ref={panelRef}
            className="ps-playlist-folders"
            aria-label="Папки плейлистов"
            data-sized={height !== undefined}
            style={{
                height: fitContents ? undefined : height,
                minHeight: fitContents ? height : undefined,
                maxHeight: limit === undefined ? undefined : height === undefined && !fitContents ? `min(278px, ${limit}px)` : limit,
            }}
            onDragLeave={event => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(null)
            }}
            onDragEnd={() => {
                setDropTarget(null)
                setDraggedFolder(null)
            }}
        >
            <FolderResizeHandle height={fitContents ? undefined : height} minimum={minimum} onResize={handleResize} />
            <div className="ps-playlist-folders__content">
                <div className="ps-playlist-folders__heading">
                    <span className="ps-playlist-folders__heading-label">
                        <FolderIcon />
                        <span>Папки плейлистов</span>
                    </span>
                    <button
                        type="button"
                        className="ps-playlist-folders__icon"
                        title="Новая папка"
                        aria-label="Новая папка"
                        disabled={phase !== 'ready'}
                        onClick={() => run(() => createFolder(api))}
                    >
                        <YandexMusicIcon name="add" size="xxs" aria-hidden="true" />
                    </button>
                </div>
                <FolderScroller>
                    {phase === 'error' && (
                        <button
                            type="button"
                            className="ps-playlist-folders__empty"
                            onClick={() => {
                                setPhase('loading')
                                setRetry(value => value + 1)
                            }}
                        >
                            Повторить загрузку папок
                        </button>
                    )}
                    {phase === 'ready' && !folders.length && (
                        <span className="ps-playlist-folders__empty">Добавь папку, чтобы разложить плейлисты.</span>
                    )}
                    {folders.map(folder => (
                        <div
                            key={folder.id}
                            className="ps-playlist-folders__group"
                            data-open={!!folder.expanded}
                            data-mosaic={!folder.cover && folder.playlists.length > 0}
                            data-reorder={
                                draggedFolder && draggedFolder !== folder.id && dropTarget === folder.id
                                    ? folders.findIndex(item => item.id === draggedFolder) < folders.indexOf(folder)
                                        ? 'after'
                                        : 'before'
                                    : undefined
                            }
                            onDragOver={event => {
                                if (event.dataTransfer.types.includes(FOLDER_DRAG)) acceptDrag(event, folder.id, true)
                            }}
                            onDrop={event => {
                                if (event.dataTransfer.types.includes(FOLDER_DRAG)) finishDrop(event, folder)
                            }}
                        >
                            <div
                                className="ps-playlist-folders__row"
                                data-ps-folder-drop={folder.id}
                                data-drop={dropTarget === folder.id}
                                draggable
                                onContextMenu={event => showMenu(event, folder.id)}
                                onDragStart={event => {
                                    event.dataTransfer.effectAllowed = 'move'
                                    event.dataTransfer.setData(FOLDER_DRAG, folder.id)
                                    setDraggedFolder(folder.id)
                                }}
                                onDragOver={event => acceptDrag(event, folder.id, true)}
                                onDrop={event => finishDrop(event, folder)}
                            >
                                <button
                                    type="button"
                                    className="ps-playlist-folders__folder"
                                    aria-expanded={!!folder.expanded}
                                    aria-label={folder.name}
                                    title={folder.name}
                                    onClick={() => toggleFolder(folder)}
                                    onKeyDown={event => {
                                        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
                                        event.preventDefault()
                                        const rect = event.currentTarget.getBoundingClientRect()
                                        setMenu({ x: rect.left, y: rect.bottom, folderId: folder.id })
                                    }}
                                >
                                    <svg
                                        className="ps-playlist-folders__chevron"
                                        viewBox="0 0 18 18"
                                        fill="none"
                                        aria-hidden="true"
                                        focusable="false"
                                    >
                                        <path
                                            d="M7.25 13C7.25 13 9.5 10.25 12.25 9C9.5 7.75 7.25 5 7.25 5"
                                            stroke="currentColor"
                                            strokeWidth="1.75"
                                            strokeLinejoin="bevel"
                                        />
                                    </svg>
                                    {folder.cover ? (
                                        <span className="ps-playlist-folders__folder-art">
                                            <img className="ps-playlist-folders__folder-cover" src={folder.cover} alt="" draggable={false} />
                                            <span className="ps-playlist-folders__folder-badge">
                                                <FolderIcon />
                                            </span>
                                        </span>
                                    ) : (
                                        <>
                                            <FolderIcon className="ps-playlist-folders__folder-symbol" />
                                            {!folder.expanded && folder.playlists.length > 0 && (
                                                <span className="ps-playlist-folders__folder-mosaic" aria-hidden="true">
                                                    {folder.playlists.slice(0, 4).map(playlist => (
                                                        <EntryArtwork key={playlist.path} playlist={playlist} />
                                                    ))}
                                                </span>
                                            )}
                                        </>
                                    )}
                                    <span className="ps-playlist-folders__title" title={folder.name}>
                                        {folder.name}
                                    </span>
                                    <span className="ps-playlist-folders__count">{folder.playlists.length}</span>
                                </button>
                                <button
                                    type="button"
                                    className="ps-playlist-folders__icon"
                                    title={`Настроить папку «${folder.name}»`}
                                    aria-label={`Настроить папку «${folder.name}»`}
                                    aria-haspopup="menu"
                                    aria-expanded={menu?.folderId === folder.id && !menu.entry}
                                    onClick={event => showMenu(event, folder.id)}
                                >
                                    <YandexMusicIcon name="more" size="xxs" aria-hidden="true" />
                                </button>
                            </div>
                            {folder.expanded && (
                                <ul
                                    className="ps-playlist-folders__items"
                                    data-ps-folder-drop={folder.id}
                                    data-drop={dropTarget === `items:${folder.id}`}
                                    onDragOver={event => acceptDrag(event, `items:${folder.id}`, false)}
                                    onDrop={event => finishDrop(event, folder)}
                                >
                                    {!folder.playlists.length && <li className="ps-playlist-folders__empty">Отпусти плейлист над папкой</li>}
                                    {folder.playlists.map(playlist => (
                                        <li
                                            key={playlist.path}
                                            className="ps-playlist-folders__item"
                                            data-drop={dropTarget === playlist.path}
                                            onContextMenu={event => showMenu(event, folder.id, playlist.path)}
                                            onDragOver={event => acceptDrag(event, playlist.path, false)}
                                            onDrop={event => finishDrop(event, folder, playlist.path)}
                                        >
                                            <FolderEntry
                                                playlist={playlist}
                                                onOpen={event => run(() => openEntry(api, event, playlist.path))}
                                                onPlay={() => playEntry(playlist)}
                                            />
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    ))}
                </FolderScroller>
            </div>
            {menu && menuFolder && (
                <FolderContextMenu x={menu.x} y={menu.y} items={menuItems(menuFolder, menu.entry)} onClose={() => setMenu(null)} />
            )}
            {cardMenu && (
                <FolderContextMenu
                    x={cardMenu.x}
                    y={cardMenu.y}
                    items={[
                        {
                            label: 'В папку плейлистов',
                            icon: 'add',
                            run: () => void chooseDestination(api, cardMenu.entry).catch(error => reportError(api, error)),
                        },
                    ]}
                    onClose={() => setCardMenu(null)}
                />
            )}
            {preview && <PointerDragPreview playlist={preview} element={previewElement} position={previewPosition} />}
        </section>
    )
}

export default defineAddon({
    id: addonConfig.id,
    name: addonConfig.name,
    start(api) {
        store = createFolderStore(api)
        const mount = document.createElement('div')
        mount.setAttribute(MOUNT_ATTRIBUTE, '')
        mount.style.display = 'contents'
        let sidebar: Element | null = null
        const attach = () => {
            if (!sidebar?.isConnected) sidebar = document.querySelector(SIDEBAR)
            observer.disconnect()
            if (!sidebar) {
                observer.observe(document.body, { childList: true, subtree: true })
                return
            }
            if (sidebar.nextElementSibling !== mount) sidebar.after(mount)
            for (let parent = sidebar.parentElement; parent; parent = parent.parentElement) {
                observer.observe(parent, { childList: true })
                if (parent === document.body) break
            }
        }
        const observer = new MutationObserver(attach)
        attach()
        api.onCleanup(() => {
            observer.disconnect()
            mount.remove()
        })
        api.listen(document, 'dragstart', event => handleNativeDrag(event as globalThis.DragEvent), { capture: true })
        installNativeMenus(api)
        const clearDrag = () => {
            nativeDrag = null
        }
        api.listen(document, 'dragend', clearDrag, { capture: true })
        api.onCleanup(() => {
            clearDrag()
        })
    },
    mounts: [{ target: `[${MOUNT_ATTRIBUTE}]`, component: FolderPanel }],
    trackMenuItems: [
        {
            id: 'track-to-folder',
            label: 'В папку плейлистов',
            icon: 'add',
            position: 'end',
            async onClick({ api, track }) {
                const params = new URLSearchParams({ trackId: track.id })
                if (track.albumId) params.set('albumId', track.albumId)
                const path = playlistPath(track.url, location.origin) ?? playlistPath(`/album/track?${params}`, location.origin)
                if (!path?.startsWith('/album/track?')) return
                const card = findNativePlaylists(new Set([path])).get(path)
                try {
                    await chooseDestination(api, card ?? { path, title: track.title || 'Трек', subtitle: 'Трек' })
                } catch (error) {
                    await reportError(api, error)
                }
            },
        },
    ],
    albumMenuItems: [
        {
            id: 'album-to-folder',
            label: 'В папку плейлистов',
            icon: 'add',
            position: 'end',
            async onClick({ api, album }) {
                const path = playlistPath(album.url || `/album?albumId=${encodeURIComponent(album.id)}`, location.origin)
                if (!path) return
                const current = pageEntry()
                const card = findNativePlaylists(new Set([path])).get(path)
                try {
                    const entry =
                        current?.path === path
                            ? current
                            : (card ?? {
                                  path,
                                  title: album.title || 'Альбом',
                                  subtitle: entitySubtitle(path) ?? 'Альбом',
                              })
                    if (current?.path === path) {
                        const snapshot = await api.page.getSnapshot()
                        const metadata = snapshot?.type === 'album' ? (snapshot.entity as { type?: string; metaType?: string } | null) : null
                        if (metadata?.type === 'audiobook') entry.subtitle = 'Аудиокнига'
                        else if (metadata?.type === 'podcast' || metadata?.metaType === 'podcast') entry.subtitle = 'Подкаст'
                    }
                    await chooseDestination(api, entry)
                } catch (error) {
                    await reportError(api, error)
                }
            },
        },
    ],
    playlistMenuItems: [
        {
            id: 'add-to-folder',
            label: 'В папку плейлистов',
            icon: 'add',
            position: 'end',
            async onClick({ api, playlist }) {
                try {
                    const entry = playlistFromMenu(playlist, location.origin)
                    if (entry) {
                        const native = findNativePlaylists(new Set([entry.path])).get(entry.path)
                        const current = pageEntry()
                        await chooseDestination(api, current?.path === entry.path ? current : (native ?? entry))
                    } else await api.notifications.error('Не удалось получить ссылку на плейлист.')
                } catch (error) {
                    await reportError(api, error)
                }
            },
        },
    ],
})
