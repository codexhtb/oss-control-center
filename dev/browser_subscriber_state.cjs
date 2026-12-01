/* DEV UI acceptance with synthetic subscriber responses; never reads real secrets. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { chromium } = require('playwright')
const origin = process.env.OSS_BROWSER_ORIGIN || 'https://172.17.7.2:9443'
const production = origin === 'https://sd.oss-ab.net'
const key = '00000000-0000-4000-8000-000000000001'
const stamp = new Date().toISOString()
const fixture = {
  lookup_id: key, source: 'NETUP', fetched_at: stamp,
  expires_at: '2999-01-01T00:00:00Z', is_expired: false,
  subscriber: { subscriber_id: '101', billing_account: '202', full_name: 'Тестовый абонент',
    organization_name: null, phone: null, contacts: [], email: null,
    actual_address: null, house_number: null, field_meta: {} },
  accounts: [], financial_accounts: [], contracts: [], services: [], connections: [],
  technical_state: 'UNKNOWN',
}
let stage = 'start'
async function main() {
  assert.ok(production || origin === 'https://172.17.7.2:9443')
  const users = production ? {} : JSON.parse(fs.readFileSync('/run/dev-users.json', 'utf8'))
  const browser = await chromium.launch({ headless: true })
  try {
    for (const login of production ? ['synthetic-operator'] : ['dev-operator', 'dev-engineer']) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
      try {
        if (production) await context.addCookies([{ name: 'oss_csrf', value: 'synthetic-browser-csrf', url: origin, secure: true, sameSite: 'Lax' }])
        const page = await context.newPage()
        const errors = []
        let lookups = 0
        let financeLookup = null
        let loggedOut = false
        page.on('pageerror', (error) => errors.push(error.name))
        if (production) {
          // Production shell/assets are real; all subscriber/session data is synthetic.
          await page.route('**/api/v1/auth/me', (route) => route.fulfill({ status: loggedOut ? 401 : 200, contentType: 'application/json', body: JSON.stringify({ user: { id: key, login, display_name: 'Synthetic operator', role: 'operator', is_active: true }, permissions: ['subscribers.read', 'subscribers.finance.read', 'tickets.create'] }) }))
          await page.route('**/api/v1/auth/logout', async (route) => {
            loggedOut = true
            await route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"logged_out"}' })
          })
        }
        await page.route('**/api/v1/subscriber-lookups**', async (route) => {
          const path = new URL(route.request().url()).pathname
          let body
          if (path.endsWith('/search')) body = { items: [{ subscriber_id: '101', full_name: 'Тестовый абонент', login: 'synthetic-login', account_nos: ['202'] }], has_more: false }
          else if (path === '/api/v1/subscriber-lookups') {
            lookups++
            body = { ...fixture, lookup_id: `00000000-0000-4000-8000-${String(lookups).padStart(12, '0')}` }
          } else if (path.endsWith('/finance')) {
            financeLookup = path.split('/')[4]
            body = { summary: { cash: '1', charges: '2', credit: '0', adjustments: '0', unclassified_negative: '0' }, currency: 'RUR', items: [], total: 0, page: 1, size: 30 }
          } else if (path.endsWith('/cabinet')) body = { login: 'synthetic-login', password_available: false }
          else if (path.endsWith('/tickets') || path.endsWith('/services')) body = { items: [], total: 0, page: 1, size: 10 }
          else body = fixture
          await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(body) })
        })
        stage = `${login}: login`
        await page.goto(origin)
        if (!production) {
          await page.locator('#username').fill(login)
          await page.locator('#current-password').fill(users[login])
          await page.getByRole('button', { name: 'Войти', exact: true }).click()
        }
        await page.locator('.sidebar').getByRole('link', { name: 'Абоненты', exact: true }).click()
        stage = `${login}: search`
        await page.locator('#subscriber-account').fill('synthetic search')
        await page.getByRole('button', { name: 'Найти', exact: true }).click()
        await page.getByRole('button', { name: 'Открыть ЛС 202', exact: true }).click()
        await page.getByRole('heading', { name: 'Тестовый абонент', exact: true }).waitFor()
        assert.equal(lookups, 1)
        for (const label of ['Обзор', 'Услуги', 'Платежи', 'Подключения', 'Обращения']) {
          const target = page.locator('.subscriber-tabs').getByRole('button', { name: label, exact: true })
          if (!await target.count()) continue // Respect actual DEV personal permissions.
          stage = `${login}: ${label} return`
          await target.click()
          const before = lookups
          await page.locator('.topbar__user').click()
          await page.waitForURL('**/account')
          await page.locator('.sidebar').getByRole('link', { name: 'Абоненты', exact: true }).click()
          await page.getByRole('heading', { name: 'Тестовый абонент', exact: true }).waitFor()
          assert.equal(await target.getAttribute('aria-current'), 'page')
          assert.equal(await page.locator('#subscriber-account').inputValue(), 'synthetic search')
          assert.equal(lookups, before + 1)
          stage = `${login}: ${label} F5`
          await page.reload()
          await page.getByRole('heading', { name: 'Тестовый абонент', exact: true }).waitFor()
          assert.equal(await target.getAttribute('aria-current'), 'page')
          assert.equal(lookups, before + 2)
          if (label === 'Платежи') {
            await page.getByRole('heading', { name: 'Платежи и начисления', exact: true }).waitFor()
            await page.waitForFunction(() => !document.body.textContent.includes('Загружаем операции…'))
            assert.equal(financeLookup, `00000000-0000-4000-8000-${String(lookups).padStart(12, '0')}`)
          }
        }
        const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('oss.subscribers.session.v1')))
        assert.deepEqual(Object.keys(saved).sort(), ['lookupId', 'query', 'tab', 'userId'])
        stage = `${login}: clear`
        await page.getByRole('button', { name: 'Очистить поиск', exact: true }).click()
        await page.getByRole('heading', { name: 'Subscriber 360', exact: true }).waitFor()
        await page.reload()
        await page.getByRole('heading', { name: 'Subscriber 360', exact: true }).waitFor()
        assert.equal(await page.locator('#subscriber-account').inputValue(), '')
        stage = `${login}: logout`
        await page.getByRole('button', { name: 'Выйти', exact: true }).click()
        await page.getByRole('heading', { name: 'Вход в систему', exact: true }).waitFor()
        assert.equal(await page.evaluate(() => sessionStorage.getItem('oss.subscribers.session.v1')), null)
        assert.deepEqual(errors, [])
        console.log(`PASS ${production ? 'PROD assets / synthetic operator' : 'DEV ' + login}: search, tabs, navigation, F5, fresh lookup/payment ID, clear, logout; synthetic subscriber data`)
      } finally { await context.close() }
    }
  } finally { await browser.close() }
}
main().catch((error) => { console.error(`Subscriber state browser acceptance failed at ${stage}: ${error.name} (payload suppressed)`); process.exitCode = 1 })
