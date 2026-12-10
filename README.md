# Resonance

A premium desktop music player for **your own music files** on Windows. No streaming, no account:
point it at your music folders and it builds a beautiful, fast library that works completely offline.

![Resonance icon](build/icon.png)

## Download and install

1. Open the repository's **Releases** page (right-hand side on GitHub) and download
   `Resonance-Setup-<version>.exe` from the latest release.
2. Run it. Windows 10 or 11, 64-bit. It installs for your user only (no admin rights needed), and you can
   pick the folder.
3. The installer is not code-signed, so Windows SmartScreen may show *"Windows protected your PC"*:
   click **More info → Run anyway**.

Your library database, listening history and cover cache live in `%APPDATA%\Resonance`. Uninstalling
keeps them, so reinstalling picks up where you left off; delete that folder to remove them too.

## What it does

- **Library**: scans your folders (MP3, FLAC, M4A/AAC, OGG, Opus, WAV) and keeps watching them; albums,
  artists, genres and folders; embedded covers; untagged files get artist and title from the file name.
  Handles libraries of 20,000+ songs without stutter.
- **Playback**: gapless two-deck engine; a queue with *Play next* / *Add to queue*; a shuffle that spreads
  artists and albums out; repeat; media keys, taskbar buttons and a tray icon; picks up where you left off.
- **Looks**: colours taken from the album art, full-screen Now Playing with a subtle visualizer, smooth
  animations, dark and light themes. Press **?** for keyboard shortcuts.
- **Search**: instant, typo-tolerant search across songs, albums, artists, genres and **lyrics**.
- **History and stats**: listening history, top songs, artists, albums and genres for 4 weeks / 6 months /
  all time, a listening heatmap, streaks, and a *Wrapped* story for any year or month, exportable as images.
- **Lyrics**: synced lyrics from `.lrc` files next to your songs, from tags inside the files, or from
  [LRCLIB](https://lrclib.net) (optional). The current line follows the song, word by word when the
  lyrics have word timing; click a line to jump there; fix the timing per song. **Ctrl+L** shows them.
- **Made for you**: Daily Mixes, On Repeat, Repeat Rewind, Discover in your library, a decade Time Capsule
  and Fresh in your library, refreshed every day from what you play, like and skip. **Song, artist and
  album radio** (right-click), **autoplay** that keeps similar music going when an album ends, and
  **Smart Shuffle** (press shuffle twice) that mixes in songs you might like, marked ✨. Like songs with
  the heart or **L**; hide songs or artists from recommendations. Resonance listens to your songs in the
  background (tempo, key, sound) so recommendations match how music feels; all of it runs on your computer.

Coming next: playlists and smart playlists; importing playlists from Spotify or YouTube Music (song lists
only, matched to the files you already have); equalizer and mini-player.

## Privacy

Everything stays on your computer, recommendations included. The only online feature so far is the lyrics lookup, which sends a
song's title, artist, album and length to LRCLIB. Switch it, or all online features, off in
**Settings → Online features** and Resonance never touches the network. Your audio files are never
modified.

## Build from source

Requires Node.js 22 or newer on Windows 10/11.

```powershell
npm install
npm run dev         # run with hot reload
npm test            # unit tests (Vitest)
npm run typecheck
npm run dist        # Windows installer in release/<version>/
```

Build the installer from a folder with a short path: NSIS cannot open files whose full path is longer
than 260 characters.

End-to-end checks against the built app: `npm run fixtures` (generates test songs), `npm run build`,
then `npm run smoke`; `node scripts/scale.mjs` checks a 20,000-song library
(`npm run fixtures -- --bulk 20000` first).

## Documentation

- [docs/BRIEF.md](docs/BRIEF.md): what the app should be
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it is built
- [docs/DECISIONS.md](docs/DECISIONS.md): defaults and trade-offs, with the reasons
- [docs/RESEARCH.md](docs/RESEARCH.md): the research behind the choices
