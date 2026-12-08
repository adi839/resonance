import { describe, expect, it } from 'vitest'
import { parseFilename } from './filenameParser'

describe('parseFilename', () => {
  it('parses "Artist - Title"', () => {
    expect(parseFilename('Daft Punk - One More Time.mp3')).toEqual({ artist: 'Daft Punk', title: 'One More Time' })
  })

  it('handles en and em dashes', () => {
    expect(parseFilename('Björk – Jóga.flac')).toEqual({ artist: 'Björk', title: 'Jóga' })
    expect(parseFilename('Massive Attack — Teardrop.m4a')).toEqual({ artist: 'Massive Attack', title: 'Teardrop' })
  })

  it('parses a leading track number with a separator', () => {
    expect(parseFilename('07. Orphan Track.wav')).toEqual({ trackNo: 7, title: 'Orphan Track' })
    expect(parseFilename('3) Intro.mp3')).toEqual({ trackNo: 3, title: 'Intro' })
    expect(parseFilename('12 - Closing Time.mp3')).toEqual({ trackNo: 12, title: 'Closing Time' })
  })

  it('parses "01 - Artist - Title"', () => {
    expect(parseFilename('01 - Radiohead - Airbag.mp3')).toEqual({ trackNo: 1, artist: 'Radiohead', title: 'Airbag' })
  })

  it('parses zero-padded numbers separated by a space', () => {
    expect(parseFilename('04 Paranoid Android.flac')).toEqual({ trackNo: 4, title: 'Paranoid Android' })
  })

  it('does not treat band names starting with a number as track numbers', () => {
    expect(parseFilename('50 Cent - In Da Club.mp3')).toEqual({ artist: '50 Cent', title: 'In Da Club' })
    expect(parseFilename('311 - Amber.mp3')).toEqual({ artist: '311', title: 'Amber' })
    expect(parseFilename('The 1975 - Chocolate.mp3')).toEqual({ artist: 'The 1975', title: 'Chocolate' })
  })

  it('parses disc-track prefixes', () => {
    expect(parseFilename('1-05 Lucky.mp3')).toEqual({ discNo: 1, trackNo: 5, title: 'Lucky' })
    expect(parseFilename('2.03 - Let Down.mp3')).toEqual({ discNo: 2, trackNo: 3, title: 'Let Down' })
  })

  it('parses "Artist - Album - 03 - Title"', () => {
    expect(parseFilename('Portishead - Dummy - 03 - Sour Times.mp3')).toEqual({
      artist: 'Portishead',
      album: 'Dummy',
      trackNo: 3,
      title: 'Sour Times'
    })
    expect(parseFilename('Portishead - 03 - Sour Times.mp3')).toEqual({ artist: 'Portishead', trackNo: 3, title: 'Sour Times' })
  })

  it('keeps extra dash parts in the title (remix names)', () => {
    expect(parseFilename('Daft Punk - One More Time - Radio Edit.mp3')).toEqual({
      artist: 'Daft Punk',
      title: 'One More Time - Radio Edit'
    })
  })

  it('strips junk suffixes and downloader ids', () => {
    expect(parseFilename('Artist - Song (Official Music Video).mp3')).toEqual({ artist: 'Artist', title: 'Song' })
    expect(parseFilename('Artist - Song [Lyrics].mp3')).toEqual({ artist: 'Artist', title: 'Song' })
    expect(parseFilename('Artist - Song (Official Audio) [dQw4w9WgXcQ].mp3')).toEqual({ artist: 'Artist', title: 'Song' })
    expect(parseFilename('Artist - Song [HD].mp3')).toEqual({ artist: 'Artist', title: 'Song' })
  })

  it('keeps meaningful parentheses such as feat. and remix', () => {
    expect(parseFilename('Artist - Song (feat. Other) (Remix).mp3')).toEqual({
      artist: 'Artist',
      title: 'Song (feat. Other) (Remix)'
    })
  })

  it('treats underscores as spaces', () => {
    expect(parseFilename('Neon_Harbor_-_Midnight_Ferry.mp3')).toEqual({ artist: 'Neon Harbor', title: 'Midnight Ferry' })
  })

  it('does not split hyphenated words without spaces', () => {
    expect(parseFilename('Jay-Z - Run-This-Town.mp3')).toEqual({ artist: 'Jay-Z', title: 'Run-This-Town' })
  })

  it('falls back to the bare name', () => {
    expect(parseFilename('C:\\Music\\Loose\\untitled.mp3')).toEqual({ title: 'untitled' })
    expect(parseFilename('/home/me/Music/My Song.ogg')).toEqual({ title: 'My Song' })
  })
})
