// Only navigation metadata belongs here. API cards and credentials stay in memory.
export const subscriberSessionKey = 'oss.subscribers.session.v1'
export const subscriberTabs = ['overview', 'services', 'payments', 'connections', 'tickets'] as const
export type SubscriberTab = typeof subscriberTabs[number]
export type SubscriberSession = { userId: string; lookupId: string | null; query: string; tab: SubscriberTab }
export function subscriberTab(value: unknown): SubscriberTab {
  return subscriberTabs.includes(value as SubscriberTab) ? value as SubscriberTab : 'overview'
}
export function readSubscriberSession(userId: string): SubscriberSession | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(subscriberSessionKey) || 'null')
    if (!value || value.userId !== userId) return null
    return {
      userId, lookupId: typeof value.lookupId === 'string' && /^[\da-f-]{36}$/i.test(value.lookupId) ? value.lookupId : null,
      query: typeof value.query === 'string' ? value.query.slice(0, 100) : '', tab: subscriberTab(value.tab),
    }
  } catch { return null }
}
export function saveSubscriberSession({ userId, lookupId, query, tab }: SubscriberSession) {
  try { sessionStorage.setItem(subscriberSessionKey, JSON.stringify({ userId, lookupId, query, tab })) } catch { /* Storage may be disabled. */ }
}
export function clearSubscriberSession() {
  try { sessionStorage.removeItem(subscriberSessionKey) } catch { /* Storage may be disabled. */ }
}
