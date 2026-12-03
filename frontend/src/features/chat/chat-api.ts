import { apiRequest } from '../../shared/api/client'

export interface ChatEmployee { id: string; login: string; display_name: string }
export interface ChatMention { user_id: string; login: string; display_name: string }

export interface ChatMessage {
  id: number
  sender_id: string
  sender_name: string
  sender_login?: string | null
  version?: number
  edited_at?: string | null
  mentions?: ChatMention[]
  body: string
  created_at: string
  reply_to: { id: number; sender_name: string; body: string | null; deleted: boolean } | null
}

export interface ChatHistory { items: ChatMessage[]; next_before: number | null; next_after?: number | null }
export interface ChatSummary { latest_id: number; latest_event_id: number; last_read_id: number; unread_count: number }

export const chatApi = {
  summary: (signal?: AbortSignal) => apiRequest<ChatSummary>('/api/v1/chat/summary', { signal }),
  history: (before?: number, signal?: AbortSignal) => apiRequest<ChatHistory>(
    `/api/v1/chat/messages?limit=40${before ? `&before=${before}` : ''}`, { signal },
  ),
  newer: (after: number) => apiRequest<ChatHistory>(`/api/v1/chat/messages?after=${after}&limit=40`),
  context: (id: number) => apiRequest<ChatHistory>(`/api/v1/chat/messages/${id}/context`),
  employees: (query: string, signal?: AbortSignal) => apiRequest<ChatEmployee[]>(`/api/v1/chat/employees?q=${encodeURIComponent(query)}`, { signal }),
  pins: (signal?: AbortSignal) => apiRequest<{ items: ChatMessage[]; can_manage: boolean }>('/api/v1/chat/pins', { signal }),
  pin: (id: number, pinned: boolean) => apiRequest<void>(`/api/v1/chat/pins/${id}`, { method: pinned ? 'PUT' : 'DELETE' }),
  edit: (id: number, body: string, version: number) => apiRequest<ChatMessage>(`/api/v1/chat/messages/${id}`, { method: 'PATCH', json: { body, expected_version: version } }),
  send: (body: string, clientId: string, replyToMessageId?: number) => apiRequest<ChatMessage>('/api/v1/chat/messages', {
    method: 'POST', json: { body, client_id: clientId, ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}) },
  }),
  remove: (messageId: number) => apiRequest<void>(`/api/v1/chat/messages/${messageId}`, { method: 'DELETE' }),
  markRead: (throughId: number) => apiRequest<ChatSummary>('/api/v1/chat/read', {
    method: 'POST', json: { through_id: throughId },
  }),
}
