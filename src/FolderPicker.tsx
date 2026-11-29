import { useEffect, useId, useRef, useState } from 'react'
import { Button, IconButton, YandexMusicIcon } from '@pulsesync/addon-sdk'
import type { RenderModalProps } from '@pulsesync/addon-sdk'

import type { Folder } from './folders'

type Props = RenderModalProps & {
    folders: readonly Folder[]
    title: string
    current?: string
    onChoose: (id: string) => void
}

export function FolderPicker({ controller, folders, title, current, onChoose }: Props) {
    const ref = useRef<HTMLDialogElement>(null)
    const titleId = useId()
    const descriptionId = useId()
    const [selected, setSelected] = useState(current ?? '')

    useEffect(() => {
        const dialog = ref.current
        if (!dialog) return
        dialog.showModal()
        const selectedOption = dialog.querySelector<HTMLInputElement>('input:checked') ?? dialog.querySelector<HTMLInputElement>('input')
        selectedOption?.focus()
        return () => dialog.close()
    }, [])

    function choose(id: string) {
        onChoose(id)
        controller.close(true)
    }

    return (
        <dialog
            ref={ref}
            className="ps-folder-picker"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            onCancel={event => {
                event.preventDefault()
                controller.close()
            }}
        >
            <form
                className="ps-folder-picker__body"
                onSubmit={event => {
                    event.preventDefault()
                    if (selected) choose(selected)
                }}
            >
                <header className="ps-folder-picker__header">
                    <h2 id={titleId}>В папку плейлистов</h2>
                    <IconButton icon="close" label="Закрыть" size="s" color="secondary" onClick={() => controller.close()} />
                </header>
                <p id={descriptionId}>{title}</p>
                <fieldset className="ps-folder-picker__list">
                    <legend>Папка</legend>
                    {folders.map(folder => (
                        <label key={folder.id} className="ps-folder-picker__option">
                            <input
                                type="radio"
                                name="destination"
                                value={folder.id}
                                checked={selected === folder.id}
                                onChange={() => setSelected(folder.id)}
                            />
                            <span title={folder.name}>{folder.name}</span>
                            {selected === folder.id && <YandexMusicIcon name="check" size="xxs" aria-hidden="true" />}
                        </label>
                    ))}
                </fieldset>
                <Button icon="add" color="secondary" variant="text" size="s" onClick={() => choose('new')}>
                    Создать папку…
                </Button>
                <footer className="ps-folder-picker__actions">
                    <Button color="secondary" size="m" onClick={() => controller.close()}>
                        Отмена
                    </Button>
                    <Button color="primary" size="m" disabled={!selected} onClick={() => choose(selected)}>
                        Сохранить
                    </Button>
                </footer>
            </form>
        </dialog>
    )
}
