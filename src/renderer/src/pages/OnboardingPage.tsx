import { ArrowRight, FolderPlus, HardDrive, ShieldCheck, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { t } from '@shared/i18n'
import { Button, IconButton } from '../components/common/controls'
import { Logo } from '../components/layout/Logo'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'

/** First run: pick music folders. Scanning starts in the background as soon as a folder is added. */
export function OnboardingPage() {
  const folders = useLibrary((s) => s.folders)
  const scan = useLibrary((s) => s.scan)
  const update = useSettings((s) => s.update)

  const add = async (): Promise<void> => {
    const list = await window.resonance.folders.add()
    useLibrary.getState().setFolders(list)
  }
  const remove = async (id: number): Promise<void> => {
    const list = await window.resonance.folders.remove(id)
    useLibrary.getState().setFolders(list)
  }

  return (
    <div className="drag relative flex h-full items-center justify-center overflow-hidden">
      <div
        className="pointer-events-none absolute -left-40 -top-40 h-[620px] w-[620px] rounded-full opacity-40 blur-[120px]"
        style={{ background: 'radial-gradient(circle, #7c3aed, transparent 65%)' }}
        aria-hidden
      />
      <div
        className="pointer-events-none absolute -bottom-48 -right-40 h-[560px] w-[560px] rounded-full opacity-30 blur-[120px]"
        style={{ background: 'radial-gradient(circle, #db2777, transparent 65%)' }}
        aria-hidden
      />
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
        className="no-drag relative w-full max-w-[560px] px-8"
      >
        <Logo className="h-14 w-14" />
        <h1 className="mt-6 text-[40px] font-black leading-tight tracking-[-0.035em]">{t('onboarding.title')}</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted">{t('onboarding.subtitle')}</p>

        <div className="mt-8 rounded-2xl bg-elevated/80 p-2 ring-1 ring-line backdrop-blur">
          <AnimatePresence initial={false}>
            {folders.map((f) => (
              <motion.div
                key={f.id}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden"
              >
                <div className="flex items-center gap-3 rounded-xl p-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
                    <HardDrive className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{f.path}</span>
                    <span className="block text-xs text-muted tabular">{t('settings.trackCount', { count: f.trackCount })}</span>
                  </span>
                  <IconButton label={t('onboarding.remove', { name: f.path })} size="sm" onClick={() => void remove(f.id)}>
                    <X className="h-4 w-4" />
                  </IconButton>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
          <button
            type="button"
            onClick={() => void add()}
            className="flex w-full items-center gap-3 rounded-xl p-3 text-left text-sm font-semibold text-fg transition-colors hover:bg-fg/[0.06]"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-dashed border-fg/25 text-muted">
              <FolderPlus className="h-5 w-5" />
            </span>
            {folders.length ? t('onboarding.addAnother') : t('onboarding.addFolder')}
          </button>
        </div>

        <p className="mt-3 px-1 text-xs text-subtle">{t('onboarding.formats')}</p>

        <div className="mt-8 flex items-center justify-between gap-4">
          <span className="flex items-center gap-2 text-xs text-muted">
            <ShieldCheck className="h-4 w-4 shrink-0 text-accent" />
            {t('onboarding.privacy')}
          </span>
          <Button variant="primary" disabled={folders.length === 0} onClick={() => void update({ onboarded: true })} className="shrink-0">
            {t('onboarding.start')}
            <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
        {scan.running && (
          <p className="mt-4 text-xs text-muted tabular" role="status">
            {scan.phase === 'parsing' ? t('library.scanProgress', { done: scan.done, total: scan.total }) : t('library.scanWalking')}
          </p>
        )}
      </motion.div>
    </div>
  )
}
