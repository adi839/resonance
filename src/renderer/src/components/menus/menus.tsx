import { Ban, ChevronRight, Disc3, EyeOff, Folder, Heart, HeartOff, ListEnd, ListMusic, ListPlus, ListX, Mic2, Play, Plus, Radio, Tags } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { t } from '@shared/i18n'
import type { PlayContext } from '@shared/types'
import { setArtistBlocked, setHidden, setLiked, useFeedback } from '../../stores/feedback'
import { useLibrary } from '../../stores/library'
import { trackOf, usePlayer } from '../../stores/player'
import { startRadio } from '../../stores/recs'
import { toast } from '../../stores/toast'
import { addToPlaylist, newPlaylistWith, usePlaylists } from '../../stores/playlists'
import { editAlbumTags, editSongTags } from '../../stores/tagEditor'

/* ───────── building blocks ───────── */

export const contentClass =
  'z-50 min-w-[220px] overflow-hidden rounded-lg bg-surface-active/95 p-1 text-sm text-fg shadow-[0_16px_40px_-12px_rgb(0_0_0/0.6)] ring-1 ring-line backdrop-blur-xl data-[state=open]:animate-[menu-in_120ms_ease-out]'

export function MenuItem({ icon, children, onSelect, disabled }: { icon?: ReactNode; children: ReactNode; onSelect: () => void; disabled?: boolean }) {
  return (
    <ContextMenu.Item
      disabled={disabled}
      onSelect={onSelect}
      className="flex cursor-default select-none items-center gap-2.5 rounded-md px-2.5 py-2 outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-fg/10"
    >
      <span className="flex h-4 w-4 items-center justify-center text-muted">{icon}</span>
      {children}
    </ContextMenu.Item>
  )
}

export const MenuSeparator = () => <ContextMenu.Separator className="mx-2 my-1 h-px bg-line" />

export const subTriggerClass =
  'flex cursor-default select-none items-center gap-2.5 rounded-md px-2.5 py-2 outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-fg/10 data-[state=open]:bg-fg/10'

/** "Add to playlist ›": a new playlist, then every manual playlist (brief §G). */
export function AddToPlaylistSub({ trackIds, newName, disabled }: { trackIds: () => number[]; newName?: string; disabled?: boolean }) {
  const playlists = usePlaylists((s) => s.list)
  const manual = playlists.filter((p) => p.kind === 'manual')
  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger className={subTriggerClass} disabled={disabled} data-testid="add-to-playlist">
        <span className="flex h-4 w-4 items-center justify-center text-muted">
          <Plus className="h-4 w-4" />
        </span>
        {t('playlists.addTo')}
        <ChevronRight className="ml-auto h-4 w-4 text-muted" />
      </ContextMenu.SubTrigger>
      <ContextMenu.Portal>
        <ContextMenu.SubContent className={`${contentClass} max-h-[60vh] max-w-[320px] overflow-y-auto`} sideOffset={4} collisionPadding={12}>
          <MenuItem icon={<Plus className="h-4 w-4" />} onSelect={() => void newPlaylistWith(trackIds(), newName)}>
            {t('playlists.newFromSelection')}
          </MenuItem>
          {manual.length > 0 && <MenuSeparator />}
          {manual.map((p) => (
            <MenuItem key={p.id} icon={<ListMusic className="h-4 w-4" />} onSelect={() => void addToPlaylist(p.id, trackIds())}>
              <span className="truncate">{p.name}</span>
            </MenuItem>
          ))}
        </ContextMenu.SubContent>
      </ContextMenu.Portal>
    </ContextMenu.Sub>
  )
}

/** Queue actions shared by every menu, with a short confirmation toast. */
export function queueActions(trackIds: number[]) {
  const p = usePlayer.getState()
  return {
    playNext: () => {
      p.playNext(trackIds)
      toast(t('queue.playingNext', { count: trackIds.length }))
    },
    addToQueue: () => {
      p.addToQueue(trackIds)
      toast(t('queue.added', { count: trackIds.length }))
    }
  }
}

/* ───────── tracks ───────── */

export interface TrackMenuOptions {
  /** play the right-clicked track (in its list's context) */
  onPlay?: (trackId: number, row: HTMLElement) => void
  /** extra items at the end (e.g. "Remove from queue" in the queue panel) */
  extra?: (trackId: number, row: HTMLElement) => ReactNode
}

/**
 * One context menu for a whole list: rows carry `data-track-id`, and the menu acts on the row that was
 * right-clicked. Cheaper than a Radix root per virtualized row.
 */
export function TrackMenuArea({ children, onPlay, extra, className }: TrackMenuOptions & { children: ReactNode; className?: string }) {
  const [target, setTarget] = useState<{ id: number; row: HTMLElement } | null>(null)
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger
        asChild
        onContextMenu={(e) => {
          const row = (e.target as HTMLElement).closest<HTMLElement>('[data-track-id]')
          const id = Number(row?.dataset.trackId)
          if (!row || !Number.isFinite(id)) {
            e.preventDefault() // not on a row: no menu
            return
          }
          setTarget({ id, row })
        }}
      >
        <div className={className}>{children}</div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={contentClass} aria-label={trackOf(target?.id)?.title}>
          {target && <TrackMenuItems trackId={target.id} row={target.row} onPlay={onPlay} extra={extra} />}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

export function TrackMenuItems({ trackId, row, onPlay, extra }: TrackMenuOptions & { trackId: number; row: HTMLElement }) {
  const navigate = useNavigate()
  const track = trackOf(trackId)
  const liked = useFeedback((s) => s.liked.has(trackId))
  const hidden = useFeedback((s) => s.hidden.has(trackId))
  const artistId = track?.artistIds[0]
  const blocked = useFeedback((s) => artistId != null && s.blockedArtists.has(artistId))
  const artistName = useLibrary((s) => (artistId != null ? s.artistById.get(artistId)?.name : undefined))
  if (!track) return null
  const q = queueActions([trackId])
  return (
    <>
      {onPlay && (
        <MenuItem icon={<Play className="h-4 w-4" />} disabled={!track.playable} onSelect={() => onPlay(trackId, row)}>
          {t('menu.play')}
        </MenuItem>
      )}
      <MenuItem icon={<ListPlus className="h-4 w-4" />} disabled={!track.playable} onSelect={q.playNext}>
        {t('menu.playNext')}
      </MenuItem>
      <MenuItem icon={<ListEnd className="h-4 w-4" />} disabled={!track.playable} onSelect={q.addToQueue}>
        {t('menu.addToQueue')}
      </MenuItem>
      <MenuItem icon={<Radio className="h-4 w-4" />} disabled={!track.playable} onSelect={() => void startRadio({ type: 'track', id: trackId }, track.title)}>
        {t('menu.songRadio')}
      </MenuItem>
      <AddToPlaylistSub trackIds={() => [trackId]} />
      <MenuSeparator />
      <MenuItem icon={liked ? <HeartOff className="h-4 w-4" /> : <Heart className="h-4 w-4" />} onSelect={() => setLiked(trackId, !liked)}>
        {t(liked ? 'likes.unlike' : 'likes.like')}
      </MenuItem>
      <MenuItem icon={<EyeOff className="h-4 w-4" />} onSelect={() => setHidden(trackId, !hidden)}>
        {t(hidden ? 'likes.unhide' : 'likes.hide')}
      </MenuItem>
      {artistId != null && artistName && (
        <MenuItem icon={<Ban className="h-4 w-4" />} onSelect={() => setArtistBlocked(artistId, artistName, !blocked)}>
          {t(blocked ? 'likes.unblockArtist' : 'likes.blockArtist', { name: artistName })}
        </MenuItem>
      )}
      <MenuSeparator />
      {track.albumId != null && (
        <MenuItem icon={<Disc3 className="h-4 w-4" />} onSelect={() => navigate(`/album/${track.albumId}`)}>
          {t('menu.goToAlbum')}
        </MenuItem>
      )}
      {track.artistIds[0] != null && (
        <MenuItem icon={<Mic2 className="h-4 w-4" />} onSelect={() => navigate(`/artist/${track.artistIds[0]}`)}>
          {t('menu.goToArtist')}
        </MenuItem>
      )}
      <MenuItem icon={<Folder className="h-4 w-4" />} onSelect={() => void window.resonance.app.showInFolder(trackId)}>
        {t('menu.showInFolder')}
      </MenuItem>
      <MenuItem icon={<Tags className="h-4 w-4" />} onSelect={() => editSongTags(trackId)}>
        {t('menu.editTags')}
      </MenuItem>
      {extra?.(trackId, row)}
    </>
  )
}

export function RemoveFromQueueItem({ onSelect }: { onSelect: () => void }) {
  return (
    <>
      <MenuSeparator />
      <MenuItem icon={<ListX className="h-4 w-4" />} onSelect={onSelect}>
        {t('menu.removeFromQueue')}
      </MenuItem>
    </>
  )
}

/* ───────── albums / artists / any context ───────── */

export function ContextMenuFor({ ctx, children, goTo }: { ctx: () => PlayContext; children: ReactNode; goTo?: { label: string; icon: ReactNode; to: string } }) {
  const navigate = useNavigate()
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={contentClass}>
          <MenuItem icon={<Play className="h-4 w-4" />} onSelect={() => usePlayer.getState().playContext(ctx())}>
            {t('menu.play')}
          </MenuItem>
          <MenuItem icon={<ListPlus className="h-4 w-4" />} onSelect={() => queueActions(playableIds(ctx())).playNext()}>
            {t('menu.playNext')}
          </MenuItem>
          <MenuItem icon={<ListEnd className="h-4 w-4" />} onSelect={() => queueActions(playableIds(ctx())).addToQueue()}>
            {t('menu.addToQueue')}
          </MenuItem>
          <RadioItem ctx={ctx} />
          <AddToPlaylistSub trackIds={() => playableIds(ctx())} newName={ctx().type === 'playlist' ? undefined : ctx().name} />
          {goTo && (
            <>
              <MenuSeparator />
              <MenuItem icon={goTo.icon} onSelect={() => navigate(goTo.to)}>
                {goTo.label}
              </MenuItem>
            </>
          )}
          <EditAlbumTagsItem ctx={ctx} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

/** "Edit album tags…" (D178): the shared fields of every song on a library album. */
function EditAlbumTagsItem({ ctx }: { ctx: () => PlayContext }) {
  const c = ctx()
  if (c.type !== 'album' || !/^\d+$/.test(c.id) || !c.trackIds.length) return null
  return (
    <>
      <MenuSeparator />
      <MenuItem icon={<Tags className="h-4 w-4" />} onSelect={() => editAlbumTags(c.trackIds, c.name)}>
        {t('menu.editAlbumTags')}
      </MenuItem>
    </>
  )
}

/** "Go to album / artist radio" for album and artist contexts. */
function RadioItem({ ctx }: { ctx: () => PlayContext }) {
  const c = ctx()
  if ((c.type !== 'album' && c.type !== 'artist') || !/^\d+$/.test(c.id)) return null
  return (
    <MenuItem icon={<Radio className="h-4 w-4" />} onSelect={() => void startRadio({ type: c.type as 'album' | 'artist', id: Number(c.id) }, c.name)}>
      {t(c.type === 'album' ? 'menu.albumRadio' : 'menu.artistRadio')}
    </MenuItem>
  )
}

function playableIds(ctx: PlayContext): number[] {
  return ctx.trackIds.filter((id) => trackOf(id)?.playable)
}
