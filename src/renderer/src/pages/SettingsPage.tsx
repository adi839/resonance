import { FolderPlus, HardDrive, RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import type { OnlineStatus, StorageUsage } from '@shared/online'
import type { Settings, ThemeMode } from '@shared/settings'
import type { AnalysisStatus } from '@shared/analysis'
import { Button, IconButton, Pill, Slider, Switch } from '../components/common/controls'
import { Equalizer } from '../components/settings/Equalizer'
import { OutputDevices } from '../components/settings/OutputDevices'
import type { NormalizationMode } from '@shared/settings'
import { formatBytes, formatRelative } from '../lib/format'
import { fieldClass } from '../components/playlists/PlaylistDialogs'
import { cn } from '../lib/util'
import { useButtons } from '../stores/buttons'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'
import { useUi } from '../stores/ui'
import { ConfirmDialog } from '../components/common/ConfirmDialog'
import { toast } from '../stores/toast'
import { listenNav } from '../stores/listenOnline'
import { followUpdates, useUpdates } from '../stores/updates'
import type { UpdateStatus } from '@shared/updates'

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="border-t border-line py-8 first:border-t-0 first:pt-2">
      <h2 className="text-lg font-bold tracking-tight">{title}</h2>
      {hint && <p className="mt-1 text-sm text-muted">{hint}</p>}
      <div className="mt-5">{children}</div>
    </section>
  )
}

function SwitchRow({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="mt-5 flex items-center justify-between gap-4" aria-disabled={disabled || undefined}>
      <div className={cn('min-w-0 transition-opacity', disabled && 'opacity-50')}>
        <div className="text-sm font-medium">{label}</div>
        {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
      </div>
      <Switch checked={checked} onChange={onChange} label={label} disabled={disabled} />
    </div>
  )
}

/** Background online lookups: covers and Last.fm (main announces progress at most twice a second). */
function useOnlineStatus(): OnlineStatus | null {
  const [status, setStatus] = useState<OnlineStatus | null>(null)
  useEffect(() => {
    let alive = true
    void window.resonance.online.status().then((s) => alive && setStatus(s))
    const off = window.resonance.online.onStatus(setStatus)
    return () => {
      alive = false
      off()
    }
  }, [])
  return status
}

const isLastfmKey = (key: string): boolean => /^[0-9a-f]{32}$/i.test(key)

/** A text setting saved with a button (or Enter), not on every keystroke. */
function SavedField({
  label,
  hint,
  value,
  placeholder,
  disabled,
  testId,
  saveLabel,
  validate,
  onSave,
  children
}: {
  label: string
  hint: ReactNode
  value: string
  placeholder: string
  disabled: boolean
  testId: string
  saveLabel: string
  validate?: (v: string) => string | null
  onSave: (v: string) => void
  children?: ReactNode
}) {
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setDraft(value), [value])
  const dirty = draft.trim() !== value
  return (
    <div className="mt-5" aria-disabled={disabled || undefined}>
      <div className={cn('transition-opacity', disabled && 'opacity-50')}>
        <label htmlFor={testId} className="text-sm font-medium">
          {label}
        </label>
        <div className="mt-0.5 text-xs text-muted">{hint}</div>
      </div>
      <form
        className="mt-2 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          const v = draft.trim()
          const problem = v ? (validate?.(v) ?? null) : null
          setError(problem)
          if (!problem) onSave(v)
        }}
      >
        <input
          id={testId}
          data-testid={testId}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setError(null)
          }}
          placeholder={placeholder}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={!!error || undefined}
          className={cn(fieldClass, 'min-w-0 flex-1 disabled:opacity-50')}
        />
        {dirty && (
          <Button type="submit" disabled={disabled} data-testid={`${testId}-save`}>
            {saveLabel}
          </Button>
        )}
        {!dirty && value && (
          <Button variant="ghost" disabled={disabled} onClick={() => onSave('')}>
            {t('settings.lastfmRemove')}
          </Button>
        )}
      </form>
      {error && (
        <p role="alert" className="mt-1.5 text-xs text-red-400">
          {error}
        </p>
      )}
      {children}
    </div>
  )
}

function coverStatusText(s: OnlineStatus['covers']): string | null {
  if (s.state === 'running' && s.total > 0) return t('settings.coverArtRunning', { done: s.done, total: s.total })
  return s.found > 0 ? t('settings.coverArtFound', { count: s.found }) : null
}

function lastfmStatusText(s: OnlineStatus['lastfm']): string {
  if (s.state === 'invalidKey') return t('settings.lastfmInvalid')
  if (s.state === 'running' && s.total > 0) return t('settings.lastfmRunning', { done: s.done, total: s.total })
  return s.artists > 0 ? t('settings.lastfmDone', { count: s.artists }) : t('settings.lastfmWaiting')
}

/** Listen online's cookies, sign-in and cache (D199): cleared on request; the view starts afresh. */
function ListenDataRow() {
  const [busy, setBusy] = useState(false)
  const clear = async (): Promise<void> => {
    setBusy(true)
    try {
      await window.resonance.listen.clearData()
      listenNav.reload()
      toast(t('settings.listenDataCleared'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mt-5 flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-sm font-medium">{t('settings.listenData')}</div>
        <div className="mt-0.5 text-xs text-muted">{t('settings.listenDataHint')}</div>
      </div>
      <Button variant="ghost" disabled={busy} onClick={() => void clear()} data-testid="listen-clear-data">
        {t('settings.listenDataClear')}
      </Button>
    </div>
  )
}

/** Online features (D46, D49): a master switch, then what each source may do. */
function OnlineSection() {
  const online = useSettings((s) => s.settings?.online)
  const saveLrc = useSettings((s) => s.settings?.lyrics.saveLrcFiles ?? false)
  const update = useSettings((s) => s.update)
  const status = useOnlineStatus()
  if (!online) return null
  const coverText = status && online.enabled && online.coverArt ? coverStatusText(status.covers) : null
  return (
    <Section title={t('settings.online')} hint={t('settings.onlineHint')}>
      <SwitchRow label={t('settings.onlineEnabled')} hint={t('settings.onlineEnabledHint')} checked={online.enabled} onChange={(v) => void update({ online: { enabled: v } })} />
      <SwitchRow
        label={t('settings.onlineLyrics')}
        hint={t('settings.onlineLyricsHint')}
        checked={online.lyrics}
        disabled={!online.enabled}
        onChange={(v) => void update({ online: { lyrics: v } })}
      />
      <SwitchRow
        label={t('settings.saveLrc')}
        hint={t('settings.saveLrcHint')}
        checked={saveLrc}
        disabled={!online.enabled || !online.lyrics}
        onChange={(v) => void update({ lyrics: { saveLrcFiles: v } })}
      />
      <SwitchRow
        label={t('settings.coverArt')}
        hint={t('settings.coverArtHint')}
        checked={online.coverArt}
        disabled={!online.enabled}
        onChange={(v) => void update({ online: { coverArt: v } })}
      />
      {coverText && (
        <p className="mt-1.5 text-xs text-subtle" data-testid="covers-status" aria-live="polite">
          {coverText}
        </p>
      )}
      <SavedField
        label={t('settings.lastfm')}
        hint={
          <>
            {t('settings.lastfmHint')}{' '}
            <a href="https://www.last.fm/api/account/create" target="_blank" rel="noreferrer" className="text-fg underline-offset-2 hover:underline">
              {t('settings.lastfmGetKey')}
            </a>
          </>
        }
        value={online.lastfmApiKey}
        placeholder={t('settings.lastfmPlaceholder')}
        disabled={!online.enabled}
        testId="lastfm-key"
        saveLabel={t('settings.lastfmSave')}
        validate={(v) => (isLastfmKey(v) ? null : t('settings.lastfmBadFormat'))}
        onSave={(v) => void update({ online: { lastfmApiKey: v } })}
      >
        {online.lastfmApiKey && online.enabled && status && (
          <p
            className={cn('mt-1.5 text-xs', status.lastfm.state === 'invalidKey' ? 'text-red-400' : 'text-subtle')}
            data-testid="lastfm-status"
            aria-live="polite"
          >
            {lastfmStatusText(status.lastfm)}
          </p>
        )}
      </SavedField>
      <SavedField
        label={t('settings.contact')}
        hint={t('settings.contactHint')}
        value={online.contactUrl}
        placeholder={t('settings.contactPlaceholder')}
        disabled={!online.enabled}
        testId="contact-url"
        saveLabel={t('settings.contactSave')}
        validate={(v) => (v.length > 200 || /[\r\n();]/.test(v) ? t('settings.contactBad') : null)}
        onSave={(v) => void update({ online: { contactUrl: v } })}
      />
      <SwitchRow
        label={t('settings.freeDownloads')}
        hint={t('settings.freeDownloadsHint')}
        checked={online.freeDownloads}
        disabled={!online.enabled}
        onChange={(v) => void update({ online: { freeDownloads: v } })}
      />
      <DownloadFolderRow custom={online.downloadFolder} disabled={!online.enabled || !online.freeDownloads} />
      <SwitchRow
        label={t('settings.losslessDownloads')}
        hint={t('settings.losslessDownloadsHint')}
        checked={online.losslessDownloads}
        disabled={!online.enabled || !online.freeDownloads}
        onChange={(v) => void update({ online: { losslessDownloads: v } })}
      />
      <SwitchRow
        label={t('settings.listenOnline')}
        hint={t('settings.listenOnlineHint')}
        checked={online.listenOnline}
        disabled={!online.enabled}
        onChange={(v) => void update({ online: { listenOnline: v } })}
      />
      <ListenDataRow />
    </Section>
  )
}

/** Where free downloads go (D192, D194): set only through the folder dialog, which main opens (D191). */
function DownloadFolderRow({ custom, disabled }: { custom: string; disabled: boolean }) {
  const [folder, setFolder] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void window.resonance.freeDownloads.status().then((s) => alive && setFolder(s.folder))
    return () => {
      alive = false
    }
  }, [custom])
  return (
    <div className="mt-5 flex items-center justify-between gap-4" aria-disabled={disabled || undefined}>
      <div className={cn('min-w-0 transition-opacity', disabled && 'opacity-50')}>
        <div className="text-sm font-medium">{t('settings.downloadFolder')}</div>
        <div className="mt-0.5 text-xs text-muted">{t('settings.downloadFolderHint')}</div>
        <div className="mt-1 truncate text-xs text-subtle" title={folder ?? undefined} data-testid="download-folder">
          {folder ?? '…'}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {custom && (
          <Button variant="ghost" disabled={disabled} onClick={() => void window.resonance.freeDownloads.resetFolder().then(setFolder)}>
            {t('settings.downloadFolderReset')}
          </Button>
        )}
        <Button disabled={disabled} onClick={() => void window.resonance.freeDownloads.chooseFolder().then((f) => f && setFolder(f))}>
          {t('settings.downloadFolderChange')}
        </Button>
      </div>
    </div>
  )
}

/** The last button press Resonance got, so a press on the headphones can be checked (D232). */
function LastButton() {
  const last = useButtons((s) => s.last)
  const action = last ? (last.presses > 1 ? t('settings.buttonsPresses', { action: t(`settings.buttonAction.${last.type}`), n: last.presses }) : t(`settings.buttonAction.${last.type}`)) : ''
  return (
    <div className="mt-5" data-testid="last-button">
      <div className="text-sm font-medium">{t('settings.buttonsLast')}</div>
      <div className="mt-0.5 text-xs text-muted" aria-live="polite">
        {last ? t('settings.buttonsLine', { action, via: t(`settings.buttonVia.${last.via}`), time: new Date(last.at).toLocaleTimeString() }) : t('settings.buttonsNone')}
      </div>
    </div>
  )
}

/** Desktop integration (ARCHITECTURE §8): the tray, the media-key fallback, headset buttons and the mini player. */
function DesktopSection({ settings }: { settings: Settings | null }) {
  const update = useSettings((s) => s.update)
  return (
    <Section title={t('settings.desktop')}>
      <SwitchRow
        label={t('settings.closeToTray')}
        hint={t('settings.closeToTrayHint')}
        checked={settings?.ui.closeToTray ?? false}
        onChange={(v) => void update({ ui: { closeToTray: v } })}
      />
      <SwitchRow
        label={t('settings.mediaKeys')}
        hint={t('settings.mediaKeysHint')}
        checked={settings?.ui.globalMediaKeys ?? false}
        onChange={(v) => void update({ ui: { globalMediaKeys: v } })}
      />
      <SwitchRow
        label={t('settings.headsetPresses')}
        hint={t('settings.headsetPressesHint')}
        checked={settings?.ui.headsetPresses ?? false}
        onChange={(v) => void update({ ui: { headsetPresses: v } })}
      />
      <LastButton />
      <div className="mt-5 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium">{t('settings.miniPlayer')}</div>
          <div className="mt-0.5 text-xs text-muted">{t('settings.miniPlayerHint')}</div>
        </div>
        <Button onClick={() => void window.resonance.window.setMini(true)} data-testid="open-mini">
          {t('settings.miniPlayerOpen')}
        </Button>
      </div>
    </Section>
  )
}

/** What the update line says (D213–D218). */
function updateStatusText(s: UpdateStatus, online: boolean): string {
  if (s.state === 'unavailable') return t('updates.unavailable')
  if (s.state === 'ready' && s.version) return t('updates.ready', { version: s.version })
  if (!online) return t('updates.offline')
  switch (s.state) {
    case 'checking':
      return t('updates.checking')
    case 'downloading':
      return t('updates.downloading', { version: s.version ?? '', percent: s.percent ?? 0 })
    case 'upToDate':
      return s.checkedAt ? `${t('updates.upToDate', { version: s.current })} · ${t('updates.checked', { when: formatRelative(s.checkedAt) })}` : t('updates.upToDate', { version: s.current })
    case 'error':
      return t(`updates.${s.error ?? 'failed'}`)
    default:
      return s.checkedAt ? t('updates.lastChecked', { when: formatRelative(s.checkedAt) }) : t('updates.idle')
  }
}

/** Updates from the app's GitHub releases (D213): downloaded in the background, installed when the app closes. */
function UpdatesSection() {
  const online = useSettings((s) => s.settings?.online)
  const update = useSettings((s) => s.update)
  const status = useUpdates((s) => s.status)
  useEffect(() => followUpdates(), [])
  if (!online) return null
  const state = status?.state
  const busy = state === 'checking' || state === 'downloading'
  return (
    <Section title={t('updates.title')} hint={t('updates.hint')}>
      <SwitchRow
        label={t('updates.auto')}
        hint={t('updates.autoHint')}
        checked={online.autoUpdate}
        disabled={!online.enabled || state === 'unavailable'}
        onChange={(v) => void update({ online: { autoUpdate: v } })}
      />
      <div className="mt-5 flex items-center justify-between gap-4">
        <p className={cn('min-w-0 text-sm', state === 'error' && online.enabled ? 'text-red-400' : 'text-muted')} data-testid="update-status" aria-live="polite">
          {status ? updateStatusText(status, online.enabled) : '…'}
        </p>
        <div className="flex shrink-0 items-center gap-2">
          {status && state !== 'unavailable' && (
            <Button variant="ghost" onClick={() => void window.resonance.updates.openNotes()} data-testid="update-notes">
              {t('updates.notes')}
            </Button>
          )}
          {state === 'ready' ? (
            <Button variant="primary" onClick={() => void window.resonance.updates.restart()} data-testid="update-restart-now">
              {t('updates.restart')}
            </Button>
          ) : (
            <Button onClick={() => void window.resonance.updates.check()} disabled={!status || state === 'unavailable' || busy || !online.enabled} data-testid="update-check">
              <RefreshCw className={cn('h-4 w-4', state === 'checking' && 'animate-spin')} />
              {t('updates.check')}
            </Button>
          )}
        </div>
      </div>
      {state === 'downloading' && (
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-fg/[0.08]" aria-hidden>
          <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${status?.percent ?? 0}%` }} />
        </div>
      )}
    </Section>
  )
}

function StorageRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <span className="text-sm font-medium">{label}</span>
      <span className="text-right text-sm text-muted tabular">{value}</span>
    </div>
  )
}

/** Storage (brief: cache size and a cache-clear button). */
function StorageSection() {
  const [usage, setUsage] = useState<StorageUsage | null>(null)
  const [confirm, setConfirm] = useState(false)
  const scanning = useLibrary((s) => s.scan.running)
  const load = useCallback(() => {
    void window.resonance.app.storage().then(setUsage)
  }, [])
  useEffect(load, [load])
  return (
    <Section title={t('settings.storage')} hint={t('settings.storageHint')}>
      <div data-testid="storage" className="divide-y divide-line">
        <StorageRow
          label={t('settings.storageCovers')}
          value={usage ? t('settings.storageCoversDetail', { count: usage.coverImages, size: formatBytes(usage.coverBytes) }) : '…'}
        />
        <StorageRow label={t('settings.storageOnline')} value={usage ? t('settings.storageOnlineDetail', { size: formatBytes(usage.onlineBytes) }) : '…'} />
        <StorageRow label={t('settings.storageDatabase')} value={usage ? formatBytes(usage.databaseBytes) : '…'} />
      </div>
      <div className="mt-5 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium">{t('settings.storageClear')}</div>
          <div className="mt-0.5 text-xs text-muted">{scanning ? t('settings.storageBusy') : t('settings.storageClearHint')}</div>
        </div>
        <Button onClick={() => setConfirm(true)} disabled={scanning} data-testid="clear-cache">
          {t('settings.storageClear')}
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('settings.storageClearTitle')}
        description={t('settings.storageClearBody')}
        confirmLabel={t('settings.storageClear')}
        onConfirm={() => {
          void window.resonance.app.clearCache().then((r) => {
            toast(t('settings.storageCleared', { size: formatBytes(r.freedBytes) }))
            load()
          })
        }}
      />
    </Section>
  )
}

function HistorySection() {
  const paused = useSettings((s) => s.settings?.history.paused ?? false)
  const [confirm, setConfirm] = useState(false)
  return (
    <Section title={t('settings.history')} hint={t('settings.historyHint')}>
      <SwitchRow
        label={t('settings.pauseHistory')}
        hint={t('settings.pauseHistoryHint')}
        checked={paused}
        onChange={(v) => void useSettings.getState().update({ history: { paused: v } })}
      />
      <div className="mt-5 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium">{t('settings.clearHistory')}</div>
          <div className="mt-0.5 text-xs text-muted">{t('settings.clearHistoryHint')}</div>
        </div>
        <Button onClick={() => setConfirm(true)}>{t('settings.clear')}</Button>
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('settings.clearConfirmTitle')}
        description={t('settings.clearConfirmBody')}
        confirmLabel={t('settings.clear')}
        onConfirm={() => {
          void window.resonance.history.clear().then(() => toast(t('settings.cleared')))
        }}
      />
    </Section>
  )
}

const NORMALIZATION: NormalizationMode[] = ['off', 'auto', 'track', 'album']

/** Playback (M7): crossfade, gapless, loudness normalisation, the output devices (D228) and the equalizer. */
function PlaybackSection() {
  const playback = useSettings((st) => st.settings?.playback)
  const update = useSettings((st) => st.update)
  const [xf, setXf] = useState<number | null>(null)
  if (!playback) return null
  const crossfade = xf ?? playback.crossfadeSec
  return (
    <Section title={t('settings.playback')}>
      <div className="flex items-center justify-between gap-6" data-testid="crossfade">
        <div className="min-w-0">
          <div className="text-sm font-medium">{t('settings.crossfade')}</div>
          <div className="mt-0.5 text-xs text-muted">{t('settings.crossfadeHint')}</div>
        </div>
        <div className="flex w-[260px] shrink-0 items-center gap-3">
          <Slider
            label={t('settings.crossfade')}
            value={crossfade}
            max={12}
            step={1}
            onChange={setXf}
            onCommit={(v) => {
              setXf(null)
              void update({ playback: { crossfadeSec: v } })
            }}
          />
          <span className="w-12 shrink-0 text-right text-sm tabular text-muted">{crossfade === 0 ? t('settings.crossfadeOff') : t('settings.crossfadeSec', { n: crossfade })}</span>
        </div>
      </div>
      <SwitchRow label={t('settings.gapless')} hint={t('settings.gaplessHint')} checked={playback.gapless} onChange={(v) => void update({ playback: { gapless: v } })} />
      <div className="mt-5 flex items-center justify-between gap-6">
        <div className="min-w-0">
          <div className="text-sm font-medium">{t('settings.normalization')}</div>
          <div className="mt-0.5 text-xs text-muted">{t(`settings.normalizationHint.${playback.normalization}`)}</div>
        </div>
        <div className="flex shrink-0 gap-1.5" role="group" aria-label={t('settings.normalization')}>
          {NORMALIZATION.map((m) => (
            <Pill key={m} active={playback.normalization === m} onClick={() => void update({ playback: { normalization: m } })}>
              {t(`settings.normalizationMode.${m}`)}
            </Pill>
          ))}
        </div>
      </div>
      <OutputDevices />
      <div className="mt-6">
        <Equalizer />
      </div>
    </Section>
  )
}

/** Live progress of the background analysis (main announces it at most once a second). */
function useAnalysisStatus(): AnalysisStatus | null {
  const [status, setStatus] = useState<AnalysisStatus | null>(null)
  useEffect(() => {
    let alive = true
    void window.resonance.features.status().then((s) => alive && setStatus(s)).catch(() => {})
    const off = window.resonance.features.onProgress((s) => setStatus(s))
    return () => {
      alive = false
      off()
    }
  }, [])
  return status
}

function RecsSection() {
  const s = useSettings((st) => st.settings)
  const update = useSettings((st) => st.update)
  const status = useAnalysisStatus()
  if (!s) return null
  const waiting = status ? status.total - status.analyzed - status.failed : 0
  const line = !status
    ? ''
    : status.total > 0 && waiting <= 0
      ? t('settings.analysisDone', { total: status.analyzed + status.failed })
      : status.paused
        ? `${t('settings.analysisProgress', { done: status.analyzed, total: status.total })} · ${t(`settings.analysisPaused.${status.paused}`)}`
        : `${t('settings.analysisProgress', { done: status.analyzed, total: status.total })}${status.running ? ` · ${t('settings.analysisRunning')}` : ''}`
  return (
    <Section title={t('settings.recs')} hint={t('settings.recsHint')}>
      <SwitchRow label={t('settings.autoplay')} hint={t('settings.autoplayHint')} checked={s.autoplay} onChange={(v) => void update({ autoplay: v })} />
      <SwitchRow label={t('settings.smartShuffle')} hint={t('settings.smartShuffleHint')} checked={s.smartShuffle} onChange={(v) => void update({ smartShuffle: v })} />
      <SwitchRow label={t('settings.analysis')} hint={t('settings.analysisHint')} checked={s.audioAnalysis} onChange={(v) => void update({ audioAnalysis: v })} />
      {status && status.total > 0 && (
        <div className="mt-3" data-testid="analysis-status">
          <div className="h-1 overflow-hidden rounded-full bg-fg/10">
            <div className="h-full rounded-full bg-accent transition-[width] duration-700" style={{ width: `${Math.round(((status.analyzed + status.failed) / status.total) * 100)}%` }} />
          </div>
          <div className="mt-1.5 text-xs text-muted tabular">{line}</div>
        </div>
      )}
    </Section>
  )
}

export function SettingsPage() {
  const settings = useSettings((s) => s.settings)
  const update = useSettings((s) => s.update)
  const folders = useLibrary((s) => s.folders)
  const scanning = useLibrary((s) => s.scan.running)
  const [version, setVersion] = useState('')

  useEffect(() => {
    void window.resonance.app.version().then(setVersion)
  }, [])

  const addFolder = async (): Promise<void> => {
    const list = await window.resonance.folders.add()
    useLibrary.getState().setFolders(list)
  }
  const removeFolder = async (id: number): Promise<void> => {
    const list = await window.resonance.folders.remove(id)
    useLibrary.getState().setFolders(list)
    void useLibrary.getState().load()
  }

  const themes: { id: ThemeMode; label: string }[] = [
    { id: 'dark', label: t('settings.themeDark') },
    { id: 'light', label: t('settings.themeLight') },
    { id: 'system', label: t('settings.themeSystem') }
  ]

  return (
    <div className="mx-auto max-w-[860px] px-8 pb-16 pt-8">
      <h1 className="mb-6 text-[32px] font-black tracking-[-0.03em]">{t('settings.title')}</h1>

      <Section title={t('settings.folders')} hint={t('settings.foldersHint')}>
        <ul className="flex flex-col gap-1">
          {folders.map((f) => (
            <li key={f.id} className="group flex items-center gap-4 rounded-lg p-3 hover:bg-fg/[0.04]">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-fg/[0.06] text-accent">
                <HardDrive className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{f.path}</span>
                <span className="block text-xs text-muted">
                  {t('settings.trackCount', { count: f.trackCount })} •{' '}
                  {f.lastScanAt ? t('settings.lastScan', { when: formatRelative(f.lastScanAt) }) : t('settings.neverScanned')}
                </span>
              </span>
              <IconButton label={`${t('settings.removeFolder')} ${f.path}`} size="sm" onClick={() => void removeFolder(f.id)} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100">
                <Trash2 className="h-4 w-4" />
              </IconButton>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button variant="primary" onClick={() => void addFolder()}>
            <FolderPlus className="h-4 w-4" />
            {t('settings.addFolder')}
          </Button>
          <Button onClick={() => void window.resonance.library.rescan(false)} disabled={scanning || folders.length === 0}>
            <RefreshCw className={`h-4 w-4 ${scanning ? 'animate-spin' : ''}`} />
            {t('settings.rescan')}
          </Button>
          <Button variant="ghost" onClick={() => void window.resonance.library.rescan(true)} disabled={scanning || folders.length === 0}>
            {t('settings.fullRescan')}
          </Button>
        </div>
      </Section>

      <Section title={t('settings.appearance')}>
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium">{t('settings.theme')}</span>
          <div className="flex gap-2">
            {themes.map((x) => (
              <Pill key={x.id} active={settings?.theme === x.id} onClick={() => void update({ theme: x.id })}>
                {x.label}
              </Pill>
            ))}
          </div>
        </div>
        <SwitchRow
          label={t('settings.dynamicColor')}
          hint={t('settings.dynamicColorHint')}
          checked={settings?.ui.dynamicColor ?? true}
          onChange={(v) => void update({ ui: { dynamicColor: v } })}
        />
        <SwitchRow
          label={t('settings.visualizer')}
          hint={t('settings.visualizerHint')}
          checked={settings?.ui.visualizer ?? true}
          onChange={(v) => void update({ ui: { visualizer: v } })}
        />
        <div className="mt-5 flex items-center justify-between gap-4">
          <span className="text-sm font-medium">{t('shortcuts.title')}</span>
          <Button onClick={() => useUi.getState().setShortcuts(true)}>{t('shortcuts.show')}</Button>
        </div>
      </Section>

      <PlaybackSection />

      <RecsSection />

      <OnlineSection />

      <DesktopSection settings={settings} />

      <HistorySection />

      <StorageSection />

      <UpdatesSection />

      <Section title={t('settings.about')}>
        <p className="text-sm text-muted">
          {t('app.name')} — {t('app.tagline')}
        </p>
        <p className="mt-1 text-sm text-subtle">{t('settings.version', { version })}</p>
        <p className="mt-3 text-xs text-subtle">{t('onboarding.privacy')}</p>
      </Section>
    </div>
  )
}
