import { subscriberSessionKey } from '../features/subscribers/subscriber-session'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authApi } from '../features/auth/auth-api'
import { ApiError } from '../shared/api/client'
import type { MeResponse } from '../shared/api/types'
import { App } from './App'
import { queryClient } from './query-client'

vi.mock('../features/auth/auth-api', () => ({
  authApi: { me: vi.fn(), login: vi.fn(), logout: vi.fn() },
}))

const operator: MeResponse = {
  user: {
    id: '00000000-0000-4000-8000-000000000001',
    login: 'synthetic-operator',
    display_name: 'Тестовый оператор',
    role: 'operator',
    is_active: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  permissions: ['subscribers.read', 'tickets.read.all', 'tickets.create', 'tickets.comment'],
}

beforeEach(() => {
  queryClient.clear()
  window.history.replaceState({}, '', '/')
  vi.mocked(authApi.me).mockReset()
  vi.mocked(authApi.login).mockReset()
  vi.mocked(authApi.logout).mockReset()
})

describe('session shell', () => {
  it('opens login on 401 and enters the workspace after login', async () => {
    vi.mocked(authApi.me)
      .mockRejectedValueOnce(new ApiError(401, 'unauthorized'))
      .mockResolvedValue(operator)
    vi.mocked(authApi.login).mockResolvedValue({ ...operator, expires_at: '2026-01-01T08:00:00Z' })
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Вход в систему' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Упрощённые эффекты' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'OSS Control Center' })).toBeInTheDocument()
    expect(screen.queryByText('Контроль заявок.')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Логин')).toHaveAttribute('id', 'username')
    expect(screen.getByLabelText('Логин')).toHaveAttribute('name', 'username')
    expect(screen.getByLabelText('Логин')).toHaveAttribute('autocomplete', 'username')
    expect(screen.getByLabelText('Пароль')).toHaveAttribute('autocomplete', 'current-password')
    expect(screen.getByLabelText('Пароль')).toHaveAttribute('id', 'current-password')
    fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'synthetic-operator' } })
    fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'test-only' } })
    fireEvent.click(screen.getByRole('button', { name: /Войти/ }))
    expect(await screen.findByRole('heading', { name: /Добро пожаловать, Тестовый оператор/ })).toBeInTheDocument()
    expect(screen.getByText('Тестовый оператор', { selector: '.sidebar__profile-text strong' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Отчёты/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Состояние API')).not.toBeInTheDocument()
    expect(screen.queryByText('Backend доступен')).not.toBeInTheDocument()
    expect(vi.mocked(authApi.login)).toHaveBeenCalledWith('synthetic-operator', 'test-only')
  })

  it('shows reports only with the personal reporting grant', async () => {
    vi.mocked(authApi.me).mockResolvedValue({ ...operator, permissions: [...operator.permissions, 'reports.read'] })
    render(<App />)
    expect(await screen.findByRole('link', { name: /Отчёты/ })).toHaveAttribute('href', '/reports')
  })

  it('uses individual permissions even for a restricted admin account', async () => {
    vi.mocked(authApi.me).mockResolvedValue({
      ...operator,
      user: { ...operator.user, role: 'admin' },
      permissions: ['users.manage'],
    })
    render(<App />)
    expect(await screen.findByText(/Для просмотра заявок необходимо разрешение/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Добро пожаловать, Тестовый оператор/ })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Мой доступ/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Заявки/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: /Мой профиль: Тестовый оператор/ }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Мой профиль' })).toBeInTheDocument())
    expect(screen.queryByText('Управление учётными записями')).not.toBeInTheDocument()
  })

  it('does not replace a failed session lookup with a login form', async () => {
    vi.mocked(authApi.me).mockRejectedValue(new ApiError(503, 'not_ready'))
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Не удалось открыть рабочее пространство' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Вход в систему' })).not.toBeInTheDocument()
  })

  it('hides cached private content when a session is later revoked', async () => {
    vi.mocked(authApi.me)
      .mockResolvedValueOnce(operator)
      .mockRejectedValue(new ApiError(401, 'unauthorized'))
    render(<App />)
    expect(await screen.findByRole('heading', { name: /Добро пожаловать/ })).toBeInTheDocument()
    sessionStorage.setItem(subscriberSessionKey, JSON.stringify({ query: 'synthetic' }))
    await queryClient.invalidateQueries({ queryKey: ['session', 0] })
    expect(await screen.findByRole('heading', { name: 'Вход в систему' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /Добро пожаловать/ })).not.toBeInTheDocument()
    expect(sessionStorage.getItem(subscriberSessionKey)).toBeNull()
  })

  it('clears private query state after confirmed logout', async () => {
    vi.mocked(authApi.me)
      .mockResolvedValueOnce(operator)
      .mockRejectedValue(new ApiError(401, 'unauthorized'))
    vi.mocked(authApi.logout).mockResolvedValue({ status: 'logged_out' })
    render(<App />)
    expect(await screen.findByRole('heading', { name: /Добро пожаловать/ })).toBeInTheDocument()
    const logout = screen.getByRole('button', { name: 'Выйти' })
    expect(logout.closest('.topbar')).not.toBeNull()
    expect(document.querySelector('.shell-footer')).toBeNull()
    sessionStorage.setItem(subscriberSessionKey, JSON.stringify({ query: 'synthetic' }))
    fireEvent.click(logout)
    expect(await screen.findByRole('heading', { name: 'Вход в систему' })).toBeInTheDocument()
    expect(queryClient.getQueryData(['session', 0])).toBeUndefined()
    expect(sessionStorage.getItem(subscriberSessionKey)).toBeNull()
  })
})
