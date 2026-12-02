import React, { useCallback, useEffect, useRef, useState } from 'react'

// Page switcher for the pages gateway. Each page is its own canvas at /b/<id>/.
// Without the gateway (/boards answers 404) the menu hides itself.

const match = typeof window === 'undefined' ? null : /^\/b\/([a-z0-9-]+)/.exec(window.location.pathname)
export const BOARD_ID = match ? match[1] : null
/** Prefix for this page's API and websocket ('' when not behind the gateway). */
export const BOARD_BASE = match ? `/b/${match[1]}` : ''

interface Board { id: string; title: string; url: string }

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { 'content-type': 'application/json' } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
  return body as T
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent)
const SHORTCUT = IS_MAC ? '⌘⌥P' : 'Ctrl+Alt+P'

export function PagesMenu(): JSX.Element | null {
  const [boards, setBoards] = useState<Board[] | null>(null)
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try { setBoards((await api<{ boards: Board[] }>('/boards')).boards) } catch { setBoards(null) }
  }, [])
  useEffect(() => { if (BOARD_ID) void load() }, [load])

  const current = boards?.find((b) => b.id === BOARD_ID)
  useEffect(() => { if (current) document.title = `${current.title} · Canvas` }, [current])

  // Open with Ctrl+Alt+P; close with Escape or a click outside.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.code === 'KeyP') { e.preventDefault(); setOpen((o) => !o) }
      else if (e.key === 'Escape' && open) { e.stopPropagation(); renaming ? setRenaming(null) : setOpen(false) }
    }
    const onDown = (e: PointerEvent): void => {
      if (open && rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onDown, true)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onDown, true) }
  }, [open, renaming])
  useEffect(() => {
    if (open) { setFilter(''); setError(''); void load(); setTimeout(() => inputRef.current?.focus(), 0) }
    else setRenaming(null)
  }, [open, load])

  if (!BOARD_ID || !boards) return null

  const go = (b: Board): void => { if (b.id !== BOARD_ID) window.location.assign(b.url) ; else setOpen(false) }
  const q = filter.trim().toLowerCase()
  const shown = q ? boards.filter((b) => b.title.toLowerCase().includes(q)) : boards
  const exact = boards.some((b) => b.title.toLowerCase() === q)

  const create = async (): Promise<void> => {
    const title = filter.trim()
    if (!title || busy) return
    setBusy(true); setError('')
    try { const b = await api<Board>('/boards', { method: 'POST', body: JSON.stringify({ title }) }); window.location.assign(b.url) }
    catch (e) { setError((e as Error).message); setBusy(false) }
  }
  const rename = async (b: Board): Promise<void> => {
    const title = draft.trim()
    setRenaming(null)
    if (!title || title === b.title) return
    try { await api(`/boards/${b.id}`, { method: 'PATCH', body: JSON.stringify({ title }) }); await load() }
    catch (e) { setError((e as Error).message) }
  }
  const remove = async (b: Board): Promise<void> => {
    if (!window.confirm(`Delete the page "${b.title}"?\n\nIts drawing moves to the trash folder on the server, so it can be restored.`)) return
    try {
      await api(`/boards/${b.id}`, { method: 'DELETE' })
      if (b.id === BOARD_ID) window.location.assign('/b/main/'); else await load()
    } catch (e) { setError((e as Error).message) }
  }

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (shown.length === 1 && q) go(shown[0])
      else if (q && !exact) void create()
    }
  }

  return (
    <div className="pages-menu" ref={rootRef}>
      <button type="button" className="pages-trigger" onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog" aria-expanded={open} title={`Pages (${SHORTCUT})`}>
        {ICON_PAGES}
        <span className="pages-current">{current?.title ?? BOARD_ID}</span>
        <span className="pages-count">{boards.length}</span>
        {ICON_CHEVRON}
      </button>
      {open && (
        <div className="pages-pop" role="dialog" aria-label="Pages">
          <input ref={inputRef} className="pages-input" value={filter} placeholder="Find or create a page…"
            onChange={(e) => setFilter(e.target.value)} onKeyDown={onInputKey} aria-label="Find or create a page" />
          <ul className="pages-list">
            {shown.map((b) => (
              <li key={b.id} className={b.id === BOARD_ID ? 'is-current' : ''}>
                {renaming === b.id ? (
                  <input className="pages-rename" autoFocus value={draft} aria-label="New page name"
                    onChange={(e) => setDraft(e.target.value)} onBlur={() => void rename(b)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void rename(b); if (e.key === 'Escape') setRenaming(null) }} />
                ) : (
                  <button type="button" className="pages-item" onClick={() => go(b)}
                    aria-current={b.id === BOARD_ID ? 'page' : undefined}>
                    <span className="pages-mark">{b.id === BOARD_ID ? ICON_DOT : null}</span>
                    <span className="pages-title">{b.title}</span>
                  </button>
                )}
                {renaming !== b.id && (
                  <span className="pages-actions">
                    <button type="button" className="toolbar-btn" title="Rename" aria-label={`Rename ${b.title}`}
                      onClick={() => { setDraft(b.title); setRenaming(b.id) }}>{ICON_PEN}</button>
                    {b.id !== 'main' && (
                      <button type="button" className="toolbar-btn toolbar-btn-danger" title="Delete" aria-label={`Delete ${b.title}`}
                        onClick={() => void remove(b)}>{ICON_TRASH}</button>
                    )}
                  </span>
                )}
              </li>
            ))}
            {shown.length === 0 && <li className="pages-empty">No page matches.</li>}
          </ul>
          {q && !exact && (
            <button type="button" className="pages-create" onClick={() => void create()} disabled={busy}>
              {ICON_PLUS} {busy ? 'Creating…' : <>Create page “<b>{filter.trim()}</b>”</>}
            </button>
          )}
          {!q && <div className="pages-hint">Type a name, then press Enter to create a page.</div>}
          {error && <div className="pages-error" role="alert">{error}</div>}
        </div>
      )}
    </div>
  )
}

const ip = {
  width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true
}
const ICON_PAGES = (<svg {...ip}><rect x="8" y="3" width="13" height="15" rx="2" /><path d="M16 21H5a2 2 0 0 1-2-2V7" /></svg>)
const ICON_CHEVRON = (<svg {...ip} width={14} height={14}><path d="m6 9 6 6 6-6" /></svg>)
const ICON_PEN = (<svg {...ip}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>)
const ICON_TRASH = (<svg {...ip}><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /></svg>)
const ICON_PLUS = (<svg {...ip}><path d="M12 5v14" /><path d="M5 12h14" /></svg>)
const ICON_DOT = (<svg {...ip} width={10} height={10}><circle cx="12" cy="12" r="6" fill="currentColor" /></svg>)
