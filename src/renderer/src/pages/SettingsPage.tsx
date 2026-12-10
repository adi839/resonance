import { FolderPlus, HardDrive, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import type { ThemeMode } from '@shared/settings'
import { Button, IconButton, Pill, Switch } from '../components/common/controls'
import { formatRelative } from '../lib/format'
import { cn } from '../lib/util'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'
import { useUi } from '../stores/ui'
import { ConfirmDialog } from '../components/common/ConfirmDialog'
import { toast } from '../stores/toast'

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

/** Online features (D46, D49): a master switch, then what each source may do. */
function OnlineSection() {
  const online = useSettings((s) => s.settings?.online)
  const saveLrc = useSettings((s) => s.settings?.lyrics.saveLrcFiles ?? false)
  const update = useSettings((s) => s.update)
  if (!online) return null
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

      <OnlineSection />

      <HistorySection />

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
