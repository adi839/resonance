import { AlertCircle, Check, ChevronDown, FileUp, Loader2, X } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { t } from '@shared/i18n'
import type { ImportPreview, ImportPreviewPlaylist } from '@shared/playlists'
import { cn } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { toast } from '../../stores/toast'
import { Button } from '../common/controls'
import { Cover } from '../Cover'
import { DialogFrame, fieldClass } from './PlaylistDialogs'

interface Draft {
  include: boolean
  name: string
  /** per item: whether a "to check" suggestion is used */
  accepted: boolean[]
  open: boolean
}

/**
 * Import playlists from files (M7, D73–D77): Spotify account data, CSV, M3U, text. Songs are matched to
 * the library in the background; likely matches are listed to check; the rest become placeholders.
 */
export function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [failed, setFailed] = useState(false)
  const navigate = useNavigate()

  const reset = (): void => {
    setPreview(null)
    setDrafts([])
    setFailed(false)
    setBusy(false)
  }

  const choose = async (): Promise<void> => {
    setBusy(true)
    setFailed(false)
    try {
      const res = await window.resonance.playlists.importFiles()
      if (res) {
        setPreview(res)
        setDrafts(res.playlists.map((p) => ({ include: true, name: p.name, accepted: p.matches.map((m) => m.status === 'review'), open: false })))
      }
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const commit = async (): Promise<void> => {
    if (!preview) return
    setBusy(true)
    try {
      const list = preview.playlists
        .map((p, i) => ({ p, d: drafts[i] }))
        .filter(({ d }) => d.include)
        .map(({ p, d }) => ({
          name: d.name.trim() || p.name,
          source: p.source,
          items: p.items.map(({ title, artist, album, durationMs, isrc }) => ({ title, artist, album, durationMs, isrc })),
          trackIds: p.matches.map((m, j) => (m.status === 'matched' || (m.status === 'review' && d.accepted[j]) ? m.trackId : null))
        }))
      const ids = await window.resonance.playlists.importCommit(list)
      toast(t('playlists.import.done', { count: ids.length }))
      onOpenChange(false)
      reset()
      if (ids[0] != null) navigate(`/playlist/${ids[0]}`)
    } catch {
      toast(t('playlists.import.failed'))
      setBusy(false)
    }
  }

  const included = drafts.filter((d) => d.include).length

  return (
    <DialogFrame
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v)
        if (!v) reset()
      }}
      title={t('playlists.import.title')}
      width={760}
      testId="import-dialog"
    >
      {!preview ? (
        <div className="flex flex-col gap-4 px-6 pb-6 pt-2">
          <p className="text-sm text-fg/90">{t('playlists.import.intro')}</p>
          <p className="text-sm text-muted">{t('playlists.import.formats')}</p>
          <p className="text-sm text-muted">{t('playlists.import.spotifyHow')}</p>
          {failed && <p className="text-sm text-red-400">{t('playlists.import.failed')}</p>}
          <div className="pt-2">
            <Button variant="primary" onClick={() => void choose()} disabled={busy} data-testid="import-choose">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}
              {busy ? t('playlists.import.reading') : t('playlists.import.choose')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="scroll-y flex min-h-0 flex-col gap-3 px-6 py-3" data-testid="import-preview">
            {preview.errors.map((e) => (
              <p key={e.name} className="flex items-start gap-2 text-sm text-red-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                {t('playlists.import.fileError', { name: e.name, message: e.message })}
              </p>
            ))}
            {preview.playlists.length === 0 && <p className="text-sm text-muted">{t('playlists.import.nothing')}</p>}
            {preview.playlists.map((p, i) => (
              <ImportCard key={i} playlist={p} draft={drafts[i]} onChange={(d) => setDrafts((all) => all.map((x, j) => (j === i ? d : x)))} />
            ))}
            {preview.playlists.length > 0 && <p className="text-xs text-subtle">{t('playlists.import.missingNote')}</p>}
          </div>
          <div className="flex justify-end gap-2 border-t border-line px-6 py-4">
            <Button variant="ghost" onClick={reset} disabled={busy}>
              {t('common.back')}
            </Button>
            <Button variant="primary" disabled={busy || included === 0} onClick={() => void commit()} data-testid="import-commit">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t('playlists.import.importN', { count: included })}
            </Button>
          </div>
        </>
      )}
    </DialogFrame>
  )
}

function ImportCard({ playlist, draft, onChange }: { playlist: ImportPreviewPlaylist; draft: Draft; onChange: (d: Draft) => void }) {
  const trackById = useLibrary((s) => s.trackById)
  const counts = { matched: 0, review: 0, missing: 0 }
  for (const m of playlist.matches) counts[m.status]++
  const reviewIdx = playlist.matches.map((m, i) => (m.status === 'review' ? i : -1)).filter((i) => i >= 0)
  return (
    <section className={cn('rounded-xl bg-fg/[0.03] p-3 ring-1 ring-inset ring-line transition-opacity', !draft.include && 'opacity-55')} data-testid="import-card">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="checkbox"
          aria-label={t('playlists.import.include')}
          checked={draft.include}
          onChange={(e) => onChange({ ...draft, include: e.target.checked })}
          className="h-4 w-4 accent-[var(--accent)]"
        />
        <input className={cn(fieldClass, 'min-w-0 flex-1 font-semibold')} value={draft.name} maxLength={200} onChange={(e) => onChange({ ...draft, name: e.target.value })} />
        <span className="text-xs text-subtle">{t(`playlists.sourceShort.${playlist.source}`)}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 pl-7 text-[13px]">
        <span className="text-emerald-400" data-testid="import-matched">
          {t('playlists.import.matched', { count: counts.matched })}
        </span>
        {counts.review > 0 && <span className="text-amber-300">{t('playlists.import.review', { count: counts.review })}</span>}
        {counts.missing > 0 && <span className="text-muted">{t('playlists.import.missingCount', { count: counts.missing })}</span>}
        {counts.review > 0 && (
          <button type="button" className="ml-auto flex items-center gap-1 font-semibold text-fg/90 hover:text-fg" onClick={() => onChange({ ...draft, open: !draft.open })}>
            {draft.open ? t('playlists.import.hideReview') : t('playlists.import.showReview')}
            <ChevronDown className={cn('h-4 w-4 transition-transform', draft.open && 'rotate-180')} />
          </button>
        )}
      </div>
      {draft.open && (
        <ul className="mt-3 flex flex-col gap-1 pl-7">
          {reviewIdx.map((i) => {
            const item = playlist.items[i]
            const match = playlist.matches[i]
            const track = match.trackId != null ? trackById.get(match.trackId) : undefined
            const accepted = draft.accepted[i]
            return (
              <li key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-3 rounded-md px-2 py-1.5 hover:bg-fg/[0.04]">
                <div className="min-w-0">
                  <div className="truncate text-sm text-fg">{item.title}</div>
                  <div className="truncate text-xs text-muted">{item.artist ?? '—'}</div>
                </div>
                <div className={cn('flex min-w-0 items-center gap-2', !accepted && 'opacity-45')}>
                  <Cover hash={track?.coverHash} size={64} seed={track?.album ?? item.title} className="h-8 w-8" rounded="sm" kind="track" />
                  <div className="min-w-0">
                    <div className="truncate text-sm text-fg">
                      <span className="text-subtle">{t('playlists.import.looksLike')} </span>
                      {track?.title ?? '—'}
                    </div>
                    <div className="truncate text-xs text-muted">{track?.artist}</div>
                  </div>
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    aria-pressed={accepted}
                    title={t('playlists.import.accept')}
                    aria-label={t('playlists.import.accept')}
                    onClick={() => onChange({ ...draft, accepted: draft.accepted.map((x, j) => (j === i ? true : x)) })}
                    className={cn('flex h-7 w-7 items-center justify-center rounded-full', accepted ? 'bg-accent text-accent-fg' : 'text-muted hover:bg-fg/[0.08]')}
                  >
                    <Check className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-pressed={!accepted}
                    title={t('playlists.import.reject')}
                    aria-label={t('playlists.import.reject')}
                    onClick={() => onChange({ ...draft, accepted: draft.accepted.map((x, j) => (j === i ? false : x)) })}
                    className={cn('flex h-7 w-7 items-center justify-center rounded-full', !accepted ? 'bg-fg/[0.14] text-fg' : 'text-muted hover:bg-fg/[0.08]')}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
