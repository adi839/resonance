import { describe, expect, it } from 'vitest'
import { isListenPage, isWebUrl, listenSearchUrl, searchWords, YTM_HOME } from './listenOnline'

describe('listen online: which pages the view shows itself (D197)', () => {
  it('YouTube Music, YouTube and the Google sign-in and consent pages stay in the view', () => {
    for (const url of [
      'https://music.youtube.com/watch?v=abc',
      'https://www.youtube.com/watch?v=abc',
      'https://youtube.com/',
      'https://consent.youtube.com/m?continue=x',
      'https://accounts.google.com/ServiceLogin',
      'https://consent.google.com/ml'
    ]) {
      expect(isListenPage(url, YTM_HOME), url).toBe(true)
    }
  })

  it('anything else goes to the browser, including look-alike and unencrypted hosts', () => {
    for (const url of [
      'https://example.org/',
      'https://notyoutube.com/',
      'https://youtube.com.evil.example/',
      'https://www.google.com/search?q=x',
      'https://support.google.com/youtubemusic',
      'http://music.youtube.com/',
      'file:///C:/Windows/win.ini',
      'javascript:alert(1)',
      'not a url'
    ]) {
      expect(isListenPage(url, YTM_HOME), url).toBe(false)
    }
  })

  it('a test home (a local mock) is allowed on its own origin only', () => {
    const home = 'http://127.0.0.1:5123/ytm/'
    expect(isListenPage('http://127.0.0.1:5123/ytm/search?q=x', home)).toBe(true)
    expect(isListenPage('http://127.0.0.1:5124/', home)).toBe(false)
  })

  it('only web pages are handed to the browser', () => {
    expect(isWebUrl('https://example.org/a')).toBe(true)
    expect(isWebUrl('http://example.org/a')).toBe(true)
    expect(isWebUrl('file:///C:/x')).toBe(false)
    expect(isWebUrl('ms-settings:privacy')).toBe(false)
    expect(isWebUrl('')).toBe(false)
  })
})

describe('listen online: searches', () => {
  it('opens the service’s own search for the words', () => {
    expect(listenSearchUrl(YTM_HOME, 'Ian  Palmat')).toBe('https://music.youtube.com/search?q=Ian+Palmat')
    expect(listenSearchUrl(YTM_HOME, 'AC/DC & Friends #1')).toBe('https://music.youtube.com/search?q=AC%2FDC+%26+Friends+%231')
  })

  it('no words: the home page', () => {
    expect(listenSearchUrl(YTM_HOME, '   ')).toBe(YTM_HOME)
  })

  it('tidies the words: one line, at most 200 characters', () => {
    expect(searchWords('  a\nb\t c  ')).toBe('a b c')
    expect(searchWords('x'.repeat(300))).toHaveLength(200)
  })

  it('follows a test home’s path', () => {
    expect(listenSearchUrl('http://127.0.0.1:5123/ytm/', 'moss')).toBe('http://127.0.0.1:5123/ytm/search?q=moss')
  })
})
