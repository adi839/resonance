import { AlertCircle, CheckCircle2, ExternalLink, FolderOpen, Loader2, RotateCw } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import type { FreeCandidate, FreeDownloadOutcome, FreeMatch, FreeSearchResult } from '@shared/freeDownloads'
import { formatBytes, formatDuration } from '../../lib/format'
import { cn } from '../../lib/util'
import { closeFreeDownloads, followFreeDownloads, useFreeDownloads, type FreeDownloadsRequest } from '../../stores/freeDownloads'
import { toast } from '../../stores/toast'
import { Button } from '../common/controls'
import { DialogFrame, fieldClass } from './PlaylistDialogs'

/**
 * Free, legal downloads (D186–D195): songs their musicians share for free (Creative Commons, public domain,
 * concerts bands allow taping), from the Internet Archive and ccMixter. Each song shows its source, licence
 * and size; nothing is downloaded until the user confirms the list.
 */
export function FreeDownloadsDialog() {
  const request = useFreeDownloads((s) => s.request)
  useEffect(() => followFreeDownloads(), [])
  return (
    <DialogFrame
      open={request != null}
      onOpenChange={(open) => !open && closeFreeDownloads()}
      title={t('freeDownloads.title')}
      description={t('freeDownloads.intro')}
      width={660}
      testId="free-downloads"
    >
      {request && <FreeDownloads key={request.key} request={request} />}
    </DialogFrame>
  )
}

type Step = 'searching' | 'results' | 'confirm' | 'downloading'

interface Pick {
  match: FreeMatch
  candidate: FreeCandidate
}

function FreeDownloads({ request }: { request: FreeDownloadsRequest }) {
  const status = useFreeDownloads((s) => s.status)
  const [step, setStep] = useState<Step>('searching')
  const [result, setResult] = useState<FreeSearchResult | null>(null)
  const [failed, setFailed] = useState(false)
  /** the candidate shown for each placeholder: the best, or another the user chose */
  const [shown, setShown] = useState<ReadonlyMap<number, string>>(new Map())
  /** the placeholders the user ticked (sure studio matches are ticked to start with) */
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set())
  const [attempt, setAttempt] = useState(0)
  const [starting, setStarting] = useState(false)
  const [folder, setFolder] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setStep('searching')
    setFailed(false)
    window.resonance.freeDownloads.search(request.entryIds, attempt > 0).then(
      (r) => {
        if (!alive || r.cancelled) return
        const show = new Map<number, string>()
        const tick = new Set<number>()
        for (const m of r.matches) {
          const best = m.candidates[0]
          if (!best) continue
          show.set(m.entryId, best.key)
          if (best.sure) tick.add(m.entryId)
        }
        setResult(r)
        setShown(show)
        setTicked(tick)
        setStep('results')
      },
      () => {
        if (!alive) return
        setResult(null)
        setFailed(true)
        setStep('results')
      }
    )
    return () => {
      alive = false
    }
  }, [request, attempt])

  const found = result?.matches.filter((m) => m.candidates.length > 0) ?? []
  const notFound = (result?.matches.length ?? 0) - found.length + (result?.skipped ?? 0)
  const candidateOf = (m: FreeMatch): FreeCandidate => m.candidates.find((c) => c.key === shown.get(m.entryId)) ?? m.candidates[0]
  const picks: Pick[] = found.filter((m) => ticked.has(m.entryId)).map((m) => ({ match: m, candidate: candidateOf(m) }))
  const saveIn = folder ?? status?.folder ?? ''

  const start = async (): Promise<void> => {
    setStarting(true)
    try {
      const s = await window.resonance.freeDownloads.start(picks.map((p) => ({ entryId: p.match.entryId, key: p.candidate.key })))
      useFreeDownloads.setState({ status: s })
      setStep('downloading')
    } catch {
      toast(t('freeDownloads.startFailed'))
    } finally {
      setStarting(false)
    }
  }

  const chooseFolder = async (): Promise<void> => {
    const picked = await window.resonance.freeDownloads.chooseFolder().catch(() => null)
    if (picked) setFolder(picked)
  }

  if (step === 'searching') {
    const p = status?.search
    return (
      <>
        <div className="flex items-center gap-3 px-6 pb-3 pt-4 text-sm text-muted" data-testid="free-searching" aria-live="polite">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
          {p && p.total > 0 ? t('freeDownloads.searching', { done: p.done, total: p.total }) : t('freeDownloads.searchingStart')}
        </div>
        <Footer>
          <Button variant="ghost" onClick={closeFreeDownloads}>
            {t('common.cancel')}
          </Button>
        </Footer>
      </>
    )
  }

  if (step === 'downloading') return <Progress folder={saveIn} />

  if (step === 'confirm') {
    const total = picks.reduce((n, p) => n + (p.candidate.sizeBytes ?? 0), 0)
    const unknown = picks.some((p) => p.candidate.sizeBytes == null)
    return (
      <>
        <div className="px-6 pt-1">
          <p className="text-base font-semibold" data-testid="free-confirm-title">
            {t('freeDownloads.confirmTitle', { count: picks.length })}
          </p>
          <p className="mt-1 text-sm text-muted">{t('freeDownloads.confirmBody')}</p>
        </div>
        <ul className="scroll-y mx-6 my-3 min-h-0 divide-y divide-line rounded-xl ring-1 ring-line" data-testid="free-confirm">
          {picks.map(({ match, candidate: c }) => (
            <li key={match.entryId} className="px-4 py-2.5" data-testid="free-confirm-item">
              <p className="truncate text-sm font-semibold">
                {c.title}
                <span className="font-normal text-muted"> · {c.artist}</span>
              </p>
              <p className="mt-0.5 truncate text-xs text-subtle">
                {[t(`freeDownloads.sources.${c.collection}`), licenseText(c), c.ext.toUpperCase(), c.sizeBytes != null ? formatBytes(c.sizeBytes) : null].filter(Boolean).join(' · ')}
              </p>
            </li>
          ))}
        </ul>
        <div className="mx-6 flex items-center gap-3 rounded-xl bg-fg/[0.04] px-4 py-2.5 text-sm ring-1 ring-inset ring-line">
          <FolderOpen className="h-4 w-4 shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-subtle">{t('freeDownloads.saveIn')}</p>
            <p className="truncate" title={saveIn} data-testid="free-folder">
              {saveIn}
            </p>
          </div>
          <Button variant="ghost" className="px-3 py-1.5" onClick={() => void chooseFolder()} data-testid="free-change-folder">
            {t('freeDownloads.changeFolder')}
          </Button>
        </div>
        <p className="mx-6 mt-2 text-xs text-subtle" data-testid="free-total">
          {t(unknown ? 'freeDownloads.totalAtLeast' : 'freeDownloads.total', { size: formatBytes(total) })} {t('freeDownloads.credit')}
        </p>
        <Footer>
          <Button variant="ghost" onClick={() => setStep('results')} disabled={starting} autoFocus data-testid="free-back">
            {t('common.back')}
          </Button>
          <Button variant="primary" onClick={() => void start()} disabled={starting || !picks.length} data-testid="free-download">
            {starting && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('freeDownloads.download', { count: picks.length })}
          </Button>
        </Footer>
      </>
    )
  }

  // results
  const down = result?.failed ?? []
  return (
    <>
      <div className="scroll-y flex min-h-0 flex-col px-6 pb-1 pt-2" data-testid="free-results">
        {failed || result?.offline ? (
          <Notice>{failed ? t('freeDownloads.searchFailed') : t('freeDownloads.offline')}</Notice>
        ) : found.length === 0 ? (
          <div className="py-6 text-center" data-testid="free-none">
            <p className="text-base font-semibold">{t('freeDownloads.none', { count: notFound })}</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted">{t('freeDownloads.noneHint')}</p>
          </div>
        ) : (
          <ul className="divide-y divide-line rounded-xl ring-1 ring-line" data-testid="free-list">
            {found.map((m) => (
              <MatchRow
                key={m.entryId}
                match={m}
                candidate={candidateOf(m)}
                ticked={ticked.has(m.entryId)}
                onTick={(on) =>
                  setTicked((s) => {
                    const next = new Set(s)
                    if (on) next.add(m.entryId)
                    else next.delete(m.entryId)
                    return next
                  })
                }
                onShow={(key) => setShown((s) => new Map(s).set(m.entryId, key))}
              />
            ))}
          </ul>
        )}
        {down.map((d) => (
          <Notice key={d}>{t('freeDownloads.sourceDown', { source: t(`freeDownloads.sourceNames.${d}`) })}</Notice>
        ))}
        {found.length > 0 && notFound > 0 && (
          <p className="mt-3 text-xs text-subtle" data-testid="free-not-found">
            {t('freeDownloads.notFound', { count: notFound })}
          </p>
        )}
      </div>
      <Footer>
        {(failed || down.length > 0 || result?.offline) && (
          <Button variant="ghost" className="mr-auto" onClick={() => setAttempt((a) => a + 1)}>
            <RotateCw className="h-4 w-4" />
            {t('freeDownloads.tryAgain')}
          </Button>
        )}
        <Button variant={found.length ? 'ghost' : 'primary'} onClick={closeFreeDownloads} autoFocus={!found.length}>
          {found.length ? t('common.cancel') : t('common.close')}
        </Button>
        {found.length > 0 && (
          <Button variant="primary" disabled={!picks.length} onClick={() => setStep('confirm')} data-testid="free-review">
            {t('freeDownloads.review', { count: picks.length })}
          </Button>
        )}
      </Footer>
    </>
  )
}

function MatchRow({
  match,
  candidate: c,
  ticked,
  onTick,
  onShow
}: {
  match: FreeMatch
  candidate: FreeCandidate
  ticked: boolean
  onTick: (on: boolean) => void
  onShow: (key: string) => void
}) {
  return (
    <li className={cn('flex gap-3 px-4 py-3 transition-opacity', !ticked && 'opacity-70')} data-testid="free-match">
      <input
        type="checkbox"
        checked={ticked}
        onChange={(e) => onTick(e.target.checked)}
        aria-label={t('freeDownloads.pick', { title: match.title })}
        className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
        data-testid="free-pick"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">
          {match.title}
          {match.artist && <span className="font-normal text-muted"> · {match.artist}</span>}
        </p>
        <p className="mt-0.5 truncate text-[13px] text-muted" title={[c.title, c.artist, c.album].filter(Boolean).join(' · ')}>
          {t('freeDownloads.foundAs', { title: c.title, artist: c.artist })}
          {c.album ? ` · ${c.album}` : ''}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
          <Tag tone="ok" testId="free-license">
            {licenseText(c)}
          </Tag>
          <Tag>{t(`freeDownloads.sources.${c.collection}`)}</Tag>
          {c.live && <Tag tone="warn">{t('freeDownloads.live')}</Tag>}
          {!c.sure && !c.live && <Tag tone="warn">{t('freeDownloads.check')}</Tag>}
          <span className="text-subtle">{details(c)}</span>
          <LinkButton onClick={() => void window.resonance.freeDownloads.openPage(c.key, 'source')}>{t('freeDownloads.page')}</LinkButton>
          <LinkButton onClick={() => void window.resonance.freeDownloads.openPage(c.key, 'license')}>{t('freeDownloads.licence')}</LinkButton>
        </div>
        {match.candidates.length > 1 && (
          <select
            className={cn(fieldClass, 'mt-2 h-8 w-full text-xs')}
            value={c.key}
            onChange={(e) => onShow(e.target.value)}
            aria-label={t('freeDownloads.otherVersions', { title: match.title })}
          >
            {match.candidates.map((o) => (
              <option key={o.key} value={o.key}>
                {[o.title, o.album ?? t(`freeDownloads.sources.${o.collection}`), o.live ? t('freeDownloads.live') : null, details(o)].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
        )}
      </div>
    </li>
  )
}

/** Download progress, then what happened; downloads go on if the dialog is closed. */
function Progress({ folder }: { folder: string }) {
  const d = useFreeDownloads((s) => s.status?.download)
  if (!d) return null
  if (d.running) {
    const pct = d.size ? Math.min(100, Math.round((d.received / d.size) * 100)) : null
    return (
      <>
        <div className="px-6 pb-2 pt-3" data-testid="free-progress" aria-live="polite">
          <p className="text-sm font-semibold">{t('freeDownloads.downloading', { done: Math.min(d.done + 1, d.total), total: d.total })}</p>
          <p className="mt-0.5 truncate text-sm text-muted">{d.title ?? ''}</p>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-fg/10">
            <div className={cn('h-full rounded-full bg-accent transition-[width] duration-200', pct == null && 'w-1/3 animate-pulse')} style={pct != null ? { width: `${pct}%` } : undefined} />
          </div>
          <p className="mt-1.5 text-xs text-subtle">
            {d.size ? `${formatBytes(d.received)} / ${formatBytes(d.size)}` : formatBytes(d.received)} · {t('freeDownloads.background')}
          </p>
        </div>
        <Footer>
          <Button variant="ghost" onClick={() => void window.resonance.freeDownloads.cancel()} data-testid="free-cancel">
            {t('freeDownloads.cancel')}
          </Button>
          <Button variant="primary" onClick={closeFreeDownloads}>
            {t('common.close')}
          </Button>
        </Footer>
      </>
    )
  }
  const ok = d.outcomes.filter((o) => o.ok)
  const bad = d.outcomes.filter((o) => !o.ok)
  return (
    <>
      <div className="scroll-y flex min-h-0 flex-col gap-2 px-6 pb-1 pt-3" data-testid="free-done">
        <p className="flex items-center gap-2 text-base font-semibold">
          {ok.length > 0 && <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />}
          {t('freeDownloads.done', { count: ok.length })}
        </p>
        {ok.length > 0 && <p className="text-sm text-muted">{t('freeDownloads.doneHint', { folder })}</p>}
        {bad.length > 0 && <Failures items={bad} />}
      </div>
      <Footer>
        {ok.length > 0 && (
          <Button variant="ghost" className="mr-auto" onClick={() => void window.resonance.freeDownloads.openFolder()}>
            <FolderOpen className="h-4 w-4" />
            {t('freeDownloads.openFolder')}
          </Button>
        )}
        <Button variant="primary" onClick={closeFreeDownloads} autoFocus data-testid="free-close">
          {t('common.close')}
        </Button>
      </Footer>
    </>
  )
}

function Failures({ items }: { items: FreeDownloadOutcome[] }) {
  return (
    <div>
      <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-subtle">{t('freeDownloads.notDownloaded', { count: items.length })}</p>
      <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto text-sm" data-testid="free-failures">
        {items.map((o) => (
          <li key={`${o.entryId}:${o.key}`} className="flex min-w-0 items-baseline gap-2">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 self-center text-amber-600 dark:text-amber-300" />
            <span className="min-w-0 truncate">{o.title || t('freeDownloads.unknownSong')}</span>
            <span className="shrink-0 text-xs text-subtle">{t(`freeDownloads.errors.${o.error ?? 'failed'}`)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** "CC BY 4.0"; a concert with no licence of its own is shared with the band's permission (D187). */
const licenseText = (c: FreeCandidate): string => c.license ?? t('freeDownloads.bandAllows')

function details(c: FreeCandidate): string {
  return [c.ext.toUpperCase(), c.durationMs ? formatDuration(c.durationMs) : null, c.sizeBytes != null ? formatBytes(c.sizeBytes) : null].filter(Boolean).join(' · ')
}

function Tag({ tone, testId, children }: { tone?: 'ok' | 'warn'; testId?: string; children: ReactNode }) {
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 font-medium ring-1 ring-inset',
        tone === 'ok'
          ? 'text-emerald-700 ring-emerald-600/30 dark:text-emerald-300 dark:ring-emerald-400/30'
          : tone === 'warn'
            ? 'text-amber-700 ring-amber-600/30 dark:text-amber-200 dark:ring-amber-300/30'
            : 'text-muted ring-line'
      )}
      data-testid={testId}
    >
      {children}
    </span>
  )
}

function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1 rounded px-1 font-medium text-fg/80 underline-offset-2 hover:text-fg hover:underline">
      {children}
      <ExternalLink className="h-3 w-3" />
    </button>
  )
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="mt-3 flex items-start gap-2 rounded-lg bg-amber-400/[0.08] px-3 py-2 text-sm text-fg ring-1 ring-inset ring-amber-500/25" role="status">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
      <span>{children}</span>
    </p>
  )
}

function Footer({ children }: { children: ReactNode }) {
  return <div className="flex justify-end gap-2 px-6 pb-5 pt-3">{children}</div>
}
