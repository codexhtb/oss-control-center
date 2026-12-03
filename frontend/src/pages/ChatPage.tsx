import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, Check, ChevronDown, LoaderCircle, MoreHorizontal, Pencil, Pin, Reply, Send, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useSearchParams } from 'react-router'
import { chatDeletedEvent, chatEditedEvent, chatMessageEvent } from '../features/chat/ChatRealtime'
import { chatApi, type ChatEmployee, type ChatMessage } from '../features/chat/chat-api'
import { errorText } from '../shared/api/client'
import type { User } from '../shared/api/types'

function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((item) => [item.id, item]))
  incoming.forEach((item) => {
    if ((byId.get(item.id)?.version ?? 1) <= (item.version ?? 1)) byId.set(item.id, item)
  })
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

function MessageBody({ message }: { message: ChatMessage }) {
  const mentions = new Map(message.mentions?.map((item) => [item.login.toLowerCase(), item]))
  return <>{message.body.split(/((?<![\w@])@[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}(?![\w@]))/g).map((part, index) => {
    const mention = part.startsWith('@') ? mentions.get(part.slice(1).toLowerCase()) : undefined
    return mention ? <span key={index} className="staff-chat__mention" title={mention.display_name} data-user-id={mention.user_id}>{part}</span> : part
  })}</>
}

const timeFormat = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' })
const dayFormat = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric' })

export function ChatPage({ user, canDelete = false }: { user: User; canDelete?: boolean }) {
  const client = useQueryClient()
  const [searchParams] = useSearchParams()
  const targetParam = searchParams.get('message')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [olderBefore, setOlderBefore] = useState<number | null>(null)
  const [newerAfter, setNewerAfter] = useState<number | null>(null)
  const newerRef = useRef<number | null>(null)
  const [body, setBody] = useState('')
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null)
  const [editing, setEditing] = useState<ChatMessage | null>(null)
  const savedDraft = useRef<{ body: string; reply: ChatMessage | null }>({ body: '', reply: null })
  const [menuId, setMenuId] = useState<number | null>(null)
  const [menuDown, setMenuDown] = useState(false)
  const [showPins, setShowPins] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [navigationError, setNavigationError] = useState<string | null>(null)
  const [navigating, setNavigating] = useState(false)
  const [highlight, setHighlight] = useState<number | null>(null)
  const [nearBottom, setNearBottom] = useState(true)
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null)
  const [mentionQuery, setMentionQuery] = useState('')
  const [mentionIndex, setMentionIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const bottomRef = useRef(true)
  const pendingScroll = useRef<{ height: number; top: number } | null>(null)
  const scrollTarget = useRef<number | null>(null)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const requestVersion = useRef(0)
  const lastRead = useRef(0)
  const deletedIds = useRef(new Set<number>())
  const sendAttempt = useRef<{ text: string; replyId: number | null; id: string } | null>(null)
  const pins = useQuery({ queryKey: ['chat', 'pins'], queryFn: ({ signal }) => chatApi.pins(signal), refetchInterval: 30_000 })
  const employees = useQuery({ queryKey: ['chat', 'employees', mentionQuery], queryFn: ({ signal }) => chatApi.employees(mentionQuery, signal), enabled: !!mention, staleTime: 30_000 })

  useEffect(() => {
    const timer = setTimeout(() => { setMentionQuery(mention?.query ?? ''); setMentionIndex(0) }, 150)
    return () => clearTimeout(timer)
  }, [mention?.query])
  useEffect(() => () => { if (highlightTimer.current) clearTimeout(highlightTimer.current) }, [])

  const markRead = useCallback((id: number) => {
    if (id <= lastRead.current || !bottomRef.current || newerRef.current) return
    lastRead.current = id
    void chatApi.markRead(id).then(() => client.invalidateQueries({ queryKey: ['chat', 'summary'] })).catch(() => { lastRead.current = 0 })
  }, [client])

  const refresh = useCallback(async (latest = false) => {
    const version = ++requestVersion.current
    try {
      const page = await chatApi.history()
      if (version !== requestVersion.current) return
      if (latest) {
        newerRef.current = null; setNewerAfter(null); bottomRef.current = true; setNearBottom(true)
        setMessages(page.items.filter((item) => !deletedIds.current.has(item.id)))
        setOlderBefore(page.next_before)
      } else if (!newerRef.current) {
        setMessages((current) => mergeMessages(current, page.items.filter((item) => !deletedIds.current.has(item.id))))
        setOlderBefore((current) => current ?? page.next_before)
      }
      setLoadError(null)
    } catch (error) { if (version === requestVersion.current) setLoadError(errorText(error)) }
    finally { setLoading(false) }
  }, [])

  const jumpTo = useCallback(async (id: number) => {
    setNavigationError(null); setMenuId(null)
    const present = listRef.current?.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
    bottomRef.current = false; setNearBottom(false)
    if (present) {
      present.scrollIntoView?.({ block: 'center', behavior: 'auto' })
      setHighlight(id)
    } else {
      const version = ++requestVersion.current
      setNavigating(true)
      try {
        const page = await chatApi.context(id)
        if (version !== requestVersion.current) return
        if (deletedIds.current.has(id)) { setNavigationError('Сообщение удалено или недоступно'); return }
        scrollTarget.current = id
        newerRef.current = page.next_after ?? null; setNewerAfter(page.next_after ?? null)
        setOlderBefore(page.next_before)
        pendingScroll.current = null
        setMessages(page.items.filter((item) => !deletedIds.current.has(item.id)))
        setHighlight(id)
      } catch { if (version === requestVersion.current) setNavigationError('Сообщение удалено, недоступно или не удалось загрузить. Попробуйте ещё раз.') }
      finally { if (version === requestVersion.current) setNavigating(false) }
    }
    if (highlightTimer.current) clearTimeout(highlightTimer.current)
    highlightTimer.current = setTimeout(() => setHighlight(null), 2600)
  }, [])

  useEffect(() => { if (targetParam && /^[1-9]\d*$/.test(targetParam) && Number.isSafeInteger(Number(targetParam))) { void jumpTo(Number(targetParam)); setLoading(false) } else void refresh() }, [targetParam, jumpTo, refresh])
  useEffect(() => {
    const receive = (event: Event) => {
      const item = (event as CustomEvent<ChatMessage>).detail
      if (deletedIds.current.has(item.id)) return
      setMessages((current) => {
        const loaded = current.some((message) => message.id === item.id)
        if (newerRef.current && !loaded && event.type !== chatEditedEvent) return current
        const next = event.type === chatEditedEvent && !loaded ? current : mergeMessages(current, [item])
        return next.map((message) => message.reply_to?.id === item.id
          ? { ...message, reply_to: { ...message.reply_to, body: item.body.slice(0, 160) } } : message)
      })
    }
    const receiveDeletion = (event: Event) => {
      const id = (event as CustomEvent<number>).detail
      deletedIds.current.add(id)
      setMessages((current) => current.filter((item) => item.id !== id).map((item) =>
        item.reply_to?.id === id ? { ...item, reply_to: { ...item.reply_to, body: null, deleted: true } } : item))
      setReplyTo((current) => current?.id === id ? null : current)
      setEditing((current) => { if (current?.id === id) { setNavigationError('Редактируемое сообщение удалено'); setBody(savedDraft.current.body); setReplyTo(savedDraft.current.reply); return null } return current })
    }
    window.addEventListener(chatMessageEvent, receive); window.addEventListener(chatEditedEvent, receive); window.addEventListener(chatDeletedEvent, receiveDeletion)
    const onFocus = () => { void refresh(); void pins.refetch() }
    window.addEventListener('focus', onFocus)
    return () => { window.removeEventListener(chatMessageEvent, receive); window.removeEventListener(chatEditedEvent, receive); window.removeEventListener(chatDeletedEvent, receiveDeletion); window.removeEventListener('focus', onFocus) }
  }, [refresh, pins.refetch])
  useEffect(() => {
    if (menuId === null) return
    const close = () => setMenuId(null)
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') close() }
    document.addEventListener('click', close); document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', escape) }
  }, [menuId])
  // Only visible Aurora bubbles animate; off-screen history has no running effects.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
      (entry.target as HTMLElement).dataset.visible = String(entry.isIntersecting)
    }), { root: listRef.current })
    listRef.current?.querySelectorAll('.staff-chat__aurora').forEach((item) => observer.observe(item))
    return () => observer.disconnect()
  }, [messages])

  useEffect(() => {
    const list = listRef.current
    if (!list || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (bottomRef.current && !newerRef.current) list.scrollTop = list.scrollHeight
    })
    observer.observe(list)
    const column = list.querySelector('.staff-chat__column')
    if (column) observer.observe(column)
    return () => observer.disconnect()
  }, [])

  const newestId = messages.at(-1)?.id ?? 0
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 120)}px`
  }, [body])
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    if (scrollTarget.current) {
      list.querySelector<HTMLElement>(`[data-message-id="${scrollTarget.current}"]`)?.scrollIntoView?.({ block: 'center' })
      scrollTarget.current = null
    } else if (pendingScroll.current) {
      list.scrollTop = list.scrollHeight - pendingScroll.current.height + pendingScroll.current.top
      pendingScroll.current = null
    } else if (bottomRef.current) list.scrollTop = list.scrollHeight
    if (bottomRef.current && newestId) markRead(newestId)
  }, [messages, newestId, markRead])

  const onScroll = () => {
    const list = listRef.current
    if (!list) return
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80
    bottomRef.current = atBottom; setNearBottom(atBottom)
    if (atBottom && newestId) markRead(newestId)
  }
  const loadPage = async (newer = false) => {
    const list = listRef.current
    const cursor = newer ? newerAfter : olderBefore
    if (!cursor || !list || loadingOlder) return
    setLoadingOlder(true)
    const version = requestVersion.current
    if (!newer) pendingScroll.current = { height: list.scrollHeight, top: list.scrollTop }
    try {
      const page = newer ? await chatApi.newer(cursor) : await chatApi.history(cursor)
      if (version !== requestVersion.current) return
      setMessages((current) => mergeMessages(current, page.items.filter((item) => !deletedIds.current.has(item.id))))
      if (newer) { newerRef.current = page.next_after ?? null; setNewerAfter(page.next_after ?? null) }
      else setOlderBefore(page.next_before)
      setLoadError(null)
    } catch (error) { pendingScroll.current = null; setLoadError(errorText(error)) }
    finally { setLoadingOlder(false) }
  }

  const acceptMessage = (item: ChatMessage) => {
    sendAttempt.current = null
    if (newerRef.current) { void refresh(true); return }
    bottomRef.current = true; setNearBottom(true)
    setMessages((current) => mergeMessages(current, [item]))
    void client.invalidateQueries({ queryKey: ['chat', 'summary'] })
  }
  const send = useMutation({
    mutationFn: ({ text, id, replyId }: { text: string; id: string; replyId: number | null }) => replyId ? chatApi.send(text, id, replyId) : chatApi.send(text, id),
    onSuccess: acceptMessage,
  })
  const edit = useMutation({
    mutationFn: ({ message, text }: { message: ChatMessage; text: string }) => chatApi.edit(message.id, text, message.version ?? 1),
    onSuccess: (item) => {
      setMessages((current) => mergeMessages(current, [item])); setEditing(null)
      setBody(savedDraft.current.body); setReplyTo(savedDraft.current.reply)
      void client.invalidateQueries({ queryKey: ['chat', 'pins'] })
    },
  })
  const pin = useMutation({ mutationFn: ({ id, pinned }: { id: number; pinned: boolean }) => chatApi.pin(id, pinned), onSuccess: () => { void client.invalidateQueries({ queryKey: ['chat', 'pins'] }) } })
  const remove = useMutation({
    mutationFn: (id: number) => chatApi.remove(id),
    onSuccess: (_, id) => {
      window.dispatchEvent(new CustomEvent(chatDeletedEvent, { detail: id }))
      void client.invalidateQueries({ queryKey: ['chat'] })
    },
  })
  const submit = () => {
    const text = body.trim()
    if (!text || text.length > 2000 || send.isPending || edit.isPending) return
    if (editing) { edit.mutate({ message: editing, text }); return }
    const replyId = replyTo?.id ?? null
    if (!sendAttempt.current || sendAttempt.current.text !== text || sendAttempt.current.replyId !== replyId) sendAttempt.current = { text, replyId, id: crypto.randomUUID() }
    send.mutate(sendAttempt.current, { onSuccess: () => {
      setBody((current) => current === body ? '' : current)
      setReplyTo((current) => current?.id === replyId ? null : current); setMention(null)
    } })
  }
  const updateMention = (text: string, caret: number) => {
    const found = /(?:^|\s)@([a-zA-Zа-яА-ЯёЁ0-9._-]{0,64})$/.exec(text.slice(0, caret))
    setMention(found ? { start: caret - found[1]!.length - 1, end: caret, query: found[1]! } : null)
  }
  const chooseMention = (employee: ChatEmployee) => {
    if (!mention) return
    const prefix = `${body.slice(0, mention.start)}@${employee.login} `
    setBody(prefix + body.slice(mention.end)); setMention(null)
    requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.setSelectionRange(prefix.length, prefix.length) })
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (mention && employees.data?.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setMentionIndex((index) => (index + (event.key === 'ArrowDown' ? 1 : -1) + employees.data!.length) % employees.data!.length); return }
      if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); chooseMention(employees.data[mentionIndex] ?? employees.data[0]!); return }
    }
    if (event.key === 'Escape') { setMention(null); return }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit() }
  }
  const cancelEdit = () => { setEditing(null); setBody(savedDraft.current.body); setReplyTo(savedDraft.current.reply); edit.reset(); setMention(null) }

  let previousDay = ''
  let previousMessage: ChatMessage | null = null
  return <section className="staff-chat" aria-label="Общий чат сотрудников">
    <header className="staff-chat__header"><h1>Общий чат</h1><span>Команда OSS</span></header>
    {pins.data && pins.data.items.length > 0 && <div className="staff-chat__pins">
      <button className="staff-chat__pin-preview" type="button" onClick={() => void jumpTo(pins.data!.items[0]!.id)}><Pin size={16} /><span><strong>Закреплено · {pins.data.items[0]!.sender_name}</strong><span>{pins.data.items[0]!.body}</span></span></button>
      <button type="button" className="staff-chat__pin-list-toggle" aria-expanded={showPins} onClick={() => setShowPins(!showPins)} aria-label="Список закреплённых сообщений">{pins.data.items.length}<ChevronDown size={16} /></button>
      {showPins && <div className="staff-chat__pin-list" aria-label="Закреплённые сообщения">{pins.data.items.map((item) => <div key={item.id}><button type="button" onClick={() => { setShowPins(false); void jumpTo(item.id) }}><strong>{item.sender_name}</strong><span>{item.body}</span></button>{pins.data.can_manage && <button type="button" aria-label={`Открепить сообщение ${item.id}`} onClick={() => pin.mutate({ id: item.id, pinned: false })}><X size={16} /></button>}</div>)}</div>}
    </div>}
    {(navigationError || navigating || pin.isError) && <div className="staff-chat__navigation" role={navigationError || pin.isError ? 'alert' : 'status'}>{navigating ? 'Ищем сообщение…' : navigationError || errorText(pin.error)}<button type="button" aria-label="Закрыть сообщение" onClick={() => { setNavigationError(null); pin.reset() }}><X size={14} /></button></div>}
    <div className="staff-chat__history">
      <div className="staff-chat__timeline" ref={listRef} onScroll={onScroll} role="log" aria-live="polite" aria-relevant="additions">
        <div className="staff-chat__column">
        {olderBefore && <button className="staff-chat__older" type="button" onClick={() => void loadPage()} disabled={loadingOlder}>{loadingOlder ? 'Загружаем…' : 'Показать ранние сообщения'}</button>}
        {loading && <div className="staff-chat__state"><LoaderCircle className="spin" size={22} /> Загружаем переписку…</div>}
        {!loading && messages.length === 0 && !loadError && <div className="staff-chat__empty"><strong>Переписка начинается здесь</strong><span>Напишите первое сообщение команде.</span></div>}
        {loadError && <div className="staff-chat__state" role="alert">Не удалось загрузить переписку: {loadError} <button type="button" onClick={() => void refresh(true)}>Повторить</button></div>}
        {remove.isError && <div className="staff-chat__moderation-error" role="alert">Не удалось удалить сообщение: {errorText(remove.error)}</div>}
        {messages.map((message) => {
          const own = message.sender_id === user.id
          const day = dayFormat.format(new Date(message.created_at))
          const showDay = day !== previousDay
          const grouped = !showDay && previousMessage !== null && previousMessage.sender_id === message.sender_id && new Date(message.created_at).getTime() - new Date(previousMessage.created_at).getTime() < 300_000
          previousDay = day; previousMessage = message
          const aurora = message.sender_login === 'nik' ? 'emerald' : message.sender_login === 'bezhan' ? 'sapphire' : null
          return <div key={message.id}>
            {showDay && <div className="staff-chat__date"><span>{day}</span></div>}
            <article data-message-id={message.id} className={`staff-chat__message ${own ? 'staff-chat__message--own' : ''} ${grouped ? 'staff-chat__message--grouped' : ''} ${aurora ? `staff-chat__aurora staff-chat__aurora--${aurora}` : ''} ${highlight === message.id ? 'staff-chat__message--highlight' : ''}`} onContextMenu={(event) => { event.preventDefault(); setMenuDown(event.currentTarget.getBoundingClientRect().top - (listRef.current?.getBoundingClientRect().top ?? 0) < 160); setMenuId(message.id) }}>
              {!own && !grouped && <div className="staff-chat__avatar" aria-hidden="true">{message.sender_name.trim().slice(0, 1).toLocaleUpperCase('ru')}</div>}
              <div className="staff-chat__bubble">
                {!grouped && <div className="staff-chat__meta"><strong>{own && !aurora ? 'Вы' : message.sender_name}</strong><time dateTime={message.created_at}>{timeFormat.format(new Date(message.created_at))}</time></div>}
                {message.reply_to && <button type="button" className="staff-chat__quoted" disabled={message.reply_to.deleted} aria-label={`К сообщению ${message.reply_to.id} от ${message.reply_to.sender_name}`} onClick={() => void jumpTo(message.reply_to!.id)}><strong>{message.reply_to.sender_name}</strong><span>{message.reply_to.deleted ? 'Сообщение удалено' : message.reply_to.body}</span></button>}
                <p><MessageBody message={message} />{grouped && <time className="staff-chat__inline-time" dateTime={message.created_at}>{timeFormat.format(new Date(message.created_at))}</time>}</p>
                {message.edited_at && <span className="staff-chat__edited" title={`Изменено ${dayFormat.format(new Date(message.edited_at))} в ${timeFormat.format(new Date(message.edited_at))}`}>изменено</span>}
              </div>
              <div className="staff-chat__actions">
                <button type="button" className="staff-chat__reply-action" aria-label={`Ответить на сообщение ${message.id} от ${message.sender_name}`} title="Ответить" onClick={() => { if (editing) cancelEdit(); setReplyTo(message); inputRef.current?.focus() }}><Reply size={15} /></button>
                <button type="button" className="staff-chat__menu-trigger" aria-label={`Действия с сообщением ${message.id}`} aria-expanded={menuId === message.id} onClick={(event) => { event.stopPropagation(); setMenuDown(event.currentTarget.getBoundingClientRect().top - (listRef.current?.getBoundingClientRect().top ?? 0) < 160); setMenuId(menuId === message.id ? null : message.id) }}><MoreHorizontal size={17} /></button>
                {menuId === message.id && <div className={`staff-chat__menu${menuDown ? ' staff-chat__menu--down' : ''}`} role="menu" aria-label="Действия с сообщением">
                  {own && <button type="button" role="menuitem" onClick={() => { if (!editing) savedDraft.current = { body, reply: replyTo }; setEditing(message); setBody(message.body); setReplyTo(null); edit.reset(); inputRef.current?.focus() }}><Pencil size={14} />Редактировать</button>}
                  {pins.data?.can_manage && <button type="button" role="menuitem" disabled={pin.isPending} onClick={() => pin.mutate({ id: message.id, pinned: !pins.data?.items.some((item) => item.id === message.id) })}><Pin size={14} />{pins.data.items.some((item) => item.id === message.id) ? 'Открепить' : 'Закрепить'}</button>}
                  {canDelete && <button type="button" role="menuitem" aria-label={`Удалить сообщение ${message.id}`} disabled={remove.isPending} onClick={() => { if (window.confirm('Удалить сообщение из общего чата?')) remove.mutate(message.id) }}><Trash2 size={14} />Удалить</button>}
                  {!own && !canDelete && !pins.data?.can_manage && <span>Ответить можно кнопкой рядом</span>}
                </div>}
              </div>
            </article>
          </div>
        })}
        {newerAfter && <button className="staff-chat__older" type="button" disabled={loadingOlder} onClick={() => void loadPage(true)}>Показать следующие сообщения</button>}
        </div>
      </div>
      {(!nearBottom || newerAfter) && <button type="button" className="staff-chat__jump" onClick={() => { if (newerAfter) void refresh(true); else { const list = listRef.current; if (list) list.scrollTop = list.scrollHeight; onScroll() } }} aria-label="К последним сообщениям"><ArrowDown size={18} /></button>}
    </div>
    <form className="staff-chat__composer" onSubmit={(event) => { event.preventDefault(); submit() }}>
      {editing && <div className="staff-chat__reply-preview"><div><strong>Редактирование сообщения</strong><span>Изменения увидит вся команда</span></div><button type="button" aria-label="Отменить редактирование" onClick={cancelEdit}><X size={16} /></button></div>}
      {replyTo && <div className="staff-chat__reply-preview"><div><strong>Ответ для {replyTo.sender_name}</strong><span>{replyTo.body.slice(0, 160)}</span></div><button type="button" aria-label="Отменить ответ" onClick={() => setReplyTo(null)}><X size={16} /></button></div>}
      {mention && <div id="staff-chat-mentions" className="staff-chat__suggestions" role="listbox" aria-label="Упоминание сотрудника">{employees.isPending ? <span>Поиск сотрудников…</span> : employees.isError ? <span>Не удалось загрузить сотрудников</span> : employees.data?.length ? employees.data.map((employee, index) => <button type="button" role="option" id={`mention-${index}`} aria-selected={index === mentionIndex} key={employee.id} onMouseDown={(event) => event.preventDefault()} onClick={() => chooseMention(employee)}><strong>{employee.display_name}</strong><span>@{employee.login}</span></button>) : <span>Сотрудники не найдены</span>}</div>}
      <label className="sr-only" htmlFor="staff-chat-input">Сообщение</label>
      <textarea ref={inputRef} id="staff-chat-input" value={body} onChange={(event) => { setBody(event.target.value); updateMention(event.target.value, event.target.selectionStart) }} onClick={(event) => updateMention(body, event.currentTarget.selectionStart)} onKeyDown={onKeyDown} aria-controls={mention ? 'staff-chat-mentions' : undefined} aria-activedescendant={mention && employees.data?.length ? `mention-${mentionIndex}` : undefined} maxLength={2000} rows={1} placeholder="Сообщение команде…" />
      <button type="submit" disabled={!body.trim() || send.isPending || edit.isPending} aria-label={editing ? 'Сохранить изменения' : 'Отправить сообщение'}>{editing ? <Check size={20} /> : <Send size={19} />}</button>
      <span className="staff-chat__hint">Enter — {editing ? 'сохранить' : 'отправить'} · Shift+Enter — новая строка · @ — упомянуть</span>
      {(send.isError || edit.isError) && <div className="staff-chat__send-error" role="alert">{errorText(editing ? edit.error : send.error)}. Текст сохранён для повтора.</div>}
    </form>
  </section>
}
