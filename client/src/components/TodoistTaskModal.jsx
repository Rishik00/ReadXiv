import { useEffect, useState } from 'react'
import axios from 'axios'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { DialogHeader, Modal, ModalContent, ModalFooter } from './ui/modal'
import { Select } from './ui/select'

export function paperHasTodoistTask(paper) {
  return Boolean(paper?.todoist_task_id && String(paper.todoist_task_id).trim())
}

/** Todoist API: 4 = P1 (urgent) ... 1 = normal */
const PRIORITY_OPTIONS = [
  { value: '4', label: 'P1 - Urgent' },
  { value: '3', label: 'P2 - High' },
  { value: '2', label: 'P3 - Medium' },
  { value: '1', label: 'P4 - Normal' },
]

export default function TodoistTaskModal({ paper, onClose, onCreated, addToast, onUpdated }) {
  const [dueDate, setDueDate] = useState('')
  const [priority, setPriority] = useState('1')
  const [loadingDefaults, setLoadingDefaults] = useState(false)
  const [saving, setSaving] = useState(false)
  const isEdit = paperHasTodoistTask(paper)

  useEffect(() => {
    if (!isEdit) {
      setDueDate('')
      setPriority('1')
      setLoadingDefaults(false)
      return
    }
    let cancelled = false
    setLoadingDefaults(true)
    axios
      .get(`/api/todoist/papers/${paper.id}/task`)
      .then(({ data }) => {
        if (cancelled) return
        setPriority(String(data.priority ?? 1))
        setDueDate(data.due_date || '')
      })
      .catch(() => {
        if (!cancelled) {
          setDueDate('')
          setPriority('1')
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDefaults(false)
      })
    return () => {
      cancelled = true
    }
  }, [paper.id, isEdit])

  const handleSave = async () => {
    setSaving(true)
    try {
      const pr = Number(priority)
      if (isEdit) {
        await axios.patch(`/api/todoist/papers/${paper.id}/task`, {
          priority: pr,
          due_date: dueDate.trim() || null,
        })
        addToast?.('Edited in Todoist', 'success')
        onUpdated?.()
      } else {
        const payload = { priority: pr }
        if (dueDate.trim()) payload.due_date = dueDate.trim()
        const { data } = await axios.post(`/api/todoist/papers/${paper.id}`, payload)
        if (data?.taskId) onCreated?.(data.taskId)
        addToast?.('Added to Todoist', 'success')
      }
      onClose()
    } catch (err) {
      // Same error style as everywhere else; the dialog stays open so you can fix and try again.
      addToast?.(err.response?.data?.error || err.message || 'Todoist request failed', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open onClose={onClose} className="max-w-md overflow-hidden animate-modal-in" scrimClassName="animate-backdrop-in" aria-labelledby="todoist-modal-title">
        <DialogHeader
          caption="Todoist"
          title={isEdit ? 'Edit schedule' : 'Schedule'}
          titleId="todoist-modal-title"
          onClose={onClose}
          closeDisabled={saving}
        />
        <ModalContent className="space-y-4">
          <div>
            <div className="text-small font-medium text-foreground line-clamp-2">{paper.title}</div>
            <div className="flex items-center gap-2 mt-2">
              {/* Same status colors as Library and the Reader (index.css --status-*). */}
              <span className="rx-status-mark" data-status={paper.status || 'queued'}>
                <span className="rx-status-dot" />
                <span>{paper.status || 'queued'}</span>
              </span>
              <span className="text-very-small text-muted font-mono">{paper.id}</span>
            </div>
          </div>
          {loadingDefaults ? (
            <p className="text-very-small text-muted py-2">Loading task…</p>
          ) : (
            <>
              <div>
                <label className="text-very-small text-muted uppercase block mb-1.5">Due date</label>
                <Input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  variant="strong"
                />
                {isEdit && (
                  <p className="text-very-small text-muted mt-1">Clear the date and save to remove the due date in Todoist.</p>
                )}
              </div>
              <div>
                <label className="text-very-small text-muted uppercase block mb-1.5">Priority</label>
                <Select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                  variant="strong"
                  className="w-full"
                >
                  {PRIORITY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </div>
            </>
          )}
        </ModalContent>
        <ModalFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving || loadingDefaults}>
            {saving ? 'Saving…' : isEdit ? 'Update schedule' : 'Add to Todoist'}
          </Button>
        </ModalFooter>
    </Modal>
  )
}
