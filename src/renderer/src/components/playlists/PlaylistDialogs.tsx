import { ImagePlus, Plus, Trash2, X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { t, type MessageKey } from '@shared/i18n'
import {
  DEFAULT_SMART_RULES,
  MAX_SMART_LIMIT,
  MAX_SMART_RULES,
  RULE_FIELDS,
  RULE_OPERATORS,
  SMART_SORTS,
  defaultRuleFor,
  type RuleField,
  type RuleOperator,
  type RulesPreview,
  type SmartRule,
  type SmartRules
} from '@shared/playlists'
import { formatLongDuration } from '../../lib/format'
import { cn } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { createPlaylist, usePlaylistDialogs, usePlaylists } from '../../stores/playlists'
import { toast } from '../../stores/toast'
import { Button, Pill } from '../common/controls'
import { ConfirmDialog } from '../common/ConfirmDialog'
import { PlaylistArt } from './PlaylistArt'
import { ImportDialog } from './ImportDialog'

export const fieldClass =
  'h-9 rounded-md bg-fg/[0.06] px-3 text-sm text-fg ring-1 ring-inset ring-line outline-none transition-shadow placeholder:text-subtle focus:ring-2 focus:ring-accent/70'

/** A dialog frame matching the shortcuts sheet: title, close button, scrolling body. */
export function DialogFrame({
  open,
  onOpenChange,
  title,
  description,
  width = 560,
  children,
  testId
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  width?: number
  children: ReactNode
  testId?: string
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-[60] bg-black/50 backdrop-blur-[2px]" />
        <Dialog.Content
          data-testid={testId}
          style={{ width: `min(${width}px, 94vw)` }}
          className="dialog-content fixed left-1/2 top-1/2 z-[61] flex max-h-[88vh] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl bg-elevated shadow-[0_24px_80px_-12px_rgb(0_0_0/0.6)] ring-1 ring-line outline-none"
        >
          <div className="flex items-start justify-between gap-4 px-6 pb-2 pt-5">
            <div className="min-w-0">
              <Dialog.Title className="text-xl font-bold tracking-tight">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="mt-1 text-sm text-muted">{description}</Dialog.Description>
              ) : (
                <Dialog.Description className="sr-only">{title}</Dialog.Description>
              )}
            </div>
            <Dialog.Close aria-label={t('common.close')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-fg/[0.08] hover:text-fg">
              <X className="h-5 w-5" />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** All playlist dialogs, mounted once in the app layout. */
export function PlaylistDialogs() {
  const smart = usePlaylistDialogs((s) => s.smart)
  const details = usePlaylistDialogs((s) => s.details)
  const importOpen = usePlaylistDialogs((s) => s.importOpen)
  const deleting = usePlaylistDialogs((s) => s.deleting)
  const deletingName = usePlaylists((s) => (deleting ? (s.byId.get(deleting.id)?.name ?? '') : ''))
  return (
    <>
      <ConfirmDialog
        open={deleting != null}
        onOpenChange={(v) => !v && usePlaylistDialogs.setState({ deleting: null })}
        title={t('playlists.deleteTitle', { name: deletingName })}
        description={t('playlists.deleteBody')}
        confirmLabel={t('playlists.delete')}
        onConfirm={() => {
          if (!deleting) return
          const { id, after } = deleting
          void window.resonance.playlists.delete(id).then(() => {
            toast(t('playlists.deleted', { name: deletingName }))
            after?.()
          })
        }}
      />
      <DialogFrame
        open={smart != null}
        onOpenChange={(v) => !v && usePlaylistDialogs.setState({ smart: null })}
        title={smart?.playlistId != null ? t('playlists.editRules') : t('playlists.newSmart')}
        description={t('playlists.rules.hint')}
        width={720}
        testId="smart-editor"
      >
        {smart && <SmartEditor key={smart.playlistId ?? 'new'} playlistId={smart.playlistId} onDone={() => usePlaylistDialogs.setState({ smart: null })} />}
      </DialogFrame>
      <DialogFrame open={details != null} onOpenChange={(v) => !v && usePlaylistDialogs.setState({ details: null })} title={t('playlists.edit')} width={560} testId="details-editor">
        {details != null && <DetailsEditor key={details} playlistId={details} onDone={() => usePlaylistDialogs.setState({ details: null })} />}
      </DialogFrame>
      <ImportDialog open={importOpen} onOpenChange={(v) => usePlaylistDialogs.setState({ importOpen: v })} />
    </>
  )
}

/* ───────── smart playlist editor ───────── */

const fieldLabel = (f: string): string => t(`playlists.rules.fields.${f}` as MessageKey)
const opLabel = (o: string): string => t(`playlists.rules.ops.${o}` as MessageKey)
const sortLabel = (s: string): string => t(`playlists.rules.sorts.${s}` as MessageKey)

function SmartEditor({ playlistId, onDone }: { playlistId: number | null; onDone: () => void }) {
  const navigate = useNavigate()
  const existing = usePlaylists((s) => (playlistId != null ? s.byId.get(playlistId) : undefined))
  const [name, setName] = useState(existing?.name ?? '')
  const [rules, setRules] = useState<SmartRules>(DEFAULT_SMART_RULES)
  const [loaded, setLoaded] = useState(playlistId == null)
  const [preview, setPreview] = useState<RulesPreview | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (playlistId == null) return
    void window.resonance.playlists.get(playlistId).then((d) => {
      if (d?.rules) setRules(d.rules)
      setLoaded(true)
    })
  }, [playlistId])

  useEffect(() => {
    if (!loaded) return
    setPreview(null)
    const h = setTimeout(() => void window.resonance.playlists.previewRules(rules).then(setPreview).catch(() => setPreview(null)), 250)
    return () => clearTimeout(h)
  }, [rules, loaded])

  const setRule = (i: number, r: SmartRule): void => setRules((s) => ({ ...s, rules: s.rules.map((x, j) => (j === i ? r : x)) }))

  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      if (playlistId == null) {
        const p = await createPlaylist({ kind: 'smart', name, rules })
        toast(t('playlists.created', { name: p.name }))
        navigate(`/playlist/${p.id}`)
      } else {
        await window.resonance.playlists.update(playlistId, { name: name.trim() || undefined, rules })
      }
      onDone()
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="scroll-y flex min-h-0 flex-col gap-5 px-6 py-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-subtle">{t('playlists.name')}</span>
          <input
            className={fieldClass}
            value={name}
            maxLength={200}
            placeholder={t('playlists.smart')}
            onChange={(e) => setName(e.target.value)}
            data-testid="smart-name"
          />
        </label>

        <div className="flex flex-wrap gap-2" role="radiogroup">
          <Pill active={rules.match === 'all'} onClick={() => setRules((s) => ({ ...s, match: 'all' }))}>
            {t('playlists.rules.matchAll')}
          </Pill>
          <Pill active={rules.match === 'any'} onClick={() => setRules((s) => ({ ...s, match: 'any' }))}>
            {t('playlists.rules.matchAny')}
          </Pill>
        </div>

        <ul className="flex flex-col gap-2" data-testid="smart-rules">
          {rules.rules.map((r, i) => (
            <RuleRow
              key={i}
              rule={r}
              onChange={(next) => setRule(i, next)}
              onRemove={() => setRules((s) => ({ ...s, rules: s.rules.filter((_, j) => j !== i) }))}
            />
          ))}
        </ul>
        <div>
          <Button
            variant="secondary"
            disabled={rules.rules.length >= MAX_SMART_RULES}
            onClick={() => setRules((s) => ({ ...s, rules: [...s.rules, defaultRuleFor('genre')] }))}
            data-testid="smart-add-rule"
          >
            <Plus className="h-4 w-4" />
            {t('playlists.rules.addRule')}
          </Button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-subtle">{t('playlists.rules.sortBy')}</span>
            <div className="flex gap-2">
              <select
                className={cn(fieldClass, 'min-w-0 flex-1')}
                value={rules.sort}
                // each order starts the natural way round: names A to Z, counts and dates highest / newest first
                onChange={(e) => {
                  const sort = e.target.value as SmartRules['sort']
                  setRules((s) => ({ ...s, sort, desc: !['title', 'artist', 'album'].includes(sort) }))
                }}
                data-testid="smart-sort"
              >
                {SMART_SORTS.map((s) => (
                  <option key={s} value={s}>
                    {sortLabel(s)}
                  </option>
                ))}
              </select>
              {rules.sort !== 'random' && (
                <select className={fieldClass} value={rules.desc ? 'desc' : 'asc'} onChange={(e) => setRules((s) => ({ ...s, desc: e.target.value === 'desc' }))}>
                  <option value="asc">{t('playlists.rules.ascending')}</option>
                  <option value="desc">{t('playlists.rules.descending')}</option>
                </select>
              )}
            </div>
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-subtle">{t('playlists.rules.limit')}</span>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={MAX_SMART_LIMIT}
                className={cn(fieldClass, 'w-28')}
                placeholder={t('playlists.rules.noLimit')}
                value={rules.limit ?? ''}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value))
                  setRules((s) => ({ ...s, limit: e.target.value && n > 0 ? Math.min(MAX_SMART_LIMIT, n) : null }))
                }}
                data-testid="smart-limit"
              />
              <span className="text-sm text-muted">{t('playlists.rules.limitSongs')}</span>
            </div>
          </label>
        </div>
      </div>
      <div className="flex items-center justify-between gap-4 border-t border-line px-6 py-4">
        <span className="text-sm text-muted tabular" data-testid="smart-preview" aria-live="polite">
          {preview
            ? `${t('playlists.rules.preview', { count: preview.count })}${preview.durationMs ? ` · ${formatLongDuration(preview.durationMs)}` : ''}`
            : t('playlists.rules.previewing')}
        </span>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onDone}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={saving || !loaded} onClick={() => void save()} data-testid="smart-save">
            {playlistId == null ? t('playlists.create') : t('playlists.save')}
          </Button>
        </div>
      </div>
    </>
  )
}

function RuleRow({ rule, onChange, onRemove }: { rule: SmartRule; onChange: (r: SmartRule) => void; onRemove: () => void }) {
  const type = RULE_FIELDS[rule.field]
  const listId = useId()
  const suggestions = useSuggestions(rule.field)
  const num = (v: string): number | null => (v.trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v))
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-lg bg-fg/[0.03] p-2 ring-1 ring-inset ring-line" data-testid="smart-rule">
      <select
        aria-label={t('playlists.rules.fields.title')}
        className={cn(fieldClass, 'w-44')}
        value={rule.field}
        onChange={(e) => onChange(defaultRuleFor(e.target.value as RuleField))}
      >
        {(Object.keys(RULE_FIELDS) as RuleField[]).map((f) => (
          <option key={f} value={f}>
            {fieldLabel(f)}
          </option>
        ))}
      </select>
      <select className={cn(fieldClass, 'w-40')} value={rule.op} onChange={(e) => onChange({ ...rule, op: e.target.value as RuleOperator })}>
        {RULE_OPERATORS[type].map((op) => (
          <option key={op} value={op}>
            {opLabel(op)}
          </option>
        ))}
      </select>
      {type === 'text' && (
        <>
          <input
            className={cn(fieldClass, 'min-w-0 flex-1')}
            value={String(rule.value ?? '')}
            maxLength={200}
            list={suggestions.length ? listId : undefined}
            onChange={(e) => onChange({ ...rule, value: e.target.value })}
          />
          {suggestions.length > 0 && (
            <datalist id={listId}>
              {suggestions.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          )}
        </>
      )}
      {(type === 'number' || type === 'date') && (
        <input
          type="number"
          className={cn(fieldClass, 'w-28')}
          value={rule.value == null ? '' : String(rule.value)}
          min={type === 'date' ? 1 : undefined}
          onChange={(e) => onChange({ ...rule, value: num(e.target.value) })}
        />
      )}
      {type === 'number' && rule.op === 'between' && (
        <>
          <span className="text-sm text-muted">{t('playlists.rules.and')}</span>
          <input
            type="number"
            className={cn(fieldClass, 'w-28')}
            value={rule.value2 == null ? '' : String(rule.value2)}
            onChange={(e) => onChange({ ...rule, value2: num(e.target.value) })}
          />
        </>
      )}
      {type === 'date' && <span className="text-sm text-muted">{t('playlists.rules.days')}</span>}
      <button
        type="button"
        aria-label={t('playlists.rules.removeRule')}
        onClick={onRemove}
        className="ml-auto flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-fg/[0.08] hover:text-fg"
      >
        <X className="h-4 w-4" />
      </button>
    </li>
  )
}

/** Names from the library for text rules (genres, artists, albums), most common first. */
function useSuggestions(field: RuleField): string[] {
  const genres = useLibrary((s) => s.genres)
  const artists = useLibrary((s) => s.artists)
  const albums = useLibrary((s) => s.albums)
  return useMemo(() => {
    if (field === 'genre') return [...genres].sort((a, b) => b.trackCount - a.trackCount).slice(0, 300).map((g) => g.name)
    if (field === 'artist') return [...artists].sort((a, b) => b.trackCount - a.trackCount).slice(0, 500).map((a) => a.name)
    if (field === 'album') return [...albums].sort((a, b) => b.trackCount - a.trackCount).slice(0, 500).map((a) => a.title)
    return []
  }, [field, genres, artists, albums])
}

/* ───────── name, description, picture ───────── */

function DetailsEditor({ playlistId, onDone }: { playlistId: number; onDone: () => void }) {
  const playlist = usePlaylists((s) => s.byId.get(playlistId))
  const [name, setName] = useState(playlist?.name ?? '')
  const [description, setDescription] = useState(playlist?.description ?? '')
  if (!playlist) return null
  const save = async (): Promise<void> => {
    await window.resonance.playlists.update(playlistId, { name: name.trim() || undefined, description: description.trim() || null })
    onDone()
  }
  const choose = async (): Promise<void> => {
    try {
      await window.resonance.playlists.chooseCover(playlistId)
    } catch {
      toast(t('playlists.coverFailed'))
    }
  }
  return (
    <>
      <div className="flex gap-5 px-6 py-3">
        <div className="group relative h-44 w-44 shrink-0">
          <PlaylistArt playlist={playlist} size={256} className="h-44 w-44 shadow-[0_8px_32px_-8px_rgb(0_0_0/0.6)]" />
          <button
            type="button"
            onClick={() => void choose()}
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-md bg-black/55 text-sm font-semibold text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
            data-testid="choose-cover"
          >
            <ImagePlus className="h-8 w-8" />
            {t('playlists.chooseCover')}
          </button>
          {playlist.coverHash && (
            <button
              type="button"
              aria-label={t('playlists.removeCover')}
              title={t('playlists.removeCover')}
              onClick={() => void window.resonance.playlists.clearCover(playlistId)}
              className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition-opacity hover:bg-black/80 group-hover:opacity-100"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-subtle">{t('playlists.name')}</span>
            <input className={fieldClass} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} data-testid="details-name" autoFocus />
          </label>
          <label className="flex min-h-0 flex-1 flex-col gap-1.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-subtle">{t('playlists.description')}</span>
            <textarea
              className={cn(fieldClass, 'h-auto min-h-[88px] flex-1 resize-none py-2')}
              value={description}
              maxLength={1000}
              placeholder={t('playlists.descriptionPlaceholder')}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
        </div>
      </div>
      <div className="flex justify-end gap-2 px-6 pb-5 pt-3">
        <Button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" onClick={() => void save()} data-testid="details-save">
          {t('playlists.save')}
        </Button>
      </div>
    </>
  )
}
