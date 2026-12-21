import { useEffect, useRef, useState } from 'react'
import axios from 'axios'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { DialogHeader, Modal, ModalContent, ModalFooter } from '../components/ui/modal'
import { PageHeader, PageShell } from '../components/ui/page-shell'
import { Textarea } from '../components/ui/textarea'
import { isKey } from '../lib/keymap'

export const COLLECTION_COLORS = ['#e7645b', '#df9940', '#c9ad43', '#79a969', '#4b9d98', '#4e8dcb', '#776ac6', '#a065bd', '#cf6e99', '#9a785b']

// Name, description and color fields, shared by the Create and Edit dialogs.
function CollectionFields({ nameRef, draft, setDraft }) {
  return (
    <>
      <Input
        ref={nameRef}
        value={draft.name}
        onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
        placeholder="Collection name"
      />
      <Textarea
        value={draft.description}
        onChange={(event) => setDraft((prev) => ({ ...prev, description: event.target.value }))}
        placeholder="Description (optional)"
        className="min-h-24"
      />
      <div>
        <div className="mb-2 text-small text-text-muted">Collection color</div>
        <div className="flex flex-wrap gap-2">
          {COLLECTION_COLORS.map((item) => (
            <button
              key={item}
              type="button"
              aria-label={`Use ${item}`}
              aria-pressed={draft.color === item}
              onClick={() => setDraft((prev) => ({ ...prev, color: item }))}
              className={`h-7 w-7 rounded-full border-2 transition-transform ${draft.color === item ? 'scale-110 border-text' : 'border-transparent hover:scale-105'}`}
              style={{ backgroundColor: item }}
            />
          ))}
        </div>
      </div>
    </>
  )
}

const emptyDraft = () => ({ name: '', description: '', color: COLLECTION_COLORS[0] })

export default function Collections({ onOpenCollection, onAddToCollection, addToast }) {
  const [collections, setCollections] = useState([])
  const [createDraft, setCreateDraft] = useState(emptyDraft)
  const [createOpen, setCreateOpen] = useState(false)
  // The collection being edited (null when the Edit dialog is closed), its draft, and whether the
  // dialog is showing the "delete for good?" step.
  const [editing, setEditing] = useState(null)
  const [editDraft, setEditDraft] = useState(emptyDraft)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const createNameRef = useRef(null)
  const editNameRef = useRef(null)
  const visibilityToggleRef = useRef(false)
  const dialogOpen = createOpen || Boolean(editing)

  const refresh = async () => {
    const { data } = await axios.get('/api/collections')
    setCollections(Array.isArray(data) ? data : [])
  }

  useEffect(() => { refresh().catch(() => addToast?.('Could not load collections', 'error')).finally(() => setLoading(false)) }, [])
  useEffect(() => setSelectedIndex((value) => Math.max(0, Math.min(value, collections.length - 1))), [collections.length])
  useEffect(() => {
    if (!createOpen) return undefined
    const focusInput = requestAnimationFrame(() => createNameRef.current?.focus())
    return () => cancelAnimationFrame(focusInput)
  }, [createOpen])

  const openEditor = (collection, { askDelete = false } = {}) => {
    if (!collection) return
    setEditing(collection)
    setEditDraft({
      name: collection.name || '',
      description: collection.description || '',
      color: collection.color || COLLECTION_COLORS[0],
    })
    setConfirmDelete(askDelete)
    if (!askDelete) requestAnimationFrame(() => editNameRef.current?.focus())
  }

  const closeEditor = () => {
    if (busy) return
    setEditing(null)
    setConfirmDelete(false)
  }

  // Page keys (see lib/keymap.js, collections section). Ignored while a dialog is open or you're typing.
  useEffect(() => {
    const onKeyDown = (event) => {
      const target = event.target
      if (dialogOpen || target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable || !collections.length) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const selected = collections[selectedIndex]
      if (isKey(event, 'collections', 'down')) { event.preventDefault(); setSelectedIndex((value) => Math.min(value + 1, collections.length - 1)) }
      else if (isKey(event, 'collections', 'up')) { event.preventDefault(); setSelectedIndex((value) => Math.max(value - 1, 0)) }
      else if (isKey(event, 'collections', 'open')) { event.preventDefault(); onOpenCollection(selected) }
      else if (isKey(event, 'collections', 'add')) { event.preventDefault(); onAddToCollection(selected) }
      else if (isKey(event, 'collections', 'edit')) { event.preventDefault(); openEditor(selected) }
      else if (isKey(event, 'collections', 'delete')) { event.preventDefault(); openEditor(selected, { askDelete: true }) }
      else if (isKey(event, 'collections', 'hide') && !event.repeat) { event.preventDefault(); toggleHiddenInLibrary(selected) }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [collections, dialogOpen, onAddToCollection, onOpenCollection, selectedIndex])

  const createCollection = async (event) => {
    event.preventDefault()
    const value = createDraft.name.trim()
    if (!value) return
    try {
      const { data } = await axios.post('/api/collections', { ...createDraft, name: value })
      setCreateDraft(emptyDraft())
      setCreateOpen(false)
      await refresh()
      addToast?.(`Created ${data.name}`, 'success')
    } catch (error) { addToast?.(error.response?.data?.error || 'Could not create collection', 'error') }
  }

  const saveEdit = async (event) => {
    event.preventDefault()
    if (!editing || busy || confirmDelete) return
    const value = editDraft.name.trim()
    if (!value) return
    setBusy(true)
    try {
      const { data } = await axios.patch(`/api/collections/${editing.id}`, { ...editDraft, name: value })
      setCollections((items) => items.map((item) => (item.id === data.id ? { ...item, ...data } : item)))
      setEditing(null)
      addToast?.(`Saved ${data.name}`, 'success')
    } catch (error) {
      addToast?.(error.response?.data?.error || 'Could not save collection', 'error')
    } finally {
      setBusy(false)
    }
  }

  // Deleting removes the collection and its paper links; the papers themselves stay in the Library.
  const deleteCollection = async () => {
    if (!editing || busy) return
    setBusy(true)
    try {
      await axios.delete(`/api/collections/${editing.id}`)
      setCollections((items) => items.filter((item) => item.id !== editing.id))
      addToast?.(`Deleted ${editing.name}`, 'success')
      setEditing(null)
      setConfirmDelete(false)
    } catch (error) {
      addToast?.(error.response?.data?.error || 'Could not delete collection', 'error')
    } finally {
      setBusy(false)
    }
  }

  const toggleHiddenInLibrary = async (collection) => {
    if (!collection || visibilityToggleRef.current) return
    visibilityToggleRef.current = true
    try {
      const { data } = await axios.patch(`/api/collections/${collection.id}`, { hidden_in_library: !Number(collection.hidden_in_library) })
      setCollections((items) => items.map((item) => item.id === data.id ? { ...item, ...data } : item))
      addToast?.(Number(data.hidden_in_library) ? `${data.name} hidden from Library` : `${data.name} shown in Library`, 'success')
    } catch (error) { addToast?.(error.response?.data?.error || 'Could not update collection visibility', 'error') }
    finally { visibilityToggleRef.current = false }
  }

  return (
    <PageShell width="large">
      <PageHeader
        title="Collections"
        description="Keep papers together across labs, reading threads, and projects. A paper can belong to more than one collection."
        actions={<Button onClick={() => setCreateOpen(true)}>+ Create collection</Button>}
      />

      <Modal
        as="form"
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSubmit={createCollection}
        aria-labelledby="create-collection-title"
        className="max-w-md"
      >
        <DialogHeader
          caption="Collections"
          title="Create collection"
          titleId="create-collection-title"
          description="Name the shelf. Add context only if it helps."
          onClose={() => setCreateOpen(false)}
        />
        <ModalContent className="space-y-4">
          <CollectionFields nameRef={createNameRef} draft={createDraft} setDraft={setCreateDraft} />
        </ModalContent>
        <ModalFooter>
          <Button variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</Button>
          <Button type="submit">Create collection</Button>
        </ModalFooter>
      </Modal>

      {/* Edit dialog. Delete happens in two steps inside the dialog, so there is no browser confirm() popup. */}
      <Modal
        as="form"
        open={Boolean(editing)}
        onClose={closeEditor}
        onSubmit={saveEdit}
        aria-labelledby="edit-collection-title"
        className="max-w-md"
      >
        <DialogHeader
          caption="Collections"
          title={confirmDelete ? `Delete “${editing?.name}”?` : 'Edit collection'}
          titleId="edit-collection-title"
          description={confirmDelete ? `The collection goes away. Its ${Number(editing?.paper_count) || 0} papers stay in your Library.` : null}
          onClose={closeEditor}
          closeDisabled={busy}
        />
        {!confirmDelete && (
          <ModalContent className="space-y-4">
            <CollectionFields nameRef={editNameRef} draft={editDraft} setDraft={setEditDraft} />
          </ModalContent>
        )}
        <ModalFooter>
          <div className="flex w-full items-center justify-between gap-2">
          {confirmDelete ? (
            <>
              <Button variant="ghost" onClick={() => setConfirmDelete(false)} disabled={busy}>Keep it</Button>
              <Button variant="destructive" onClick={deleteCollection} disabled={busy}>{busy ? 'Deleting…' : 'Delete collection'}</Button>
            </>
          ) : (
            <>
              <Button variant="destructive" onClick={() => setConfirmDelete(true)} disabled={busy}>Delete…</Button>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={closeEditor} disabled={busy}>Cancel</Button>
                <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
              </div>
            </>
          )}
          </div>
        </ModalFooter>
      </Modal>

      {/* The keys every card shares, said once above the grid instead of on each card. */}
      {!loading && collections.length > 0 && (
        <div className="collections-keys mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-very-small text-text-muted" aria-label="Keys for the selected collection">
          <span><kbd className="rx-kbd">Enter</kbd> open</span>
          <span><kbd className="rx-kbd">A</kbd> add papers</span>
          <span><kbd className="rx-kbd">E</kbd> edit</span>
        </div>
      )}

      {/* Collection cards. The card body opens the collection; the Edit button opens the Edit dialog. */}
      <section className="grid gap-3 sm:grid-cols-2">
        {loading ? (
          <p className="py-6 text-small text-text-muted">Loading collections…</p>
        ) : collections.length ? (
          collections.map((collection, index) => {
            const collectionColor = collection.color || COLLECTION_COLORS[index % COLLECTION_COLORS.length]
            return <div
              key={collection.id}
              onMouseEnter={() => setSelectedIndex(index)}
              className={`collection-card relative rounded-md bg-surface-1 transition-colors ${selectedIndex === index ? 'is-selected' : ''}`}
              style={{ '--collection-color': collectionColor }}
            >
              <button
                type="button"
                onFocus={() => setSelectedIndex(index)}
                onClick={() => onOpenCollection(collection)}
                className="block w-full px-5 py-5 text-left"
              >
                <div className="flex items-start justify-between gap-3 pr-14">
                  <div className="collection-card-title font-display text-text">{collection.name}</div>
                  <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: collectionColor }} />
                </div>
                {collection.description && <p className="mt-2 text-small text-text-muted">{collection.description}</p>}
                <div className="mt-5 font-code text-very-small text-text-muted">
                  {collection.paper_count} {Number(collection.paper_count) === 1 ? 'paper' : 'papers'}
                  {Number(collection.hidden_in_library) ? ' · Hidden in Library' : ''}
                </div>
              </button>
              <Button
                variant="ghost"
                size="small"
                className="absolute right-3 top-3"
                onFocus={() => setSelectedIndex(index)}
                onClick={() => openEditor(collection)}
              >
                Edit
              </Button>
            </div>
          })
        ) : (
          <p className="py-8 text-small text-text-muted">No collections yet. Create one for a lab, topic, or project.</p>
        )}
      </section>
    </PageShell>
  )
}
