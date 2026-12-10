import type { MessageKey } from '@shared/i18n'

/** What the shortcuts sheet lists (D56, D91). The handlers live in App's useShortcuts. */
export const SHORTCUT_GROUPS: { title: MessageKey; items: { keys: string[][]; label: MessageKey }[] }[] = [
  {
    title: 'shortcuts.playback',
    items: [
      { keys: [['Space']], label: 'shortcuts.playPause' },
      { keys: [['←'], ['→']], label: 'shortcuts.seek' },
      { keys: [['Shift', '←'], ['Shift', '→']], label: 'shortcuts.seekLong' },
      { keys: [['Ctrl', '←'], ['Ctrl', '→']], label: 'shortcuts.prevNext' },
      { keys: [['Ctrl', '↑'], ['Ctrl', '↓']], label: 'shortcuts.volume' },
      { keys: [['M']], label: 'shortcuts.mute' },
      { keys: [['L']], label: 'shortcuts.like' },
      { keys: [['Ctrl', 'S']], label: 'shortcuts.shuffle' },
      { keys: [['Ctrl', 'R']], label: 'shortcuts.repeat' }
    ]
  },
  {
    title: 'shortcuts.navigation',
    items: [
      { keys: [['Ctrl', 'K']], label: 'shortcuts.search' },
      { keys: [['Alt', '←'], ['Alt', '→']], label: 'shortcuts.backForward' }
    ]
  },
  {
    title: 'shortcuts.view',
    items: [
      { keys: [['F']], label: 'shortcuts.nowPlaying' },
      { keys: [['Ctrl', 'Shift', 'M']], label: 'shortcuts.miniPlayer' },
      { keys: [['Ctrl', 'L']], label: 'shortcuts.lyrics' },
      { keys: [['?']], label: 'shortcuts.help' },
      { keys: [['Esc']], label: 'shortcuts.close' }
    ]
  }
]
