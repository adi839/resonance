/**
 * All UI strings. Add a language by copying this file (e.g. ro.ts) and translating the values.
 * Placeholders: {name}. Plurals: an object keyed by Intl.PluralRules categories (one/few/other…).
 */
export const en = {
  app: {
    name: 'Resonance',
    tagline: 'Your music, beautifully played.'
  },
  nav: {
    home: 'Home',
    search: 'Search',
    library: 'Your Library',
    stats: 'Stats',
    settings: 'Settings',
    back: 'Go back',
    forward: 'Go forward',
    collapseSidebar: 'Collapse sidebar',
    expandSidebar: 'Expand sidebar',
    playlists: 'Playlists',
    comingSoon: 'Coming soon'
  },
  greeting: {
    morning: 'Good morning',
    afternoon: 'Good afternoon',
    evening: 'Good evening',
    night: 'Up late'
  },
  onboarding: {
    title: 'Welcome to Resonance',
    subtitle: 'Point Resonance at the folders where your music lives. It builds your library and keeps it in sync as files change.',
    addFolder: 'Add a music folder',
    addAnother: 'Add another folder',
    start: 'Start listening',
    folders: 'Music folders',
    remove: 'Remove {name}',
    formats: 'MP3, FLAC, M4A/AAC, OGG/Opus and WAV are supported.',
    privacy: 'Your files are never modified. Everything stays on this computer.'
  },
  library: {
    title: 'Your Library',
    songs: 'Songs',
    albums: 'Albums',
    artists: 'Artists',
    genres: 'Genres',
    folders: 'Folders',
    empty: 'Your library is empty',
    emptyHint: 'Add a music folder in Settings to get started.',
    scanning: 'Scanning your music…',
    scanProgress: 'Scanning {done} of {total}',
    scanWalking: 'Looking for music…',
    scanFinalizing: 'Finishing up…',
    scanDone: 'Library up to date',
    songCount: { one: '{count} song', other: '{count} songs' },
    albumCount: { one: '{count} album', other: '{count} albums' },
    artistCount: { one: '{count} artist', other: '{count} artists' },
    unknownArtist: 'Unknown artist',
    unknownAlbum: 'Unknown album',
    variousArtists: 'Various Artists',
    singles: 'Singles & loose tracks',
    appearsOn: 'Appears on',
    allSongs: 'All songs',
    popular: 'Songs',
    discNumber: 'Disc {n}',
    recentlyAdded: 'Recently added',
    yourArtists: 'Your artists',
    jumpBack: 'Jump back in',
    folderRoot: 'All folders',
    subfolders: 'Folders',
    noResults: 'Nothing here yet'
  },
  columns: {
    number: '#',
    title: 'Title',
    album: 'Album',
    added: 'Date added',
    duration: 'Duration',
    artist: 'Artist'
  },
  kinds: {
    album: 'Album',
    compilation: 'Compilation',
    single: 'Single',
    artist: 'Artist',
    genre: 'Genre',
    folder: 'Folder',
    playlist: 'Playlist'
  },
  player: {
    play: 'Play',
    pause: 'Pause',
    next: 'Next',
    previous: 'Previous',
    shuffle: 'Shuffle',
    repeat: 'Repeat',
    mute: 'Mute',
    unmute: 'Unmute',
    volume: 'Volume',
    seek: 'Seek',
    nothingPlaying: 'Nothing playing',
    pickSomething: 'Pick something to play',
    queue: 'Queue',
    lyrics: 'Lyrics',
    nowPlaying: 'Now playing',
    playAlbum: 'Play {name}',
    unplayable: "This file can't be played (unsupported format)",
    playbackError: 'Could not play {name}',
    shuffleOn: 'Disable shuffle',
    shuffleOff: 'Enable shuffle',
    repeatOff: 'Enable repeat',
    repeatAll: 'Enable repeat one',
    repeatOne: 'Disable repeat',
    showQueue: 'Queue',
    hideQueue: 'Hide queue'
  },
  queue: {
    title: 'Queue',
    recent: 'Recently played',
    close: 'Close',
    nowPlaying: 'Now playing',
    nextInQueue: 'Next in queue',
    nextFrom: 'Next from: {name}',
    autoplay: 'Autoplay: similar songs',
    clear: 'Clear queue',
    remove: 'Remove from queue',
    dragToReorder: 'Drag to reorder',
    more: { one: 'and {count} more song', other: 'and {count} more songs' },
    showMore: 'Show more',
    empty: 'Nothing is queued',
    emptyHint: 'Right-click any song and choose “Add to queue”.',
    nothingPlayed: 'Nothing played yet',
    nothingPlayedHint: 'Songs you play show up here.',
    added: { one: 'Added to queue', other: 'Added {count} songs to queue' },
    playingNext: { one: 'Playing next', other: '{count} songs playing next' }
  },
  menu: {
    play: 'Play',
    playNext: 'Play next',
    addToQueue: 'Add to queue',
    goToAlbum: 'Go to album',
    goToArtist: 'Go to artist',
    showInFolder: 'Show in folder',
    removeFromQueue: 'Remove from queue'
  },
  search: {
    placeholder: 'What do you want to listen to?',
    clear: 'Clear search',
    topResult: 'Top result',
    songs: 'Songs',
    albums: 'Albums',
    artists: 'Artists',
    genres: 'Browse genres',
    noMatches: 'No results for “{q}”',
    noMatchesHint: 'Check the spelling, or try fewer words.'
  },
  stats: {
    title: 'Stats',
    comingSoon: 'Your listening stats and Wrapped will appear here once Resonance has some play history.'
  },
  settings: {
    title: 'Settings',
    appearance: 'Appearance',
    theme: 'Theme',
    themeDark: 'Dark',
    themeLight: 'Light',
    themeSystem: 'System',
    library: 'Library',
    folders: 'Music folders',
    foldersHint: 'Resonance watches these folders and updates your library automatically.',
    addFolder: 'Add folder',
    removeFolder: 'Remove',
    rescan: 'Rescan library',
    fullRescan: 'Full rescan',
    lastScan: 'Last scanned {when}',
    neverScanned: 'Not scanned yet',
    trackCount: { one: '{count} track', other: '{count} tracks' },
    about: 'About',
    version: 'Version {version}'
  },
  time: {
    justNow: 'just now',
    minutesAgo: { one: '{count} minute ago', other: '{count} minutes ago' },
    hoursAgo: { one: '{count} hour ago', other: '{count} hours ago' },
    daysAgo: { one: '{count} day ago', other: '{count} days ago' },
    hoursMinutes: '{h} hr {m} min',
    minutes: '{m} min'
  }
} as const

/** Shape every translation must follow (same keys, any string values). */
type Widen<T> = { [K in keyof T]: T[K] extends string ? string : Widen<T[K]> }
export type Messages = Widen<typeof en>
