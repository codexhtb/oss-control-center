import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowRight, Clock3, Search } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { formatDate, statusLabel, ticketTitle } from '../features/tickets/presentation'
import { ticketApi } from '../features/tickets/ticket-api'
import { MonitoringReport } from '../features/tickets/MonitoringReport'
import { SubscriberOnuCard } from '../features/tickets/OnuCard'
import { SubscriberFinance } from '../features/tickets/SubscriberFinance'
import { SubscriberServices } from '../features/tickets/SubscriberServices'
import { SubscriberCabinet } from '../features/tickets/SubscriberCabinet'
import type { DataQuality, FieldOrigin, SubscriberCard, SubscriberConnectionCard, SubscriberIpRow, SubscriberService } from '../features/tickets/types'
import { configuredIpv4, formatSubscriberAddress } from '../features/tickets/subscriber-presentation'
import type { MeResponse } from '../shared/api/types'
import { ApiError, errorText } from '../shared/api/client'
import { Button } from '../shared/ui/Button'
import { Notice } from '../shared/ui/Notice'
import { clearSubscriberSession, readSubscriberSession, saveSubscriberSession, subscriberTab, type SubscriberTab } from '../features/subscribers/subscriber-session'

const qualityLabel: Record<Exclude<DataQuality, 'KNOWN'>, string> = {
  UNKNOWN: 'Неизвестно', STALE: 'Устарело',
  CONFLICT: 'Противоречие', UNAVAILABLE: 'Недоступно',
}

function Origin({ meta }: { meta?: FieldOrigin }) {
  if (!meta || meta.quality === 'KNOWN') return null
  if (meta.quality === 'STALE') return <span className="origin-chip origin-chip--stale" title={`${meta.source} · ${formatDate(meta.observed_at)}`}>Устарело</span>
  return <span className={`origin-chip origin-chip--${meta.quality.toLowerCase()}`} title={`${meta.source} · ${formatDate(meta.observed_at)}`}>{qualityLabel[meta.quality]}</span>
}

function Fact({ label, value, meta }: { label: string; value: string | number | null | undefined; meta?: FieldOrigin }) {
  const missing = value === null || value === undefined || value === ''
  return <div className="subscriber-fact"><span>{label}</span><strong title={missing ? 'Нет подтверждённых данных' : undefined}>{missing ? meta?.quality === 'UNAVAILABLE' ? 'Источник недоступен' : '—' : value}</strong>{(!missing || meta?.quality === 'CONFLICT' || meta?.quality === 'STALE') && <Origin meta={meta} />}</div>
}

function reliable(meta?: FieldOrigin) {
  return meta?.quality === 'KNOWN' || meta?.quality === 'STALE'
}

function money(value: string | null, currency?: string | null) {
  if (value === null) return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return null
  const formatted = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(parsed)
  return currency ? `${formatted} ${currency}` : formatted
}

function internetBillingStatus(value?: number | null) {
  if (value === 1) return 'Интернет включён в NetUP'
  if (value === 0) return 'Интернет отключён в NetUP'
  return 'Не удалось определить'
}

function systemBlockConfirmed(value?: number | null) {
  return value === 256 || value === 768 || value === 1280 || value === 1792
}

function ServiceRow({ service }: { service: SubscriberService }) {
  const distinctTariff = service.tariff_name && service.tariff_name.trim().toLocaleLowerCase() !== service.name?.trim().toLocaleLowerCase()
  return <article className="service-row"><div><h3>{service.name || 'Услуга без названия'}</h3>{distinctTariff && <span>Тариф: {service.tariff_name} <Origin meta={service.field_meta.tariff_name} /></span>}<details className="subscriber-technical"><summary>Технические данные</summary><span>ЛС {service.account_id || 'неизвестен'} · ID связи {service.service_id}</span></details></div><div className="service-row__state"><span>{service.billing_active === true ? 'Связь услуги действует в биллинге' : 'Состояние не определено'}</span><Origin meta={service.field_meta.billing_active} /><span>Блокировка услуги: {service.billing_blocked === null ? 'неизвестна' : service.billing_blocked ? 'да' : 'нет'}</span><Origin meta={service.field_meta.billing_blocked} /></div></article>
}

function ConnectionBlock({ connection, service, lookupId, canCheck }: { connection: SubscriberConnectionCard; service: string; lookupId: string; canCheck: boolean }) {
  const check = useMutation({ mutationFn: () => ticketApi.checkSubscriber(lookupId, connection.connection_snapshot_id) })
  const addresses = configuredIpv4(connection.ip_groups.flatMap((group) => group.rows))
  const hasAutoPool = connection.ip_groups.some((group) => group.rows.some((row) => row.address_assignment === 'AUTO_POOL'))
  return <article className="subscriber-service">
    <div className="subscriber-service__head"><div><span className="eyebrow">ПОДКЛЮЧЕНИЕ · {service}</span><h3>{connection.device || 'Устройство неизвестно'}</h3></div><Origin meta={connection.field_meta.device} /></div>
    <div className="subscriber-facts subscriber-facts--three">
      <Fact label="Тип доступа" value={connection.access_type} meta={connection.field_meta.access_type} />
      <Fact label="Порт" value={connection.port} meta={connection.field_meta.port} />
      <Fact label="VLAN" value={connection.vlan} meta={connection.field_meta.vlan} />
      <Fact label="ONU" value={connection.onu_id} meta={connection.field_meta.onu_id} />
      <Fact label="IPv4 в конфигурации NetUP" value={addresses.length ? addresses.join(', ') : 'IP не определён'} meta={connection.ip_groups.flatMap((group) => group.rows).find((row) => row.configured_ipv4)?.field_meta.configured_ipv4} />
      {hasAutoPool && <Fact label="Текущий динамический IP" value="IP не определён · нужна активная DHCP/RADIUS-сессия" />}
    </div>
    <details className="subscriber-technical"><summary>IP-группы и исходные записи</summary>{connection.ip_groups.map((group) => <div key={group.group_id} className="ip-group"><h4>IP-группа {group.group_id} <span>{group.rows.length} записей</span></h4>
      <div className="table-scroll"><table className="subscriber-table"><thead><tr><th>Запись</th><th>Адресация</th><th>DHCP</th><th>Коммутатор</th><th>Порт</th><th>VLAN</th></tr></thead><tbody>
        {group.rows.map((row: SubscriberIpRow) => <tr key={row.row_id}>
          <td>{row.row_id}</td>
          <td>{row.configured_ipv4 && row.configured_prefix_length !== null && row.configured_prefix_length !== undefined ? <>{row.configured_ipv4}/{row.configured_prefix_length} <Origin meta={row.field_meta.configured_ipv4} /></> : row.address_assignment === 'AUTO_POOL' ? '[Авто]' : 'IP не определён'}</td>
          <td>{row.dhcp_pool_id ? <>Пул {row.dhcp_pool_id} <Origin meta={row.field_meta.dhcp_pool_id} /></> : 'Пул не задан'}</td>
          <td>{row.device || '—'} {row.device && <Origin meta={row.field_meta.device} />}</td>
          <td>{row.port_id || '—'} {row.port_id && <Origin meta={row.field_meta.port_id} />}</td>
          <td>{row.vlan_id || '—'} {row.vlan_id && <Origin meta={row.field_meta.vlan_id} />}</td>
        </tr>)}
      </tbody></table></div>
    </div>)}</details>
    {canCheck && <div className="monitoring-action"><Button variant="secondary" disabled={check.isPending} onClick={() => check.mutate()}>{check.isPending ? 'Проверяем…' : 'Проверить подключение'}</Button></div>}
    {check.isError && <Notice tone="error">{errorText(check.error)}</Notice>}
    {check.data && <MonitoringReport report={check.data} />}
    {canCheck && connection.access_type !== 'ETHERNET' && <SubscriberOnuCard lookupId={lookupId} connectionId={connection.connection_snapshot_id} />}
  </article>
}

function SubscriberDetails({ card, session, tab, setTab }: { card: SubscriberCard; session: MeResponse; tab: SubscriberTab; setTab: (tab: SubscriberTab) => void }) {
  const [selectedService, setSelectedService] = useState<{ id: number; name: string } | null>(null)
  const [historyPage, setHistoryPage] = useState(1)
  const history = useQuery({ queryKey: ['subscriber-tickets', card.lookup_id, historyPage], queryFn: ({ signal }) => ticketApi.subscriberTickets(card.lookup_id, historyPage, signal) })
  const subscriber = card.subscriber
  const serviceNames = new Map(card.services.map((service) => [service.service_id, service.name || `Услуга ${service.service_id}`]))
  const sourceDate = subscriber.field_meta.billing_account?.observed_at || card.fetched_at
  const canCreate = session.permissions.includes('tickets.create')
  const canReadFinance = session.permissions.includes('subscribers.finance.read')
  const billingAccount = card.accounts.find((account) => account.account_id === subscriber.billing_account)
  const intStatus = reliable(billingAccount?.field_meta.int_status) ? billingAccount?.int_status : null
  const blockingCode = reliable(billingAccount?.field_meta.is_blocked) ? billingAccount?.is_blocked : null
  const systemBlocked = systemBlockConfirmed(blockingCode)
  const accessReason = systemBlocked ? 'Системная блокировка' : intStatus === 0 ? 'Причина отключения не установлена' : blockingCode === 16 || blockingCode === 48 ? 'Тип блокировки не определён' : null
  const financial = card.financial_accounts.find((account) => account.account_id === subscriber.billing_account)
  const verifiedCurrency = financial?.currency && reliable(financial.field_meta.currency) ? financial.currency : null
  const balance = financial?.balance === null || financial?.balance === undefined ? null : Number(financial.balance)
  const credit = financial?.credit === null || financial?.credit === undefined ? null : Number(financial.credit)
  const available = financial && balance !== null && credit !== null && Number.isFinite(balance) && Number.isFinite(credit) && reliable(financial.field_meta.balance) && reliable(financial.field_meta.credit)
    ? String(balance + credit) : null
  const createUrl = `/tickets/new?lookup=${encodeURIComponent(card.lookup_id)}`
  const firstConnection = card.connections[0]
  const connectedServiceIds = new Set(card.connections.map((connection) => connection.service_id).filter(Boolean))
  const servicesWithConnection = card.services.filter((service) => connectedServiceIds.has(service.service_id))
  const otherServices = card.services.filter((service) => !connectedServiceIds.has(service.service_id))
  const tabs: Array<{ id: typeof tab; label: string }> = [
    { id: 'overview', label: 'Обзор' }, { id: 'services', label: 'Услуги' },
    ...(canReadFinance ? [{ id: 'payments' as const, label: 'Платежи' }] : []),
    { id: 'connections', label: 'Подключения' }, { id: 'tickets', label: 'Обращения' },
  ]
  return <>
    <div className="subscriber-heading"><div><p className="eyebrow">АБОНЕНТ · {card.source}</p><h1>{subscriber.full_name || subscriber.organization_name || 'Имя неизвестно'}</h1><div className="subscriber-heading__meta"><span>ЛС {subscriber.billing_account}</span><span><Clock3 size={14} /> Данные источника: {formatDate(sourceDate)}</span>{sourceDate !== card.fetched_at && <span>Прочитано OSS: {formatDate(card.fetched_at)}</span>}</div></div>
      {canCreate && <Link className="button button--primary" to={createUrl}>Создать заявку <ArrowRight size={16} /></Link>}
    </div>
    {subscriber.field_meta.billing_account?.quality === 'STALE' && <Notice tone="error">Данные лабораторной копии устарели. Сведения относятся к дате исходных данных NetUP.</Notice>}
    {card.is_expired && <Notice tone="error">Для создания заявки карточку нужно обновить повторным поиском.</Notice>}
    <nav className="subscriber-tabs" aria-label="Разделы карточки абонента">{tabs.map(({ id, label }) =>
      <button key={id} type="button" className={tab === id ? 'subscriber-tab subscriber-tab--active' : 'subscriber-tab'} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{label}</button>,
    )}</nav>
    {tab === 'overview' && <div className="subscriber-overview">
      <section className="subscriber-panel"><div className="subscriber-section-title"><h2>Контакты и адрес</h2><Origin meta={subscriber.field_meta.full_name} /></div>
        <div className="subscriber-facts"><Fact label="Адрес NetUP" value={formatSubscriberAddress(subscriber.actual_address, subscriber.house_number)} meta={subscriber.field_meta.actual_address} />{subscriber.email && <Fact label="E-mail" value={subscriber.email} meta={subscriber.field_meta.email} />}</div>
        {subscriber.contacts.length ? <div className="contact-list">{subscriber.contacts.map((contact, index) => <div key={`${contact.type}-${index}`}><span>{({ mobile: 'Мобильный', work: 'Рабочий', home: 'Домашний' })[contact.type]}</span><strong>{contact.value}</strong><Origin meta={{ source: card.source as 'MOCK' | 'NETUP', observed_at: contact.observed_at, quality: contact.quality }} /></div>)}</div> : <p className="muted">Контактные номера неизвестны</p>}
        {card.source === 'NETUP' && <SubscriberCabinet key={card.lookup_id} lookupId={card.lookup_id} canReadPassword={session.permissions.includes('subscribers.password.read')} />}
        <details className="subscriber-technical"><summary>Идентификаторы и договоры</summary>
          <div className="subscriber-facts"><Fact label="ID абонента" value={subscriber.subscriber_id} meta={subscriber.field_meta.subscriber_id} /><Fact label="Счета" value={card.accounts.map((account) => account.account_id).join(', ')} /><Fact label="Договоры" value={card.contracts.map((contract) => contract.label || contract.contract_id).join(', ')} meta={subscriber.field_meta.contracts} /></div>
        </details>
      </section>
      {canReadFinance && <section className="subscriber-panel subscriber-finance" aria-label="Финансы абонента"><div className="subscriber-section-title"><h2>Финансы</h2>{financial && <span className="subscriber-section-note">ЛС {financial.account_id}</span>}</div>
        {financial ? <><div className="subscriber-finance__values">
          <div className={balance !== null && balance < 0 ? 'subscriber-finance__value subscriber-finance__value--debt' : 'subscriber-finance__value'}><span>{balance !== null && balance < 0 ? 'Текущий баланс · задолженность' : 'Текущий баланс'}</span><strong>{money(financial.balance, verifiedCurrency) ?? 'Не удалось определить'}</strong>{financial.balance !== null && <Origin meta={financial.field_meta.balance} />}</div>
          <div className="subscriber-finance__value"><span>Кредитный лимит</span><strong>{money(financial.credit, verifiedCurrency) ?? 'Не удалось определить'}</strong>{financial.credit !== null && <Origin meta={financial.field_meta.credit} />}</div>
          <div className="subscriber-finance__value subscriber-finance__value--available"><span>Остаток с учётом кредита</span><strong>{money(available, verifiedCurrency) ?? 'Не удалось рассчитать'}</strong>{available !== null && <Origin meta={financial.field_meta.balance} />}</div>
        </div>{!verifiedCurrency && <p className="subscriber-limitation">Валюта источника не подтверждена. Значения показаны без обозначения валюты.</p>}</> : <p className="muted">Финансовые данные источника недоступны</p>}
      </section>}
      <section className="subscriber-panel"><div className="subscriber-section-title"><h2>Состояние доступа</h2></div>
        <div className={`subscriber-access subscriber-access--${systemBlocked ? 'blocked' : intStatus === 1 ? 'on' : intStatus === 0 ? 'off' : 'unknown'}`}>
          <strong>{internetBillingStatus(intStatus)} {intStatus !== null && <Origin meta={billingAccount?.field_meta.int_status} />}</strong>
          {accessReason && <span>{accessReason} <Origin meta={billingAccount?.field_meta.is_blocked} /></span>}
        </div>
        <details className="subscriber-technical"><summary>Данные NetUP и качество источника</summary><div className="subscriber-facts"><Fact label="int_status" value={billingAccount?.int_status} meta={billingAccount?.field_meta.int_status} /><Fact label="is_blocked" value={billingAccount?.is_blocked} meta={billingAccount?.field_meta.is_blocked} /></div></details>
        <p className="subscriber-limitation">Статус биллинга не является фактическим состоянием линии или оборудования. Сетевая доступность проверяется отдельно.</p>
      </section>
      <section className="subscriber-panel"><div className="subscriber-section-title"><h2>Техническая сводка</h2></div>
        {firstConnection ? <div className="subscriber-facts subscriber-facts--three"><Fact label="Устройство" value={firstConnection.device} meta={firstConnection.field_meta.device} /><Fact label="Порт" value={firstConnection.port} meta={firstConnection.field_meta.port} /><Fact label="VLAN" value={firstConnection.vlan} meta={firstConnection.field_meta.vlan} /></div> : <p className="muted">Подключение неизвестно</p>}
        {!!card.connections.length && <p className="muted">Подключений: {card.connections.length}. ONU, IP и измерения — во вкладке «Подключения».</p>}
      </section>
    </div>}
    {tab === 'services' && (canReadFinance && card.source === 'NETUP' ? <SubscriberServices lookupId={card.lookup_id} onCharges={(id, name) => { setSelectedService({ id, name }); setTab('payments') }} /> : <section className="subscriber-panel subscriber-panel--wide"><div className="subscriber-section-title"><h2>Услуги в источнике</h2><span className="subscriber-section-note">Снимок на дату источника</span></div>
      {card.services.length ? <div className="subscriber-service-groups">
        {servicesWithConnection.length > 0 && <div><h3>Со связанным подключением</h3><div className="service-list">{servicesWithConnection.map((service) => <ServiceRow key={service.service_id} service={service} />)}</div></div>}
        {otherServices.length > 0 && <div><h3>Остальные связи услуг</h3><div className="service-list">{otherServices.map((service) => <ServiceRow key={service.service_id} service={service} />)}</div></div>}
      </div> : <p className="muted">Сведения об услугах отсутствуют или недоступны</p>}
      <p className="subscriber-limitation">Текущая стоимость услуг и полный срок их действия здесь не показаны. Фактические начисления доступны во вкладке «Платежи».</p>
    </section>)}
    {tab === 'payments' && canReadFinance && <SubscriberFinance lookupId={card.lookup_id} showTechnical={session.user.role !== 'operator'} serviceLinkId={selectedService?.id} serviceName={selectedService?.name} onClearService={() => setSelectedService(null)} />}
    {tab === 'connections' && <section className="subscriber-panel subscriber-panel--wide"><div className="subscriber-section-title"><h2>Подключения</h2><span className="subscriber-section-note">Диагностика и измерение ONU имеют собственное время наблюдения</span></div>
      {card.connections.length ? <div className="connection-list">{card.connections.map((connection) => <ConnectionBlock key={connection.connection_snapshot_id} connection={connection} service={serviceNames.get(connection.service_id || '') || 'Услуга не установлена'} lookupId={card.lookup_id} canCheck={session.permissions.includes('diagnostics.run')} />)}</div> : <p className="muted">Данные о подключении неизвестны</p>}
    </section>}
    {tab === 'tickets' && <section className="subscriber-panel subscriber-panel--wide"><div className="subscriber-section-title"><h2>История обращений</h2><span className="subscriber-section-note">Связанные заявки по этому абоненту</span></div>
      {history.isPending ? <p role="status" className="muted">Загружаем обращения…</p> : history.isError ? <Notice tone="error">{errorText(history.error)}</Notice> : history.data?.items.length ? <><div className="table-scroll"><table className="subscriber-table"><thead><tr><th>Номер</th><th>Тема</th><th>Статус</th><th>Исполнитель</th><th>Создана</th></tr></thead><tbody>{history.data.items.map((ticket) => <tr key={ticket.id}><td><Link to={`/tickets/${ticket.id}`}>#{ticket.number}</Link></td><td>{ticketTitle(ticket.subject)}</td><td>{statusLabel[ticket.status]}</td><td>{ticket.assigned_engineer_name || 'Не назначен'}</td><td>{formatDate(ticket.created_at)}</td></tr>)}</tbody></table></div><div className="subscriber-pagination"><Button variant="quiet" disabled={historyPage <= 1} onClick={() => setHistoryPage(historyPage - 1)}>Назад</Button><span>{historyPage} / {Math.ceil(history.data.total / history.data.size)}</span><Button variant="quiet" disabled={historyPage * history.data.size >= history.data.total} onClick={() => setHistoryPage(historyPage + 1)}>Далее</Button></div></> : <p className="muted">Связанных обращений пока нет</p>}
      {canCreate && <Link className="button button--secondary" to={createUrl}>Создать обращение</Link>}
    </section>}
  </>
}

export function SubscriberPage({ session }: { session: MeResponse }) {
  const { lookupId: routeLookupId } = useParams()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [remembered, setRemembered] = useState(() => readSubscriberSession(session.user.id))
  const clearing = useRef(false)
  const lookupId = clearing.current ? undefined : routeLookupId || remembered?.lookupId || undefined
  const [query, setQuery] = useState(remembered?.query || '')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const requestedTab = subscriberTab(params.get('tab') ?? (lookupId === remembered?.lookupId ? remembered?.tab : 'overview'))
  const tab = requestedTab === 'payments' && !session.permissions.includes('subscribers.finance.read') ? 'overview' : requestedTab
  const setTab = (next: SubscriberTab) => setParams({ tab: next }, { replace: true })
  const mounted = useRef(false)
  const generation = useRef(0)
  const opened = useRef<SubscriberCard | null>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (!routeLookupId) clearing.current = false
    if (!routeLookupId && lookupId) navigate(`/subscribers/${lookupId}?tab=${tab}`, { replace: true })
  }, [routeLookupId, lookupId, tab, navigate])
  useEffect(() => {
    const state = { userId: session.user.id, lookupId: lookupId || null, query, tab }
    saveSubscriberSession(state)
    setRemembered(state)
  }, [session.user.id, lookupId, query, tab])
  const search = useMutation({ mutationFn: ticketApi.searchSubscribers })
  const lookup = useMutation({
    mutationFn: ticketApi.lookup,
    onMutate: () => generation.current,
    onSuccess: (fresh, _account, requestGeneration) => {
      if (!mounted.current || requestGeneration !== generation.current) return
      clearing.current = false
      opened.current = fresh
      setSubmittedQuery('')
      navigate(`/subscribers/${fresh.lookup_id}?tab=overview`)
    },
  })
  const card = useQuery({
    queryKey: ['subscriber', lookupId],
    queryFn: async ({ signal }) => {
      // Search already fetched NetUP. Every later entry (including F5) must do so again:
      // GET alone returns an immutable lookup snapshot, not the current balance.
      if (opened.current?.lookup_id === lookupId) {
        const fresh = opened.current
        opened.current = null
        return fresh
      }
      const snapshot = await ticketApi.getLookup(lookupId!, signal)
      signal.throwIfAborted()
      const fresh = await ticketApi.lookup(snapshot.subscriber.billing_account)
      signal.throwIfAborted()
      return fresh
    },
    enabled: !!lookupId,
    refetchOnMount: 'always',
  })
  function clearSearch() {
    // Router transitions can commit after local state: never persist the old URL again.
    clearing.current = true
    generation.current += 1
    opened.current = null
    clearSubscriberSession()
    setRemembered(null)
    setQuery('')
    setSubmittedQuery('')
    search.reset()
    lookup.reset()
    navigate('/subscribers', { replace: true })
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const normalized = query.trim().replace(/\s+/g, ' ')
    if (!normalized || search.isPending || lookup.isPending) return
    setSubmittedQuery(normalized)
    search.mutate(normalized)
  }
  const results = submittedQuery && submittedQuery === query.trim().replace(/\s+/g, ' ') ? search.data : null
  return <div className="page desk-page subscriber-page">
    <form className="subscriber-search" onSubmit={submit}><label className="field" htmlFor="subscriber-account"><span>ФИО, логин или лицевой счёт</span><input id="subscriber-account" name="subscriber_query" value={query} onChange={(event) => { setQuery(event.target.value); setSubmittedQuery('') }} maxLength={100} autoComplete="off" placeholder="Введите ФИО, логин или ЛС" /></label><Button type="submit" variant="primary" icon={<Search size={16} />} disabled={!query.trim() || search.isPending || lookup.isPending}>{search.isPending ? 'Поиск…' : 'Найти'}</Button>{(query || lookupId) && <Button type="button" variant="quiet" onClick={clearSearch}>Очистить поиск</Button>}</form>
    {search.isPending && <p role="status" className="muted">Ищем абонентов в NetUP…</p>}
    {search.isError && submittedQuery && <Notice tone="error">{search.error instanceof ApiError && search.error.status === 503 ? 'NetUP сейчас недоступен. Повторите поиск позже.' : errorText(search.error)}</Notice>}
    {results && <section className="subscriber-search-results" aria-label="Результаты поиска"><h2>Найденные абоненты</h2>
      {results.items.length === 0 ? <p className="muted">{submittedQuery.length < 3 && /\D/.test(submittedQuery) ? 'Для поиска по части ФИО или логина введите минимум 3 символа.' : 'Совпадений не найдено.'}</p> : <div className="subscriber-search-results__list">{results.items.map((item) => <div className="subscriber-search-result" key={item.subscriber_id}><div><strong>{item.full_name || 'ФИО не указано'}</strong><span>Логин: {item.login || 'не указан'}</span></div><div className="subscriber-search-result__accounts">{item.account_nos.map((account) => <Button key={account} variant="secondary" onClick={() => lookup.mutate(account)} disabled={lookup.isPending}>Открыть ЛС {account}</Button>)}</div></div>)}</div>}
      {results.has_more && <p className="muted">Показаны первые 20 абонентов. Уточните запрос.</p>}
    </section>}
    {lookup.isError && <Notice tone="error">{errorText(lookup.error)}</Notice>}
    {!lookupId && !submittedQuery && <div className="subscriber-empty"><Search size={28} /><h1>Subscriber 360</h1><p>Найдите абонента по ФИО, логину или лицевому счёту.</p></div>}
    {lookupId && (card.isPending || card.isFetching ? <p role="status" className="muted">Загружаем карточку…</p> : card.isError ? <Notice tone="error">Не удалось обновить данные абонента. {errorText(card.error)} <Button variant="quiet" onClick={() => void card.refetch()}>Повторить</Button></Notice> : card.data ? <SubscriberDetails key={card.data.lookup_id} card={card.data} session={session} tab={tab} setTab={setTab} /> : null)}
  </div>
}
