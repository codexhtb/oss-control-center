/* Mutating browser checks run ONLY against the isolated synthetic Aurora stack. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { chromium } = require('playwright')
const origin = 'https://sd.oss-ab.net'

async function main() {
  assert.equal(process.env.OSS_DISPOSABLE_DB, 'oss_chat_aurora_test')
  const credentials = JSON.parse(fs.readFileSync('/run/dev-users.json', 'utf8'))
  const browser = await chromium.launch({ headless: true })
  const contexts = []
  try {
    async function login(login, credential) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 980 } })
      contexts.push(context)
      const page = await context.newPage()
      await page.goto(origin)
      await page.locator('#username').fill(login)
      await page.locator('#current-password').fill(credentials[credential])
      await page.getByRole('button', { name: 'Войти', exact: true }).click()
      await page.getByRole('heading', { name: /Добро пожаловать/ }).waitFor()
      await page.goto(origin + '/chat')
      await page.locator('[data-message-id="300"]').waitFor()
      return { context, page }
    }
    async function request(actor, path, method = 'GET', data, expected = 200) {
      const cookies = await actor.context.cookies()
      const csrf = cookies.find((cookie) => cookie.name === 'oss_csrf')?.value
      const response = await actor.context.request.fetch(origin + path, {
        method, data, headers: { Origin: origin, 'X-CSRF-Token': csrf || '' },
      })
      assert.equal(response.status(), expected, `${method} ${path}: HTTP ${response.status()}`)
      return expected === 204 || expected === 403 ? null : response.json()
    }
    const engineer = await login('nik', 'dev-engineer')
    const operator = await login('dev-operator', 'dev-operator')
    const admin = await login('bezhan', 'dev-admin')
    const errors = []
    for (const { page } of [engineer, operator, admin]) page.on('pageerror', (error) => errors.push(error.message))
    // Stable identity styles are identical for the sender and observers.
    assert.ok(await engineer.page.locator('.staff-chat__message--own.staff-chat__aurora--emerald').count() > 0)
    assert.ok(await operator.page.locator('.staff-chat__aurora--sapphire').count() > 0)
    assert.ok(await admin.page.locator('.staff-chat__message--own.staff-chat__aurora--sapphire').count() > 0)
    const input = operator.page.getByLabel('Сообщение', { exact: true })
    await input.fill('@ni')
    await operator.page.getByRole('option', { name: /Инженер Aurora/ }).click()
    await input.press('End')
    await input.pressSequentially('Проверка упоминания Aurora')
    await operator.page.getByRole('button', { name: 'Отправить сообщение', exact: true }).click()
    await operator.page.locator('.staff-chat__bubble p').filter({ hasText: 'Проверка упоминания Aurora' }).waitFor()
    const latest = await request(operator, '/api/v1/chat/messages?limit=1')
    const mid = latest.items[0].id
    await engineer.page.getByRole('button', { name: 'Уведомления, непрочитанных: 1', exact: true }).click()
    await engineer.page.getByRole('button', { name: /Вас упомянули в чате/ }).click()
    await engineer.page.waitForURL(`**/chat?message=${mid}`)
    await engineer.page.locator(`[data-message-id="${mid}"].staff-chat__message--highlight`).waitFor()
    const beforeNotices = await request(engineer, '/api/v1/notifications/center?state=read')
    assert.equal(beforeNotices.total, 1)
    // Only the author can edit; the other session sees the update via the existing SSE.
    await request(engineer, `/api/v1/chat/messages/${mid}`, 'PATCH', { body: 'Чужое', expected_version: 1 }, 403)
    await operator.page.getByRole('button', { name: `Действия с сообщением ${mid}`, exact: true }).click()
    await operator.page.getByRole('menuitem', { name: 'Редактировать', exact: true }).click()
    await input.fill('@nik Обновлено: <script>alert(1)</script>\nMAC 00:11:22:33:44:55')
    await operator.page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click()
    await engineer.page.locator('.staff-chat__bubble p').filter({ hasText: 'Обновлено:' }).waitFor()
    assert.equal(await engineer.page.locator(`[data-message-id="${mid}"] .staff-chat__edited`).count(), 1)
    assert.equal(await engineer.page.locator('script:not([src])').count(), 0)
    assert.equal((await request(engineer, '/api/v1/notifications/center?state=read')).total, 1)
    assert.equal((await request(engineer, '/api/v1/notifications/center?state=unread')).total, 0)
    // Multiple persisted pins are synchronized for all roles, including unprivileged operators.
    await engineer.page.getByRole('button', { name: `Действия с сообщением ${mid}`, exact: true }).click()
    await engineer.page.getByRole('menuitem', { name: 'Закрепить', exact: true }).click()
    await operator.page.locator('.staff-chat__pin-preview').waitFor()
    await request(admin, '/api/v1/chat/pins/299', 'PUT', undefined, 204)
    await operator.page.getByRole('button', { name: 'Список закреплённых сообщений', exact: true }).click()
    await operator.page.waitForFunction(() => document.querySelectorAll('.staff-chat__pin-list > div').length === 2)
    assert.equal(await operator.page.getByRole('button', { name: /Открепить сообщение/ }).count(), 0)
    await operator.page.getByRole('button', { name: 'Список закреплённых сообщений', exact: true }).click()
    // Quote navigation fetches a bounded old range; deleted originals never reveal their body.
    const reply = await request(admin, '/api/v1/chat/messages', 'POST', {
      body: 'Ответ на раннюю историю', client_id: crypto.randomUUID(), reply_to_message_id: 1,
    }, 201)
    await operator.page.getByRole('button', { name: 'К сообщению 1 от Инженер Aurora', exact: true }).click()
    await operator.page.locator('[data-message-id="1"].staff-chat__message--highlight').waitFor()
    await operator.page.getByRole('button', { name: 'К последним сообщениям', exact: true }).click()
    await operator.page.locator(`[data-message-id="${reply.id}"]`).waitFor()
    await request(admin, '/api/v1/chat/messages/1', 'DELETE', undefined, 204)
    await operator.page.getByText('Сообщение удалено', { exact: true }).waitFor()
    await operator.page.reload()
    await operator.page.locator(`[data-message-id="${reply.id}"]`).waitFor()
    assert.equal((await request(operator, '/api/v1/chat/pins')).items.length, 2)
    // Long history: only viewport bubbles animate. Reduced motion disables the effect entirely.
    for (let page = 0; page < 8; page++) {
      const older = operator.page.getByRole('button', { name: 'Показать ранние сообщения', exact: true })
      if (!(await older.count())) break
      await older.click()
      await operator.page.waitForFunction(() => !Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Загружаем…'))
    }
    assert.ok(await operator.page.locator('[data-message-id]').count() >= 300)
    await operator.page.getByRole('button', { name: 'К последним сообщениям', exact: true }).click().catch(() => {})
    await operator.page.waitForFunction(() => [...document.querySelectorAll('.staff-chat__aurora')].some((item) => item.dataset.visible === 'true'))
    const animations = await operator.page.evaluate(() => {
      const bubbles = [...document.querySelectorAll('.staff-chat__aurora .staff-chat__bubble')]
      return { all: bubbles.length, running: bubbles.filter((item) => getComputedStyle(item).animationPlayState === 'running').length }
    })
    assert.ok(animations.all > 150 && animations.running > 0 && animations.running < 30, JSON.stringify(animations))
    await operator.page.emulateMedia({ reducedMotion: 'reduce' })
    assert.ok(await operator.page.locator('.staff-chat__aurora .staff-chat__bubble').evaluateAll((items) => items.every((item) => getComputedStyle(item).animationName === 'none')))
    await operator.page.emulateMedia({ reducedMotion: 'no-preference' })
    await operator.page.evaluate(() => { document.documentElement.dataset.effects = 'simple' })
    assert.ok(await operator.page.locator('.staff-chat__aurora .staff-chat__bubble').evaluateAll((items) => items.every((item) => getComputedStyle(item).animationName === 'none')))
    await operator.page.evaluate(() => { delete document.documentElement.dataset.effects })
    await operator.page.screenshot({ path: '/run/screenshots/chat-aurora-desktop.png' })
    await operator.page.setViewportSize({ width: 390, height: 844 })
    await operator.page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 1)
    assert.ok(await operator.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    await operator.page.waitForFunction(() => {
      const list = document.querySelector('.staff-chat__timeline')
      return list.scrollHeight - list.scrollTop - list.clientHeight < 5
    })
    await operator.page.screenshot({ path: '/run/screenshots/chat-aurora-mobile.png' })
    assert.deepEqual(errors, [])
    console.log(`PASS: three roles, replies, old context, pins, editing, mentions, XSS, notification deep link, mobile and ${animations.all} Aurora bubbles (${animations.running} animate)`)
  } finally {
    for (const context of contexts) for (const page of context.pages()) {
      await page.screenshot({ path: `/run/screenshots/chat-aurora-final-${contexts.indexOf(context)}.png` }).catch(() => {})
    }
    await browser.close()
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1 })
