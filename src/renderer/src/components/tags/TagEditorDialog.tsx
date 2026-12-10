import { AlertCircle, ArrowRight, Loader2 } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate, type NavigateFunction } from 'react-router'
import { t, type MessageKey } from '@shared/i18n'
import {
  ALBUM_TAG_FIELDS,
  MIXED,
  TAG_FIELDS,
  TAG_NUMBER_MAX,
  TAG_TEXT_MAX,
  changeLines,
  cleanTagText,
  expectedText,
  isTextField,
  noChanges,
  parseTagNumber,
  sharedTags,
  type TagChanges,
  type TagField,
  type TagFileFailed,
  type TagFileInfo,
  type TagFileOk,
  type TagNumberField,
  type TagValues,
  type TagWriteResult
} from '@shared/tags'
import { cn } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { reloadEdited, trackOf } from '../../stores/player'
import { closeTagEditor, useTagEditor, type TagEditorRequest } from '../../stores/tagEditor'
import { toast } from '../../stores/toast'
import { Button } from '../common/controls'
import { DialogFrame, fieldClass } from '../playlists/PlaylistDialogs'

/**
 * Edit tags (D175–D181): the only place Resonance changes audio files. The form shows what the files hold
 * (read in the tags worker); "Review changes" lists every file that will change, field by field, and
 * nothing is written until the user confirms there.
 */
export function TagEditorDialog() {
  const request = useTagEditor((s) => s.request)
  const [busy, setBusy] = useState(false)
  return (
    <DialogFrame
      open={request != null}
      onOpenChange={(open) => !open && !busy && closeTagEditor()}
      title={request?.mode === 'album' ? t('tags.albumTitle') : t('tags.title')}
      width={620}
      testId="tag-editor"
    >
      {request && <TagEditor key={request.key} request={request} onBusy={setBusy} />}
    </DialogFrame>
  )
}

type Draft = Record<TagField, string>
type Step = 'loading' | 'edit' | 'confirm' | 'writing' | 'result'

const fieldLabel = (f: TagField): string => t(`tags.fields.${f}` as MessageKey)
const errorText = (code: string): string => t(`tags.errors.${code}` as MessageKey)
const isOk = (f: TagFileInfo): f is TagFileOk => f.error === null

function toDraft(v: TagValues): Draft {
  const d = {} as Draft
  for (const f of TAG_FIELDS) {
    const x = v[f]
    d[f] = x == null ? '' : String(x)
  }
  return d
}

function splitPath(path: string): { name: string; folder: string } {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return i >= 0 ? { name: path.slice(i + 1), folder: path.slice(0, i) } : { name: path, folder: '' }
}

const fileName = (f: TagFileInfo): string => (f.path ? splitPath(f.path).name : (trackOf(f.trackId)?.title ?? `#${f.trackId}`))

/**
 * After an edit the songs may land on another album (new album title or album artist). If the user is on
 * the page of an album that no longer exists once the library catches up, go to where the song went.
 */
function followMovedAlbum(trackId: number, oldAlbumId: number | null | undefined, navigate: NavigateFunction): void {
  if (oldAlbumId == null) return
  const onOldPage = (): boolean => window.location.hash === `#/album/${oldAlbumId}`
  if (!onOldPage()) return
  const stop = useLibrary.subscribe((s) => {
    const track = s.trackById.get(trackId)
    if (!track || track.albumId == null || track.albumId === oldAlbumId) return
    stop()
    clearTimeout(timer)
    if (onOldPage() && !s.albumById.has(oldAlbumId)) navigate(`/album/${track.albumId}`, { replace: true })
  })
  const timer = setTimeout(stop, 60_000)
}

interface PlanItem {
  file: TagFileOk
  changes: TagChanges
}

function TagEditor({ request, onBusy }: { request: TagEditorRequest; onBusy: (busy: boolean) => void }) {
  const navigate = useNavigate()
  const album = request.mode === 'album'
  const fields = album ? ALBUM_TAG_FIELDS : TAG_FIELDS
  const [step, setStep] = useState<Step>('loading')
  const [files, setFiles] = useState<TagFileInfo[]>([])
  const [initial, setInitial] = useState<Draft>(() => toDraft({} as TagValues))
  const [draft, setDraft] = useState<Draft>(() => toDraft({} as TagValues))
  const [mixed, setMixed] = useState<ReadonlySet<TagField>>(new Set())
  const [result, setResult] = useState<TagWriteResult | null>(null)

  useEffect(() => {
    let alive = true
    window.resonance.tags.read(request.trackIds).then(
      (list) => {
        if (!alive) return
        setFiles(list)
        const ok = list.filter(isOk)
        if (ok.length) {
          let d: Draft
          const m = new Set<TagField>()
          if (album) {
            const shared = sharedTags(ok.map((f) => f.values))
            d = toDraft({} as TagValues)
            for (const f of ALBUM_TAG_FIELDS) {
              const v = shared[f]
              if (v === MIXED) m.add(f)
              else d[f] = v == null ? '' : String(v)
            }
          } else {
            d = toDraft(ok[0].values)
          }
          setInitial(d)
          setDraft(d)
          setMixed(m)
        }
        setStep('edit')
      },
      (err: unknown) => {
        if (!alive) return
        const message = err instanceof Error ? err.message : String(err)
        setFiles(request.trackIds.map((trackId) => ({ trackId, path: null, error: { code: 'failed', message } })))
        setStep('edit')
      }
    )
    return () => {
      alive = false
    }
  }, [request, album])

  const okFiles = useMemo(() => files.filter(isOk), [files])
  const failedFiles = useMemo(() => files.filter((f): f is TagFileFailed => f.error !== null), [files])

  const invalid = useMemo(() => {
    const bad = new Set<TagField>()
    for (const f of fields) if (!isTextField(f) && !parseTagNumber(f, draft[f]).ok) bad.add(f)
    return bad
  }, [draft, fields])

  // per file: the fields the user changed whose new value differs from what that file holds
  const plan = useMemo((): PlanItem[] => {
    if (invalid.size) return []
    const touched = fields.filter((f) => draft[f] !== initial[f])
    const items: PlanItem[] = []
    for (const file of okFiles) {
      const changes: TagChanges = {}
      for (const f of touched) {
        if (isTextField(f)) {
          const v = cleanTagText(draft[f])
          if (expectedText(v, file.multi.includes(f)) !== file.values[f]) changes[f] = v
        } else {
          const parsed = parseTagNumber(f, draft[f])
          const v = parsed.ok ? parsed.value : null
          if (v !== file.values[f]) changes[f] = v
        }
      }
      if (!noChanges(changes)) items.push({ file, changes })
    }
    return items
  }, [okFiles, draft, initial, fields, invalid])

  const write = async (): Promise<void> => {
    setStep('writing')
    onBusy(true)
    // where the first song lives now: followed if its album goes away
    const first = plan[0]?.file.trackId
    const oldAlbumId = first != null ? trackOf(first)?.albumId : null
    let res: TagWriteResult
    try {
      res = await window.resonance.tags.write(plan.map((p) => ({ trackId: p.file.trackId, changes: p.changes, stamp: p.file.stamp })))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      res = { written: [], failed: plan.map((p) => ({ trackId: p.file.trackId, error: { code: 'failed', message } })) }
    } finally {
      onBusy(false)
    }
    if (res.written.length) {
      reloadEdited(res.written)
      if (first != null && res.written.includes(first)) followMovedAlbum(first, oldAlbumId, navigate)
    }
    if (!res.failed.length) {
      toast(t('tags.saved', { count: res.written.length }))
      closeTagEditor()
      return
    }
    for (const f of res.failed) console.warn('[tags] not written', f.trackId, f.error.code, f.error.message)
    setResult(res)
    setStep('result')
  }

  if (step === 'loading') {
    return (
      <div className="flex items-center gap-3 px-6 pb-8 pt-4 text-sm text-muted" data-testid="tag-loading">
        <Loader2 className="h-5 w-5 animate-spin text-accent" />
        {t('tags.reading')}
      </div>
    )
  }

  if (step === 'result' && result) {
    const byId = new Map(files.map((f) => [f.trackId, f]))
    return (
      <>
        <div className="scroll-y flex min-h-0 flex-col gap-3 px-6 py-3" data-testid="tag-result">
          <p className="text-base font-semibold">{t('tags.partialTitle')}</p>
          <p className="text-sm text-muted">{t('tags.partial', { written: result.written.length, total: result.written.length + result.failed.length })}</p>
          <FileErrors items={result.failed.map((f) => ({ file: byId.get(f.trackId), trackId: f.trackId, code: f.error.code, detail: f.error.message }))} />
        </div>
        <Footer>
          <Button variant="primary" onClick={closeTagEditor} autoFocus>
            {t('common.close')}
          </Button>
        </Footer>
      </>
    )
  }

  if (step === 'confirm' || step === 'writing') {
    const writing = step === 'writing'
    return (
      <>
        <div className="px-6 pt-1">
          <p className="text-base font-semibold" data-testid="tag-confirm-title">
            {t('tags.confirmTitle', { count: plan.length })}
          </p>
          <p className="mt-1 text-sm text-muted">{t('tags.confirmBody')}</p>
        </div>
        <ul className={cn('scroll-y mx-6 my-3 min-h-0 divide-y divide-line rounded-xl ring-1 ring-line', writing && 'opacity-60')} data-testid="tag-confirm">
          {plan.map(({ file, changes }) => {
            const { name, folder } = splitPath(file.path)
            return (
              <li key={file.trackId} className="px-4 py-3" data-testid="tag-file">
                <p className="truncate text-sm font-semibold" title={file.path}>
                  {name}
                </p>
                <p className="truncate text-xs text-subtle">{folder}</p>
                <ul className="mt-2 flex flex-col gap-1 text-sm">
                  {changeLines(file.values, changes, file.multi).map((l) => (
                    <li key={l.field} className="flex min-w-0 items-baseline gap-2" data-testid="tag-change">
                      <span className="w-24 shrink-0 text-xs font-semibold uppercase tracking-wider text-subtle">{fieldLabel(l.field)}</span>
                      <span className={cn('min-w-0 truncate', l.from ? 'text-muted line-through decoration-fg/30' : 'italic text-subtle')}>{l.from || t('tags.empty')}</span>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 self-center text-subtle" />
                      <span className={cn('min-w-0 truncate', l.to ? 'text-fg' : 'italic text-subtle')}>{l.to || t('tags.empty')}</span>
                    </li>
                  ))}
                </ul>
              </li>
            )
          })}
        </ul>
        {failedFiles.length > 0 && (
          <div className="px-6">
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-subtle">{t('tags.skipped', { count: failedFiles.length })}</p>
            <FileErrors items={failedFiles.map((f) => ({ file: f, trackId: f.trackId, code: f.error.code, detail: f.error.message }))} />
          </div>
        )}
        <Footer>
          <Button variant="ghost" onClick={() => setStep('edit')} disabled={writing} autoFocus data-testid="tag-back">
            {t('common.back')}
          </Button>
          <Button variant="primary" onClick={() => void write()} disabled={writing || !plan.length} data-testid="tag-write">
            {writing && <Loader2 className="h-4 w-4 animate-spin" />}
            {writing ? t('tags.writing') : t('tags.write', { count: plan.length })}
          </Button>
        </Footer>
      </>
    )
  }

  // edit
  const track = album ? undefined : trackOf(request.trackIds[0])
  const single = album ? undefined : okFiles[0]
  const placeholder = (f: TagField): string => {
    if (mixed.has(f)) return t('tags.several')
    const shown = f === 'title' ? track?.title : f === 'artist' ? track?.artist : f === 'album' ? track?.album : undefined
    return shown ? t('tags.shownAs', { value: shown }) : t('tags.notSet')
  }
  const set = (f: TagField, v: string): void => setDraft((d) => ({ ...d, [f]: v }))
  const text = (f: TagField, autoFocus = false): ReactNode => (
    <Field key={f} label={fieldLabel(f)} hint={f === 'artist' || f === 'genre' ? t('tags.severalHint') : undefined}>
      <input
        className={fieldClass}
        value={draft[f]}
        maxLength={TAG_TEXT_MAX}
        spellCheck={false}
        placeholder={placeholder(f)}
        onChange={(e) => set(f, e.target.value)}
        autoFocus={autoFocus}
        data-testid={`tag-${f}`}
      />
    </Field>
  )
  const num = (f: TagNumberField): ReactNode => (
    <input
      className={cn(fieldClass, 'w-[4.5rem] px-2 text-center tabular-nums', invalid.has(f) && 'ring-2 ring-red-500/70 focus:ring-red-500/80')}
      value={draft[f]}
      inputMode="numeric"
      maxLength={4}
      placeholder="–"
      aria-label={fieldLabel(f)}
      aria-invalid={invalid.has(f)}
      title={invalid.has(f) ? t('tags.invalidNumber', { max: TAG_NUMBER_MAX[f] }) : undefined}
      onChange={(e) => set(f, e.target.value)}
      data-testid={`tag-${f}`}
    />
  )
  const firstInvalid = [...invalid][0] as TagNumberField | undefined
  const canEdit = okFiles.length > 0

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(e) => {
        e.preventDefault()
        if (plan.length) setStep('confirm')
      }}
    >
      <div className="scroll-y flex min-h-0 flex-col gap-4 px-6 py-3">
        {single && (
          <p className="-mt-1 truncate text-xs text-subtle" title={single.path} data-testid="tag-path">
            {splitPath(single.path).name} · {splitPath(single.path).folder}
          </p>
        )}
        {album && canEdit && <p className="-mt-1 text-sm text-muted">{t('tags.albumHint', { count: okFiles.length, name: request.name })}</p>}
        {canEdit && (
          <>
            {album ? (
              <>
                {text('album', true)}
                {text('albumArtist')}
                {text('artist')}
                <div className="grid grid-cols-[1fr_auto] gap-4">
                  {text('genre')}
                  <Field label={fieldLabel('year')}>{num('year')}</Field>
                </div>
              </>
            ) : (
              <>
                {text('title', true)}
                {text('artist')}
                {text('album')}
                {text('albumArtist')}
                <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
                  <div className="min-w-[12rem] flex-1">{text('genre')}</div>
                  <Field label={fieldLabel('year')}>{num('year')}</Field>
                  <Field label={fieldLabel('trackNo')}>
                    <span className="flex items-center gap-2 text-sm text-subtle">
                      {num('trackNo')} {t('tags.of')} {num('trackTotal')}
                    </span>
                  </Field>
                  <Field label={fieldLabel('discNo')}>
                    <span className="flex items-center gap-2 text-sm text-subtle">
                      {num('discNo')} {t('tags.of')} {num('discTotal')}
                    </span>
                  </Field>
                </div>
              </>
            )}
            {firstInvalid && (
              <p className="flex items-center gap-2 text-sm text-red-400" role="alert">
                <AlertCircle className="h-4 w-4" />
                {fieldLabel(firstInvalid)}: {t('tags.invalidNumber', { max: TAG_NUMBER_MAX[firstInvalid] })}
              </p>
            )}
          </>
        )}
        {failedFiles.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-subtle">
              {canEdit ? t('tags.skipped', { count: failedFiles.length }) : t('tags.readFailed')}
            </p>
            <FileErrors items={failedFiles.map((f) => ({ file: f, trackId: f.trackId, code: f.error.code, detail: f.error.message }))} />
          </div>
        )}
      </div>
      <Footer>
        <Button variant="ghost" onClick={closeTagEditor} data-testid="tag-cancel">
          {t('common.cancel')}
        </Button>
        {canEdit && (
          <Button variant="primary" type="submit" disabled={!plan.length} data-testid="tag-review">
            {t('tags.review')}
          </Button>
        )}
      </Footer>
    </form>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold uppercase tracking-wider text-subtle">{label}</span>
      {children}
      {hint && <span className="text-xs text-subtle">{hint}</span>}
    </label>
  )
}

function Footer({ children }: { children: ReactNode }) {
  return <div className="flex justify-end gap-2 px-6 pb-5 pt-3">{children}</div>
}

function FileErrors({ items }: { items: { file: TagFileInfo | undefined; trackId: number; code: string; detail: string }[] }) {
  return (
    <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto text-sm" data-testid="tag-errors">
      {items.map((it) => (
        <li key={it.trackId} className="flex min-w-0 items-baseline gap-2" title={it.detail}>
          <AlertCircle className="h-3.5 w-3.5 shrink-0 self-center text-red-400" />
          <span className="min-w-0 truncate font-medium">{it.file ? fileName(it.file) : `#${it.trackId}`}</span>
          <span className="shrink-0 text-muted">{errorText(it.code)}</span>
        </li>
      ))}
    </ul>
  )
}
