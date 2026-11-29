import { useEffect, useId, useRef, useState } from 'react'
import type { RenderModalProps } from '@pulsesync/addon-sdk'
import { FolderIcon } from './FolderIcon'
import type { FolderDetails } from './folders'

const DEFAULT_NAME = 'Новая папка'
const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const COVER_SIZE = 192

async function readCover(file: File) {
    if (!/^image\/(?:jpeg|png|webp|avif|gif|bmp)$/i.test(file.type) || file.size > MAX_IMAGE_BYTES) {
        throw new Error('Выбери JPG, PNG, WebP, AVIF, GIF или BMP до 12 МБ.')
    }
    const source = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.addEventListener('load', () => resolve(String(reader.result)), { once: true })
        reader.addEventListener('error', () => reject(new Error('Не удалось прочитать изображение.')), { once: true })
        reader.readAsDataURL(file)
    })
    const image = document.createElement('img')
    image.src = source
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = COVER_SIZE
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Не удалось подготовить обложку.')
    const side = Math.min(image.naturalWidth, image.naturalHeight)
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, COVER_SIZE, COVER_SIZE)
    return canvas.toDataURL('image/webp', 0.82)
}

type Props = RenderModalProps & {
    initial?: FolderDetails
    onSave: (details: FolderDetails) => void
}

export function FolderEditor({ controller, initial, onSave }: Props) {
    const dialog = useRef<HTMLDialogElement>(null)
    const title = useRef<HTMLInputElement>(null)
    const fileInput = useRef<HTMLInputElement>(null)
    const id = useId()
    const [name, setName] = useState(initial?.name ?? DEFAULT_NAME)
    const [cover, setCover] = useState(initial?.cover)
    const [pending, setPending] = useState(false)
    const [error, setError] = useState('')

    useEffect(() => {
        const element = dialog.current
        if (!element) return
        element.showModal()
        title.current?.focus()
        title.current?.select()
        return () => element.close()
    }, [])

    function save() {
        if (pending) return
        const label = name.trim()
        if (!label) {
            setError('Введите название папки.')
            title.current?.focus()
            return
        }
        onSave({ name: label, ...(cover ? { cover } : {}) })
        controller.close(true)
    }

    async function updateCover(file: File) {
        setPending(true)
        setError('')
        try {
            const next = await readCover(file)
            if (!controller.signal.aborted) {
                setCover(next)
                title.current?.focus()
            }
        } catch (cause) {
            if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Изображение не открылось.')
        } finally {
            if (!controller.signal.aborted) setPending(false)
        }
    }

    return (
        <dialog
            ref={dialog}
            className="ps-folder-editor"
            aria-label={initial ? 'Редактирование папки' : DEFAULT_NAME}
            onCancel={event => {
                event.preventDefault()
                controller.close()
            }}
            onClick={event => {
                if (event.target === event.currentTarget) save()
            }}
            onKeyDown={event => {
                if (event.key === 'Enter' && event.target === title.current && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    save()
                }
            }}
        >
            <div className="ps-folder-editor__body">
                <button
                    className="ps-folder-editor__cover"
                    type="button"
                    disabled={pending}
                    aria-label={cover ? 'Сменить обложку' : 'Добавить обложку'}
                    onClick={() => fileInput.current?.click()}
                >
                    {cover ? <img src={cover} alt="" /> : <FolderIcon />}
                    <span>{pending ? 'Загрузка…' : cover ? 'Сменить обложку' : 'Добавить обложку'}</span>
                </button>
                <input
                    ref={fileInput}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/avif,image/gif,image/bmp"
                    hidden
                    onChange={event => {
                        const file = event.currentTarget.files?.[0]
                        event.currentTarget.value = ''
                        if (file) void updateCover(file)
                    }}
                />
                <div className="ps-folder-editor__details">
                    <label htmlFor={id}>Папка плейлистов</label>
                    <input
                        ref={title}
                        id={id}
                        type="text"
                        value={name}
                        maxLength={60}
                        placeholder={DEFAULT_NAME}
                        onChange={event => {
                            setName(event.currentTarget.value)
                            if (error) setError('')
                        }}
                    />
                    <span>Enter — сохранить</span>
                    {error && <p role="alert">{error}</p>}
                </div>
            </div>
        </dialog>
    )
}
