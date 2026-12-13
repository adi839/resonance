import { describe, expect, it } from 'vitest'
import {
  AUTO_CHECK_EVERY_MS,
  RETRY_AFTER_FAILURE_MS,
  autoCheckDue,
  classifyUpdateError,
  compareVersions,
  releasePage
} from './updates'

describe('updates: versions (D214)', () => {
  it('compares versions part by part, as numbers', () => {
    expect(compareVersions('1.6.0', '1.5.0')).toBeGreaterThan(0)
    expect(compareVersions('1.5.0', '1.6.0')).toBeLessThan(0)
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0)
    expect(compareVersions('2.0.0', '1.99.99')).toBeGreaterThan(0)
    expect(compareVersions('1.6.0', '1.6.0')).toBe(0)
    expect(compareVersions('v1.6.1', '1.6.0')).toBeGreaterThan(0)
  })

  it('puts a pre-release before its release, and reads anything unreadable as 0.0.0', () => {
    expect(compareVersions('2.0.0-beta.1', '2.0.0')).toBeLessThan(0)
    expect(compareVersions('2.0.0', '2.0.0-beta.1')).toBeGreaterThan(0)
    expect(compareVersions('2.0.0-beta.1', '1.9.0')).toBeGreaterThan(0)
    expect(compareVersions('nonsense', '0.0.1')).toBeLessThan(0)
    expect(compareVersions('', '0.0.0')).toBe(0)
  })

  it('a release has its own page on GitHub', () => {
    expect(releasePage('1.6.0')).toBe('https://github.com/adi839/resonance/releases/tag/v1.6.0')
  })
})

describe('updates: when an automatic check is due (D214)', () => {
  const base = { now: 10 * AUTO_CHECK_EVERY_MS, lastCheckAt: null, failedAt: null, seen: null, current: '1.6.0' }

  it('checks when it never has, then every four hours', () => {
    expect(autoCheckDue(base)).toBe(true)
    expect(autoCheckDue({ ...base, lastCheckAt: base.now - 60_000, seen: '1.6.0' })).toBe(false)
    expect(autoCheckDue({ ...base, lastCheckAt: base.now - AUTO_CHECK_EVERY_MS + 1, seen: '1.6.0' })).toBe(false)
    expect(autoCheckDue({ ...base, lastCheckAt: base.now - AUTO_CHECK_EVERY_MS, seen: '1.6.0' })).toBe(true)
  })

  it('checks right away when the last check saw a newer version that isn’t installed (it comes from the cache)', () => {
    expect(autoCheckDue({ ...base, lastCheckAt: base.now - 60_000, seen: '1.6.1' })).toBe(true)
    // once it is installed, the same answer means up to date
    expect(autoCheckDue({ ...base, lastCheckAt: base.now - 60_000, seen: '1.6.1', current: '1.6.1' })).toBe(false)
  })

  it('waits half an hour after a failure, even with a newer version pending', () => {
    expect(autoCheckDue({ ...base, failedAt: base.now - 1000 })).toBe(false)
    expect(autoCheckDue({ ...base, failedAt: base.now - 1000, seen: '9.0.0', lastCheckAt: base.now - 2000 })).toBe(false)
    expect(autoCheckDue({ ...base, failedAt: base.now - RETRY_AFTER_FAILURE_MS })).toBe(true)
  })

  it('a clock that went back doesn’t stop checks for good', () => {
    expect(autoCheckDue({ ...base, lastCheckAt: base.now + 3 * AUTO_CHECK_EVERY_MS, seen: '1.6.0' })).toBe(true)
    expect(autoCheckDue({ ...base, failedAt: base.now + 3 * RETRY_AFTER_FAILURE_MS })).toBe(true)
  })
})

describe('updates: what a failure is called (D214)', () => {
  it('a download that doesn’t match its SHA-512 is damaged', () => {
    expect(classifyUpdateError(Object.assign(new Error('sha512 checksum mismatch, expected x, got y'), { code: 'ERR_CHECKSUM_MISMATCH' }))).toBe('damaged')
    expect(classifyUpdateError(new Error('sha512 checksum mismatch after full download of x'))).toBe('damaged')
  })

  it('no connection, a refused or reset one, or an HTTP error is the network', () => {
    expect(classifyUpdateError(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBe('network')
    expect(classifyUpdateError(new Error('net::ERR_NAME_NOT_RESOLVED'))).toBe('network')
    expect(classifyUpdateError(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }))).toBe('network')
    expect(classifyUpdateError(Object.assign(new Error('HttpError: 503'), { statusCode: 503 }))).toBe('network')
  })

  it('anything else (no latest.yml, a bad feed) failed', () => {
    expect(classifyUpdateError(Object.assign(new Error('Cannot find latest.yml'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }))).toBe('failed')
    expect(classifyUpdateError('weird')).toBe('failed')
    expect(classifyUpdateError(null)).toBe('failed')
  })
})
