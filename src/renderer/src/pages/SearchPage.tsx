import { Globe, Search, X } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { t } from '@shared/i18n'
import { normalize } from '@shared/core/normalize'
import type { AlbumRow, ArtistRow, GenreRow, SearchResults, TrackRow } from '@shared/types'
import { AlbumCard, albumContext, ArtistCard, artistContext, PlaylistCard, Shelf } from '../components/cards/Cards'
import { usePlaylists } from '../stores/playlists'
import { Button, keepFocus, PlayButton } from '../components/common/controls'
import { Cover } from '../components/Cover'
import { TrackList } from '../components/tracks/TrackList'
import { genreColor } from '../lib/genreColor'
import { cn } from '../lib/util'
import { useLibrary } from '../stores/library'
import { usePlayer } from '../stores/player'
import { openListen, useListenOn, useListenService } from '../stores/listenOnline'
import { EmptyState, SearchSkeleton } from './common'

/**
 * Search runs in main (FTS5 words/prefixes + trigram typo fallback + fuzzy re-rank, src/main/services/search.ts)
 * and returns ids; rows come from the library store. Stale answers (an older query, an older library) are dropped.
 */
function useSearch(q: string): { results: SearchResults | null; pending: boolean } {
  const version = useLibrary((s) => s.version)
  const [state, setState] = useState<{ key: string; results: SearchResults | null }>({ key: '', results: null })
  const key = `${version}\u0000${q}`
  useEffect(() => {
    if (!q.trim()) return
    let live = true
    window.resonance.search
      .query(q)
      .then((results) => live && setState({ key, results }))
      .catch(() => live && setState({ key, results: null }))
    return () => {
      live = false
    }
  }, [key, q])
  if (!q.trim()) return { results: null, pending: false }
  // keep showing the previous answer while the next one is on its way (no flash of "no results")
  return { results: state.results, pending: state.key !== key }
}

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const deferred = useDeferredValue(q)
  const inputRef = useRef<HTMLInputElement>(null)
  const genres = useLibrary((s) => s.genres)
  const trackById = useLibrary((s) => s.trackById)
  const albumById = useLibrary((s) => s.albumById)
  const artistById = useLibrary((s) => s.artistById)
  const genreById = useLibrary((s) => s.genreById)
  const { results: raw, pending } = useSearch(deferred.slice(0, 200))
  const playlists = usePlaylists((s) => s.list)
  // playlists are few: matched here by name and description, every word must appear
  const playlistHits = useMemo(() => {
    const words = normalize(deferred).split(' ').filter(Boolean)
    if (!words.length) return []
    return playlists.filter((p) => {
      const text = normalize(`${p.name} ${p.description ?? ''}`)
      return words.every((w) => text.includes(w))
    })
  }, [playlists, deferred])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const results = useMemo(() => {
    if (!raw) return null
    const pick = <T,>(hits: { id: number }[], map: Map<number, T>): T[] => hits.map((h) => map.get(h.id)).filter((x): x is T => x != null)
    const tracks = pick(raw.tracks, trackById)
    const albums = pick(raw.albums, albumById)
    const artists = pick(raw.artists, artistById)
    const genreHits = pick(raw.genres, genreById)
    let top: Top | null = null
    const h = raw.top
    if (h?.kind === 'artist' && artistById.get(h.id)) top = { kind: 'artist', item: artistById.get(h.id)! }
    else if (h?.kind === 'album' && albumById.get(h.id)) top = { kind: 'album', item: albumById.get(h.id)! }
    else if (h?.kind === 'track' && trackById.get(h.id)) top = { kind: 'track', item: trackById.get(h.id)! }
    else if (h?.kind === 'genre' && genreById.get(h.id)) top = { kind: 'genre', item: genreById.get(h.id)! }
    top ??= artists[0] ? { kind: 'artist', item: artists[0] } : albums[0] ? { kind: 'album', item: albums[0] } : tracks[0] ? { kind: 'track', item: tracks[0] } : null
    const lyrics = raw.lyrics.flatMap((h) => {
      const track = trackById.get(h.id)
      return track ? [{ track, line: h.line }] : []
    })
    return { query: raw.query, tracks, albums, artists, genres: genreHits, top, lyrics }
  }, [raw, trackById, albumById, artistById, genreById])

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
        <SearchOnline query={q} />
      </div>

      {!deferred.trim() ? (
        <section className="px-8 pt-2">
          <h2 className="mb-4 text-[22px] font-bold tracking-tight">{t('search.genres')}</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-4">
            {genres.map((g) => (
              <GenreTile key={g.id} genre={g} />
            ))}
          </div>
        </section>
      ) : !results ? (
        pending ? <SearchSkeleton /> : <div className="px-8 pt-2 text-sm text-muted">{t('search.noMatchesHint')}</div>
      ) : !results.top && results.lyrics.length === 0 && playlistHits.length === 0 ? (
        <EmptyState icon={<Search className="h-9 w-9" />} title={t('search.noMatches', { q: results.query })}>
          <p className="text-sm text-muted">{t('search.noMatchesHint')}</p>
          <SearchOnlineButton query={results.query} />
        </EmptyState>
      ) : (
        <div className={`flex flex-col gap-8 transition-opacity duration-150 ${pending ? 'opacity-70 delay-150' : 'delay-0'}`} data-testid="search-results">
          {results.top && (
          <div className="grid gap-6 px-8 @[900px]:grid-cols-[minmax(320px,2fr)_3fr]">
            <section>
              <h2 className="mb-3 text-[22px] font-bold tracking-tight">{t('search.topResult')}</h2>
              <TopResult top={results.top} />
            </section>
            {results.tracks.length > 0 && (
              <section className="min-w-0">
                <h2 className="mb-1 text-[22px] font-bold tracking-tight">{t('search.songs')}</h2>
                <div className="-mx-4 md:-mx-6">
                  <TrackList
                    tracks={results.tracks.slice(0, 4)}
                    variant="compact"
                    context={{ type: 'search', id: `q:${results.query}`, name: results.query }}
                  />
                </div>
              </section>
            )}
          </div>
          )}
          <Shelf title={t('search.artists')} items={results.artists} getKey={(a) => a.id} render={(a) => <ArtistCard artist={a} />} />
          <Shelf title={t('search.albums')} items={results.albums} getKey={(a) => a.id} render={(a) => <AlbumCard album={a} />} />
          <Shelf title={t('playlists.title')} items={playlistHits} getKey={(p) => p.id} render={(p) => <PlaylistCard playlist={p} />} />
          {results.genres.length > 0 && (
            <section className="px-8">
              <h2 className="mb-3 text-[22px] font-bold tracking-tight">{t('search.genres')}</h2>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-4">
                {results.genres.map((g) => (
                  <GenreTile key={g.id} genre={g} />
                ))}
              </div>
            </section>
          )}
          {results.lyrics.length > 0 && <LyricsHits hits={results.lyrics} query={results.query} />}
          {results.tracks.length > 4 && (
            <section>
              <h2 className="px-8 pb-1 text-[22px] font-bold tracking-tight">{t('library.allSongs')}</h2>
              <TrackList tracks={results.tracks} variant="compact" context={{ type: 'search', id: `q:${results.query}:all`, name: results.query }} />
            </section>
          )}
        </div>
      )}
    </div>
  )
}

/** Listen online (D196, D204): the same words on the chosen service, in its panel, for songs that aren't in the library. */
function SearchOnline({ query }: { query: string }) {
  const on = useListenOn()
  const service = useListenService()
  const words = query.trim()
  if (!on || !words) return null
  return (
    <button
      type="button"
      onClick={() => openListen(words)}
      className="mt-3 inline-flex max-w-[560px] items-center gap-2 rounded-full px-1 text-sm font-medium text-muted transition-colors hover:text-fg"
      data-testid="search-online"
    >
      <Globe className="h-4 w-4 shrink-0" aria-hidden />
      <span className="truncate">{t('listen.searchFor', { q: words, service: t(`listen.services.${service}`) })}</span>
    </button>
  )
}

/** Nothing in the library: a plain button to look online instead. */
function SearchOnlineButton({ query }: { query: string }) {
  const on = useListenOn()
  if (!on || !query.trim()) return null
  return (
    <Button onClick={() => openListen(query)} data-testid="search-online-empty">
      <Globe className="h-4 w-4" aria-hidden />
      {t('listen.searchOnline')}
    </Button>
  )
}

type Top =
  | { kind: 'artist'; item: ArtistRow }
  | { kind: 'album'; item: AlbumRow }
  | { kind: 'track'; item: TrackRow }
  | { kind: 'genre'; item: GenreRow }

/** Songs found through their stored lyrics, each with the line that matched (M5). */
function LyricsHits({ hits, query }: { hits: { track: TrackRow; line: string }[]; query: string }) {
  const currentId = usePlayer((s) => s.currentId)
  const words = normalize(query).split(' ').filter(Boolean)
  const play = (i: number): void =>
    usePlayer.getState().playContext({ type: 'search', id: `q:${query}:lyrics`, name: query, trackIds: hits.map((h) => h.track.id) }, i)
  return (
    <section className="px-8" data-testid="search-lyrics">
      <h2 className="mb-2 text-[22px] font-bold tracking-tight">{t('search.fromLyrics')}</h2>
      <ul className="-mx-3 grid gap-x-4 @[900px]:grid-cols-2">
        {hits.map(({ track, line }, i) => (
          <li key={track.id}>
            <button
              type="button"
              onClick={() => play(i)}
              onMouseDown={keepFocus}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-fg/[0.06] focus-visible:bg-fg/[0.06]"
            >
              <Cover hash={track.coverHash} size={64} seed={track.album ?? track.title} kind="track" rounded="sm" className="h-12 w-12" />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className={cn('truncate text-[15px] font-medium', currentId === track.id && 'text-accent')}>{track.title}</span>
                  <span className="truncate text-[13px] text-muted">{track.artist}</span>
                </span>
                <span className="mt-0.5 block truncate text-sm text-muted">
                  “{line.split(/(\s+)/).map((w, k) => (w.trim() && words.some((q) => normalize(w).startsWith(q)) ? <mark key={k} className="bg-transparent font-semibold text-fg">{w}</mark> : w))}”
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function GenreTile({ genre: g }: { genre: GenreRow }) {
  return (
    <Link
      to={`/genre/${g.id}`}
      className="relative h-24 overflow-hidden rounded-xl p-4 transition-transform duration-200 hover:scale-[1.02]"
      style={{ background: `linear-gradient(135deg, ${genreColor(g.name)}, color-mix(in oklab, ${genreColor(g.name)} 45%, black))` }}
    >
      <span className="text-lg font-bold text-white drop-shadow">{g.name}</span>
    </Link>
  )
}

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
    play = () => usePlayer.getState().playContext(artistContext(a))
  } else if (top.kind === 'album') {
    const a = top.item
    to = `/album/${a.id}`
    title = a.title
    kind = `${t('kinds.album')} • ${a.artist ?? t('library.unknownArtist')}`
    art = <Cover hash={a.coverHash} size={256} seed={a.title} className="h-24 w-24 shadow-card" />
    active = ctx?.type === 'album' && ctx.id === String(a.id)
    play = () => usePlayer.getState().playContext(albumContext(a))
  } else if (top.kind === 'genre') {
    const g = top.item
    to = `/genre/${g.id}`
    title = g.name
    kind = t('kinds.genre')
    art = (
      <div
        className="h-24 w-24 rounded-md shadow-card"
        style={{ background: `linear-gradient(135deg, ${genreColor(g.name)}, color-mix(in oklab, ${genreColor(g.name)} 45%, black))` }}
      />
    )
    active = ctx?.type === 'genre' && ctx.id === String(g.id)
    play = () => {
      const ids = (useLibrary.getState().indexes.tracksByGenre.get(g.id) ?? []).map((x) => x.id)
      if (ids.length) usePlayer.getState().playContext({ type: 'genre', id: String(g.id), name: g.name, trackIds: ids })
    }
  } else {
    const tr = top.item
    to = tr.albumId != null ? `/album/${tr.albumId}` : '/library/songs'
    title = tr.title
    kind = `${t('columns.title')} • ${tr.artist}`
    art = <Cover hash={tr.coverHash} size={256} seed={tr.album ?? tr.title} className="h-24 w-24 shadow-card" />
    active = currentId === tr.id
    play = () => usePlayer.getState().playContext({ type: 'search', id: `top:${tr.id}`, name: tr.title, trackIds: [tr.id] })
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
