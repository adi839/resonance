import { Search, X } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useRef } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { normalize } from '@shared/core/normalize'
import { t } from '@shared/i18n'
import type { AlbumRow, ArtistRow, TrackRow } from '@shared/types'
import { AlbumCard, albumContext, ArtistCard, artistContext, Shelf } from '../components/cards/Cards'
import { PlayButton } from '../components/common/controls'
import { Cover } from '../components/Cover'
import { TrackList } from '../components/tracks/TrackList'
import { genreColor } from '../lib/genreColor'
import { useLibrary } from '../stores/library'
import { usePlayer } from '../stores/player'
import { EmptyState } from './common'

/**
 * M1 search: in-memory, diacritic-insensitive, all-tokens-must-match, ranked by where the match lands.
 * M3 replaces this with the FTS5 + trigram search in the main process.
 */
interface Indexed<T> {
  item: T
  primary: string
  secondary: string
}

function score(primary: string, secondary: string, tokens: string[], whole: string): number {
  for (const tok of tokens) if (!primary.includes(tok) && !secondary.includes(tok)) return -1
  let s = 0
  if (primary === whole) s += 100
  else if (primary.startsWith(whole)) s += 60
  else if (primary.includes(' ' + whole)) s += 40
  else if (primary.includes(whole)) s += 25
  for (const tok of tokens) {
    if (primary.startsWith(tok) || primary.includes(' ' + tok)) s += 8
    else if (primary.includes(tok)) s += 4
    else s += 1
  }
  return s - primary.length * 0.02
}

function rank<T>(list: Indexed<T>[], tokens: string[], whole: string, limit: number): { item: T; s: number }[] {
  const out: { item: T; s: number }[] = []
  for (const e of list) {
    const s = score(e.primary, e.secondary, tokens, whole)
    if (s >= 0) out.push({ item: e.item, s })
  }
  out.sort((a, b) => b.s - a.s)
  return out.slice(0, limit)
}

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const deferred = useDeferredValue(q)
  const inputRef = useRef<HTMLInputElement>(null)
  const tracks = useLibrary((s) => s.tracks)
  const albums = useLibrary((s) => s.albums)
  const artists = useLibrary((s) => s.artists)
  const genres = useLibrary((s) => s.genres)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const index = useMemo(
    () => ({
      tracks: tracks.map<Indexed<TrackRow>>((x) => ({ item: x, primary: normalize(x.title), secondary: normalize(`${x.artist} ${x.album ?? ''}`) })),
      albums: albums.map<Indexed<AlbumRow>>((x) => ({ item: x, primary: normalize(x.title), secondary: normalize(x.artist ?? '') })),
      artists: artists.map<Indexed<ArtistRow>>((x) => ({ item: x, primary: normalize(x.name), secondary: '' }))
    }),
    [tracks, albums, artists]
  )

  const results = useMemo(() => {
    const whole = normalize(deferred)
    if (!whole) return null
    const tokens = whole.split(' ').filter(Boolean)
    const r = {
      tracks: rank(index.tracks, tokens, whole, 50),
      albums: rank(index.albums, tokens, whole, 16),
      artists: rank(index.artists, tokens, whole, 16)
    }
    const best = [
      r.artists[0] && { kind: 'artist' as const, s: r.artists[0].s + 5, item: r.artists[0].item },
      r.albums[0] && { kind: 'album' as const, s: r.albums[0].s + 2, item: r.albums[0].item },
      r.tracks[0] && { kind: 'track' as const, s: r.tracks[0].s, item: r.tracks[0].item }
    ]
      .filter(Boolean)
      .sort((a, b) => b!.s - a!.s)[0]
    return { ...r, top: best ?? null }
  }, [deferred, index])

  const setQ = (v: string): void => setParams(v ? { q: v } : {}, { replace: true })

  return (
    <div className="pb-12">
      <div className="sticky top-0 z-20 bg-elevated/90 px-8 pb-4 pt-6 backdrop-blur-md">
        <label className="relative flex h-12 max-w-[560px] items-center rounded-full bg-fg/[0.08] ring-1 ring-inset ring-line focus-within:bg-fg/[0.11] focus-within:ring-2 focus-within:ring-fg/40">
          <Search className="ml-4 h-5 w-5 shrink-0 text-muted" aria-hidden />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQ('')
            }}
            placeholder={t('search.placeholder')}
            aria-label={t('nav.search')}
            spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent px-3 text-[15px] text-fg outline-none placeholder:text-subtle"
          />
          {q && (
            <button type="button" aria-label={t('search.clear')} onClick={() => setQ('')} className="mr-2 flex h-8 w-8 items-center justify-center rounded-full text-muted hover:text-fg">
              <X className="h-5 w-5" />
            </button>
          )}
        </label>
      </div>

      {!results ? (
        <section className="px-8 pt-2">
          <h2 className="mb-4 text-[22px] font-bold tracking-tight">{t('search.genres')}</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-4">
            {genres.map((g) => (
              <Link
                key={g.id}
                to={`/genre/${g.id}`}
                className="relative h-24 overflow-hidden rounded-xl p-4 transition-transform duration-200 hover:scale-[1.02]"
                style={{ background: `linear-gradient(135deg, ${genreColor(g.name)}, color-mix(in oklab, ${genreColor(g.name)} 45%, black))` }}
              >
                <span className="text-lg font-bold text-white drop-shadow">{g.name}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : !results.top ? (
        <EmptyState icon={<Search className="h-9 w-9" />} title={t('search.noMatches', { q: deferred })}>
          <p className="text-sm text-muted">{t('search.noMatchesHint')}</p>
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-8">
          <div className="grid gap-6 px-8 xl:grid-cols-[minmax(320px,2fr)_3fr]">
            <section>
              <h2 className="mb-3 text-[22px] font-bold tracking-tight">{t('search.topResult')}</h2>
              <TopResult top={results.top} />
            </section>
            {results.tracks.length > 0 && (
              <section className="min-w-0">
                <h2 className="mb-1 text-[22px] font-bold tracking-tight">{t('search.songs')}</h2>
                <div className="-mx-4 md:-mx-6">
                  <TrackList
                    tracks={results.tracks.slice(0, 4).map((x) => x.item)}
                    variant="compact"
                    context={{ type: 'search', id: `q:${deferred}`, name: deferred }}
                  />
                </div>
              </section>
            )}
          </div>
          <Shelf title={t('search.artists')} items={results.artists.map((x) => x.item)} getKey={(a) => a.id} render={(a) => <ArtistCard artist={a} />} />
          <Shelf title={t('search.albums')} items={results.albums.map((x) => x.item)} getKey={(a) => a.id} render={(a) => <AlbumCard album={a} />} />
          {results.tracks.length > 4 && (
            <section>
              <h2 className="px-8 pb-1 text-[22px] font-bold tracking-tight">{t('library.allSongs')}</h2>
              <TrackList tracks={results.tracks.map((x) => x.item)} variant="compact" context={{ type: 'search', id: `q:${deferred}:all`, name: deferred }} />
            </section>
          )}
        </div>
      )}
    </div>
  )
}

type Top = { kind: 'artist'; item: ArtistRow } | { kind: 'album'; item: AlbumRow } | { kind: 'track'; item: TrackRow }

function TopResult({ top }: { top: Top }) {
  const navigate = useNavigate()
  const isPlaying = usePlayer((s) => s.isPlaying)
  const ctx = usePlayer((s) => s.context)
  const currentId = usePlayer((s) => s.currentId)

  let to: string
  let title: string
  let kind: string
  let art: React.ReactNode
  let active = false
  let play: () => void
  if (top.kind === 'artist') {
    const a = top.item
    to = `/artist/${a.id}`
    title = a.name
    kind = t('kinds.artist')
    art = <Cover hash={a.coverHash} size={256} seed={a.name} kind="artist" rounded="full" className="h-24 w-24 shadow-card" />
    active = ctx?.type === 'artist' && ctx.id === String(a.id)
    play = () => usePlayer.getState().playContext(artistContext(a), 0)
  } else if (top.kind === 'album') {
    const a = top.item
    to = `/album/${a.id}`
    title = a.title
    kind = `${t('kinds.album')} • ${a.artist ?? t('library.unknownArtist')}`
    art = <Cover hash={a.coverHash} size={256} seed={a.title} className="h-24 w-24 shadow-card" />
    active = ctx?.type === 'album' && ctx.id === String(a.id)
    play = () => usePlayer.getState().playContext(albumContext(a), 0)
  } else {
    const tr = top.item
    to = tr.albumId != null ? `/album/${tr.albumId}` : '/library/songs'
    title = tr.title
    kind = `${t('columns.title')} • ${tr.artist}`
    art = <Cover hash={tr.coverHash} size={256} seed={tr.album ?? tr.title} className="h-24 w-24 shadow-card" />
    active = currentId === tr.id
    play = () => usePlayer.getState().playContext({ type: 'search', id: `top:${tr.id}`, name: tr.title, trackIds: [tr.id] }, 0)
  }

  return (
    <div
      role="link"
      tabIndex={0}
      onClick={() => navigate(to)}
      onKeyDown={(e) => e.key === 'Enter' && navigate(to)}
      className="group relative flex h-[220px] flex-col justify-between rounded-xl bg-fg/[0.05] p-5 outline-none transition-colors hover:bg-fg/[0.09] focus-visible:ring-1 focus-visible:ring-accent/60"
    >
      {art}
      <div className="min-w-0">
        <div className="truncate text-[30px] font-black tracking-[-0.03em]">{title}</div>
        <div className="mt-1 truncate text-sm text-muted">{kind}</div>
      </div>
      <div className={`absolute bottom-5 right-5 transition-all duration-200 ${active && isPlaying ? 'opacity-100' : 'translate-y-2 opacity-0 group-hover:translate-y-0 group-hover:opacity-100'}`}>
        <PlayButton
          playing={active && isPlaying}
          label={t('player.playAlbum', { name: title })}
          onClick={() => (active ? usePlayer.getState().toggle() : play())}
        />
      </div>
    </div>
  )
}
