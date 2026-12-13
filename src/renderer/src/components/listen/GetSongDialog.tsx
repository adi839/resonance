import { CheckCircle2, Download, ListPlus } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { t } from '@shared/i18n'
import { STORES, type AddMissingResult, type MissingSong } from '@shared/playlists'
import { closeGetSong, lastGetSongPlaylist, rememberGetSongPlaylist, useGetSong, type GetSongRequest } from '../../stores/getSong'
import { openFreeDownloads } from '../../stores/freeDownloads'
import { usePlaylists } from '../../stores/playlists'
import { useSettings } from '../../stores/settings'
import { toast } from '../../stores/toast'
import { Button } from '../common/controls'
import { DialogFrame, fieldClass } from '../playlists/PlaylistDialogs'

/** the select's value for "a new playlist" */
const NEW = 'new'
const labelClass = 'text-xs font-semibold uppercase tracking-wider text-subtle'

/**
 * Get this song (D219–D221): a song heard in Listen online goes into a playlist as a song you don't have yet
 * (it fills in when its file is in the library), then on to a free, legal download (D186) or a store (D77).
 * Resonance never downloads from YouTube Music or Spotify.
 */
export function GetSongDialog() {
  const request = useGetSong((s) => s.request)
  return (
    <DialogFrame
      open={request != null}
      onOpenChange={(open) => !open && closeGetSong()}
      title={t('getSong.title')}
      description={t('getSong.intro')}
      width={520}
      testId="get-song"
    >
      {request && <GetSong key={request.key} request={request} />}
    </DialogFrame>
  )
}

interface Added extends AddMissingResult {
  playlistId: number
  name: string
  song: MissingSong
}

function GetSong({ request }: { request: GetSongRequest }) {
  const all = usePlaylists((s) => s.list)
  const manual = useMemo(() => all.filter((p) => p.kind === 'manual'), [all])
  const defaultName = t('getSong.playlistName')
  const existing = manual.find((p) => p.name.trim().toLowerCase() === defaultName.toLowerCase())
  const [title, setTitle] = useState(request.song.title)
  const [artist, setArtist] = useState(request.song.artist)
  // the playlist used last time, else "Songs to get" (made on the first Add)
  const [target, setTarget] = useState<string>(() => {
    const last = lastGetSongPlaylist()
    if (last != null && manual.some((p) => p.id === last)) return String(last)
    return existing ? String(existing.id) : NEW
  })
  const [busy, setBusy] = useState(false)
  const [added, setAdded] = useState<Added | null>(null)

  const add = async (): Promise<void> => {
    const song: MissingSong = {
      title: title.trim(),
      artist: artist.trim(),
      // the album belongs to the song the panel played, not to one typed over it
      album: title === request.song.title && artist === request.song.artist ? request.song.album : null
    }
    if (!song.title || !song.artist || busy) return
    setBusy(true)
    try {
      let id = Number(target)
      let name = manual.find((p) => p.id === id)?.name ?? ''
      if (target === NEW) {
        const p = await window.resonance.playlists.create({ name: defaultName })
        id = p.id
        name = p.name
      }
      const r = await window.resonance.playlists.addMissing(id, song)
      if (!r) throw new Error('no such playlist')
      rememberGetSongPlaylist(id)
      setAdded({ ...r, playlistId: id, name, song })
    } catch {
      toast(t('getSong.addFailed'))
    } finally {
      setBusy(false)
    }
  }

  if (added) return <Result added={added} />

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void add()
      }}
    >
      <div className="flex flex-col gap-4 px-6 py-3">
        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>{t('getSong.songTitle')}</span>
          <input className={fieldClass} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus={!title} data-testid="get-song-title" />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>{t('getSong.artist')}</span>
          <input
            className={fieldClass}
            value={artist}
            maxLength={200}
            onChange={(e) => setArtist(e.target.value)}
            autoFocus={!!title && !artist}
            data-testid="get-song-artist"
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>{t('getSong.playlist')}</span>
          <select className={fieldClass} value={target} onChange={(e) => setTarget(e.target.value)} data-testid="get-song-playlist">
            {!existing && <option value={NEW}>{t('getSong.newPlaylist', { name: defaultName })}</option>}
            {manual.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs text-subtle" data-testid="get-song-from">
          {t(request.from === 'panel' ? 'getSong.fromPanel' : request.from === 'ad' ? 'getSong.adPlaying' : 'getSong.typeIt')}
        </p>
      </div>
      <Footer>
        <Button variant="ghost" onClick={closeGetSong}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !title.trim() || !artist.trim()} data-testid="get-song-add">
          <ListPlus className="h-4 w-4" />
          {t('getSong.add')}
        </Button>
      </Footer>
    </form>
  )
}

/** After Add: the song is in the playlist; if the library doesn't have it, where to get it. */
function Result({ added }: { added: Added }) {
  const navigate = useNavigate()
  const freeOn = useSettings((s) => !!s.settings && s.settings.online.enabled && s.settings.online.freeDownloads)
  const have = added.trackId != null
  const query = `${added.song.artist} ${added.song.title}`
  const headline = have ? t('getSong.have') : t(added.added ? 'getSong.added' : 'getSong.addedAlready', { title: added.song.title, name: added.name })
  const detail = have ? t(added.added ? 'getSong.haveIn' : 'getSong.haveAlready', { name: added.name }) : t('getSong.addedHint')

  return (
    <>
      <div className="flex flex-col gap-5 px-6 pb-2 pt-3" data-testid="get-song-added" data-have={have}>
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden />
          <div className="min-w-0">
            <p className="font-semibold" data-testid="get-song-result">
              {headline}
            </p>
            <p className="mt-0.5 text-sm text-muted">{detail}</p>
          </div>
        </div>
        {!have && (
          <>
            {freeOn ? (
              <div>
                <Button
                  variant="primary"
                  onClick={() => {
                    closeGetSong()
                    openFreeDownloads([added.entryId], added.name)
                  }}
                  data-testid="get-song-free"
                >
                  <Download className="h-4 w-4" />
                  {t('getSong.free')}
                </Button>
                <p className="mt-2 text-xs text-subtle">{t('getSong.freeHint')}</p>
              </div>
            ) : (
              <p className="text-sm text-muted" data-testid="get-song-free-off">
                {t('getSong.freeOff')}
              </p>
            )}
            <div>
              <p className={labelClass}>{t('getSong.buy')}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {STORES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void window.resonance.app.openStore(s, query)}
                    className="rounded-full bg-fg/[0.07] px-3.5 py-1.5 text-sm font-medium transition-colors hover:bg-fg/[0.12]"
                    data-testid={`get-song-store-${s}`}
                  >
                    {t(`playlists.stores.${s}`)}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
      <Footer>
        <Button
          variant="ghost"
          onClick={() => {
            closeGetSong()
            navigate(`/playlist/${added.playlistId}`)
          }}
          data-testid="get-song-open"
        >
          {t('getSong.goTo')}
        </Button>
        <Button onClick={closeGetSong} data-testid="get-song-done">
          {t('getSong.done')}
        </Button>
      </Footer>
    </>
  )
}

function Footer({ children }: { children: ReactNode }) {
  return <div className="flex justify-end gap-2 px-6 pb-5 pt-3">{children}</div>
}
