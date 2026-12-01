import { afterEach, expect, it, vi } from 'vitest'
import { clearSubscriberSession, readSubscriberSession, saveSubscriberSession, subscriberSessionKey } from './subscriber-session'

afterEach(() => vi.restoreAllMocks())
it('ignores other users, corrupt storage and invalid metadata', () => {
  sessionStorage.setItem(subscriberSessionKey, '{')
  expect(readSubscriberSession('one')).toBeNull()
  sessionStorage.setItem(subscriberSessionKey, JSON.stringify({ userId: 'two', query: 'private' }))
  expect(readSubscriberSession('one')).toBeNull()
  sessionStorage.setItem(subscriberSessionKey, JSON.stringify({ userId: 'one', query: 'a'.repeat(200), lookupId: '../invalid', tab: 'invalid', password: 'synthetic' }))
  expect(readSubscriberSession('one')).toEqual({ userId: 'one', lookupId: null, query: 'a'.repeat(100), tab: 'overview' })
})
it('continues working when session storage is unavailable', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked') })
  expect(readSubscriberSession('one')).toBeNull()
  expect(() => saveSubscriberSession({ userId: 'one', lookupId: null, query: '', tab: 'overview' })).not.toThrow()
  expect(() => clearSubscriberSession()).not.toThrow()
})
