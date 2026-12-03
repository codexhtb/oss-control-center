import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { chatDeletedEvent, chatEditedEvent, chatMessageEvent } from '../features/chat/ChatRealtime'
import { chatApi } from '../features/chat/chat-api'
import type { User } from '../shared/api/types'
import { ChatPage } from './ChatPage'

vi.mock('../features/chat/chat-api', () => ({ chatApi: {
  history: vi.fn(), send: vi.fn(), remove: vi.fn(), markRead: vi.fn(), summary: vi.fn(),
  pins: vi.fn(), pin: vi.fn(), context: vi.fn(), newer: vi.fn(), employees: vi.fn(), edit: vi.fn(),
} }))

const user = { id: 'self', display_name: 'Инженер', login: 'engineer', role: 'engineer', is_active: true,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' } as User
const incoming = { id: 1, sender_id: 'other', sender_name: 'Оператор', body: 'Привет', created_at: '2026-11-03T10:00:00Z', reply_to: null }

function renderPage(canDelete = false, url = '/chat') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[url]}><ChatPage user={user} canDelete={canDelete} /></MemoryRouter></QueryClientProvider>)
}

beforeEach(() => {
  vi.mocked(chatApi.pins).mockReset().mockResolvedValue({ items: [], can_manage: false })
  vi.mocked(chatApi.pin).mockReset().mockResolvedValue(undefined)
  vi.mocked(chatApi.context).mockReset()
  vi.mocked(chatApi.employees).mockReset().mockResolvedValue([])
  vi.mocked(chatApi.edit).mockReset()
  vi.mocked(chatApi.newer).mockReset()

  vi.mocked(chatApi.history).mockReset().mockResolvedValue({ items: [incoming], next_before: null })
  vi.mocked(chatApi.send).mockReset().mockImplementation(async (body) => ({ ...incoming, id: 2, sender_id: 'self', sender_name: 'Инженер', body }))
  vi.mocked(chatApi.markRead).mockReset().mockResolvedValue({ latest_id: 2, latest_event_id: 2, last_read_id: 2, unread_count: 0 })
  vi.mocked(chatApi.remove).mockReset().mockResolvedValue(undefined)
})

it('offers moderation only to administrators and removes a message after confirmation', async () => {
  const regular = renderPage()
  await screen.findByText('Привет')
  expect(screen.queryByRole('button', { name: 'Удалить сообщение 1' })).not.toBeInTheDocument()
  regular.unmount()
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  renderPage(true)
  await screen.findByText('Привет')
  fireEvent.click(screen.getByRole('button', { name: 'Действия с сообщением 1' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Удалить сообщение 1' }))
  await waitFor(() => expect(chatApi.remove).toHaveBeenCalledWith(1))
  await waitFor(() => expect(screen.queryByText('Привет')).not.toBeInTheDocument())
  vi.restoreAllMocks()
})

it('removes messages received through the live deletion event', async () => {
  renderPage()
  await screen.findByText('Привет')
  window.dispatchEvent(new CustomEvent(chatDeletedEvent, { detail: 1 }))
  await waitFor(() => expect(screen.queryByText('Привет')).not.toBeInTheDocument())
})

it('loads history, receives realtime messages and marks the visible end as read', async () => {
  renderPage()
  expect(screen.getByRole('heading', { name: 'Общий чат' })).toBeInTheDocument()
  expect(screen.queryByText('Операторы, инженеры OSS и администраторы')).not.toBeInTheDocument()
  expect(await screen.findByText('Привет')).toBeInTheDocument()
  await waitFor(() => expect(chatApi.markRead).toHaveBeenCalledWith(1))
  window.dispatchEvent(new CustomEvent(chatMessageEvent, { detail: { ...incoming, id: 2, body: 'Новый ответ' } }))
  expect(await screen.findByText('Новый ответ')).toBeInTheDocument()
  await waitFor(() => expect(chatApi.markRead).toHaveBeenCalledWith(2))
})

it('sends with Enter, keeps Shift+Enter for a newline and shows own message', async () => {
  renderPage()
  await screen.findByText('Привет')
  const input = screen.getByLabelText('Сообщение')
  fireEvent.change(input, { target: { value: 'Первая' } })
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  expect(chatApi.send).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(chatApi.send).toHaveBeenCalledWith('Первая', expect.any(String)))
  expect(await screen.findByText('Первая')).toBeInTheDocument()
  expect(screen.getByText('Вы')).toBeInTheDocument()
})

it('quotes a selected message and sends its ID, then clears the reply context', async () => {
  vi.mocked(chatApi.send).mockImplementation(async (body, _id, replyId) => ({
    ...incoming, id: 2, sender_id: 'self', sender_name: 'Инженер', body,
    reply_to: replyId ? { id: incoming.id, sender_name: incoming.sender_name, body: incoming.body, deleted: false } : null,
  }))
  renderPage()
  await screen.findByText('Привет')
  fireEvent.click(screen.getByRole('button', { name: 'Ответить на сообщение 1 от Оператор' }))
  expect(screen.getByText('Ответ для Оператор')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'Ответ' } })
  fireEvent.click(screen.getByRole('button', { name: 'Отправить сообщение' }))
  await waitFor(() => expect(chatApi.send).toHaveBeenCalledWith('Ответ', expect.any(String), 1))
  expect(await screen.findByText('Ответ')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByText('Ответ для Оператор')).not.toBeInTheDocument())
})

it('can cancel a reply without clearing the typed message', async () => {
  renderPage()
  await screen.findByText('Привет')
  fireEvent.click(screen.getByRole('button', { name: 'Ответить на сообщение 1 от Оператор' }))
  fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'Самостоятельное сообщение' } })
  fireEvent.click(screen.getByRole('button', { name: 'Отменить ответ' }))
  expect(screen.queryByText('Ответ для Оператор')).not.toBeInTheDocument()
  expect(screen.getByLabelText('Сообщение')).toHaveValue('Самостоятельное сообщение')
})

it('loads older pages without replacing the latest messages', async () => {
  vi.mocked(chatApi.history).mockResolvedValueOnce({ items: [{ ...incoming, id: 2 }], next_before: 2 })
    .mockResolvedValueOnce({ items: [{ ...incoming, id: 1, body: 'Ранее' }], next_before: null })
  renderPage()
  await screen.findByText('Привет')
  fireEvent.click(screen.getByRole('button', { name: 'Показать ранние сообщения' }))
  expect(await screen.findByText('Ранее')).toBeInTheDocument()
  expect(screen.getByText('Привет')).toBeInTheDocument()
})

it('groups nearby messages from one author and expands the composer for multiple lines', async () => {
  vi.mocked(chatApi.history).mockResolvedValueOnce({ items: [
    incoming,
    { ...incoming, id: 2, body: 'Продолжение', created_at: '2026-11-03T10:02:00Z' },
    { ...incoming, id: 3, body: 'Позже', created_at: '2026-11-03T11:00:00Z' },
  ], next_before: null })
  const { container } = renderPage()
  expect(await screen.findByText('Продолжение')).toBeInTheDocument()
  expect(container.querySelectorAll('.staff-chat__message--grouped')).toHaveLength(1)
  expect(container.querySelectorAll('.staff-chat__avatar')).toHaveLength(2)
  const input = screen.getByLabelText('Сообщение') as HTMLTextAreaElement
  Object.defineProperty(input, 'scrollHeight', { configurable: true, get: () => input.value.includes('\n') ? 72 : 36 })
  fireEvent.change(input, { target: { value: 'Первая\nВторая' } })
  expect(input.style.height).toBe('72px')
})


it.each(['nik', 'bezhan'])('applies Aurora to %s by login for everyone including the sender', async (login) => {
  vi.mocked(chatApi.history).mockResolvedValue({ items: [
    { ...incoming, sender_login: login },
    { ...incoming, id: 2, sender_id: 'self', sender_login: login },
    { ...incoming, id: 3, sender_name: login, sender_login: 'ordinary' },
  ], next_before: null })
  const { container } = renderPage()
  await screen.findByText(login)
  expect(container.querySelectorAll(`.staff-chat__aurora--${login === 'bezhan' ? 'emerald' : 'sapphire'}`)).toHaveLength(2)
  expect(container.querySelector('.staff-chat__message--own.staff-chat__aurora')).toBeInTheDocument()
})

it('loads a bounded context on quote navigation and highlights the original', async () => {
  vi.mocked(chatApi.history).mockResolvedValue({ items: [{ ...incoming, id: 80, reply_to: { id: 2, sender_name: 'Ранее', body: 'Старый вопрос', deleted: false } }], next_before: 80 })
  vi.mocked(chatApi.context).mockResolvedValue({ items: [{ ...incoming, id: 2, body: 'Оригинал' }], next_before: 2, next_after: 20 })
  const { container } = renderPage()
  fireEvent.click(await screen.findByRole('button', { name: 'К сообщению 2 от Ранее' }))
  expect(await screen.findByText('Оригинал')).toBeInTheDocument()
  expect(chatApi.context).toHaveBeenCalledWith(2)
  expect(container.querySelector('[data-message-id="2"]')).toHaveClass('staff-chat__message--highlight')
  expect(screen.getByText('Показать следующие сообщения')).toBeInTheDocument()
})

it('opens the exact notification message and explains unavailable originals', async () => {
  vi.mocked(chatApi.context).mockRejectedValue(new Error('Gone'))
  renderPage(false, '/chat?message=999')
  expect(await screen.findByRole('alert')).toHaveTextContent('Сообщение удалено')
  expect(chatApi.context).toHaveBeenCalledWith(999)
  expect(chatApi.history).not.toHaveBeenCalled()
})

it('persists pins from the message menu and opens the pinned list', async () => {
  vi.mocked(chatApi.pins).mockResolvedValue({ items: [{ ...incoming, id: 2, body: 'Закреплённый текст' }], can_manage: true })
  renderPage()
  await screen.findByText('Привет')
  fireEvent.click(screen.getByRole('button', { name: 'Действия с сообщением 1' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Закрепить' }))
  await waitFor(() => expect(chatApi.pin).toHaveBeenCalledWith(1, true))
  fireEvent.click(screen.getByRole('button', { name: 'Список закреплённых сообщений' }))
  expect(screen.getByLabelText('Закреплённые сообщения')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Открепить сообщение 2' }))
  await waitFor(() => expect(chatApi.pin).toHaveBeenCalledWith(2, false))
})

it('offers own editing, saves a version and restores a cancelled composer draft', async () => {
  vi.mocked(chatApi.history).mockResolvedValue({ items: [{ ...incoming, sender_id: 'self', version: 2 }], next_before: null })
  vi.mocked(chatApi.edit).mockResolvedValue({ ...incoming, sender_id: 'self', body: 'Исправлено', version: 3, edited_at: '2026-11-03T12:00:00Z' })
  renderPage()
  await screen.findByText('Привет')
  fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'Мой черновик' } })
  fireEvent.click(screen.getByRole('button', { name: 'Действия с сообщением 1' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Редактировать' }))
  expect(screen.getByLabelText('Сообщение')).toHaveValue('Привет')
  fireEvent.click(screen.getByRole('button', { name: 'Отменить редактирование' }))
  expect(screen.getByLabelText('Сообщение')).toHaveValue('Мой черновик')
  fireEvent.click(screen.getByRole('button', { name: 'Действия с сообщением 1' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Редактировать' }))
  fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: 'Исправлено' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
  await waitFor(() => expect(chatApi.edit).toHaveBeenCalledWith(1, 'Исправлено', 2))
  expect(await screen.findByText('изменено')).toBeInTheDocument()
  expect(screen.getByLabelText('Сообщение')).toHaveValue('Мой черновик')
})

it('does not expose editing for another author and synchronizes an edited message without a duplicate', async () => {
  renderPage()
  await screen.findByText('Привет')
  fireEvent.click(screen.getByRole('button', { name: 'Действия с сообщением 1' }))
  expect(screen.queryByRole('menuitem', { name: 'Редактировать' })).not.toBeInTheDocument()
  window.dispatchEvent(new CustomEvent(chatMessageEvent, { detail: { ...incoming, body: 'Исправленный вопрос', version: 2 } }))
  expect(await screen.findByText('Исправленный вопрос')).toBeInTheDocument()
  expect(screen.queryByText('Привет')).not.toBeInTheDocument()
})

it('selects mentions by keyboard and renders text safely with a stable user ID', async () => {
  vi.mocked(chatApi.employees).mockResolvedValue([{ id: 'stable-id', login: 'nik', display_name: 'Инженер' }])
  vi.mocked(chatApi.history).mockResolvedValue({ items: [{ ...incoming, body: '@nik <img src=x onerror=alert(1)>', mentions: [{ user_id: 'stable-id', login: 'nik', display_name: 'Инженер' }] }], next_before: null })
  const { container } = renderPage()
  await screen.findByText('@nik')
  expect(container.querySelector('.staff-chat__mention')).toHaveAttribute('data-user-id', 'stable-id')
  expect(container.querySelector('img')).not.toBeInTheDocument()
  const input = screen.getByLabelText('Сообщение')
  fireEvent.change(input, { target: { value: '@ни' } })
  await screen.findByRole('option', { name: /Инженер.*@.*nik/ })
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(input).toHaveValue('@nik ')
  expect(chatApi.send).not.toHaveBeenCalled()
})


it('updates an out-of-range quote without inserting a disjoint old message', async () => {
  vi.mocked(chatApi.history).mockResolvedValue({ items: [{ ...incoming, id: 99, reply_to: { id: 1, sender_name: 'Автор', body: 'Прежняя цитата', deleted: false } }], next_before: 99 })
  const { container } = renderPage()
  await screen.findByText('Прежняя цитата')
  window.dispatchEvent(new CustomEvent(chatEditedEvent, { detail: { ...incoming, body: 'Обновлённая цитата', version: 2 } }))
  expect(await screen.findByText('Обновлённая цитата')).toBeInTheDocument()
  expect(container.querySelectorAll('[data-message-id]')).toHaveLength(1)
})
