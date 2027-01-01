/**
 * 真实浏览器端到端测试 (tests/e2e/browser.e2e.js)
 * jsdom 无法覆盖的能力：真实 IndexedDB、BroadcastChannel 跨标签页、Service Worker 离线运行、原生 <dialog>。
 * 使用系统已安装的 Chrome / Edge（playwright-core，不下载浏览器）；找不到浏览器时自动跳过。
 * 运行：npm run test:e2e（可用 E2E_CHANNEL=chrome|msedge 指定浏览器）
 */

'use strict'

const test = require('node:test')
const { before, after } = test
const assert = require('node:assert/strict')
const net = require('node:net')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { chromium } = require('playwright-core')

const ROOT = path.resolve(__dirname, '..', '..')
const CHANNELS = [process.env.E2E_CHANNEL, 'chrome', 'msedge'].filter(Boolean)

let server = null
let browser = null
let baseUrl = ''

/** 获取一个空闲端口 */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

async function waitForServer(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { if ((await fetch(url)).ok) return } catch { /* 服务尚未就绪 */ }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('开发服务器启动超时')
}

/** 轮询异步条件直至为真，超时抛错 */
async function waitUntil(condition, timeoutMs, message, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await condition()) return
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error(message)
}

async function launchBrowser() {
  for (const channel of CHANNELS) {
    try { return await chromium.launch({ channel, headless: true }) } catch { /* 尝试下一个浏览器 */ }
  }
  return null
}

before(async () => {
  browser = await launchBrowser()
  if (!browser) return
  const port = await freePort()
  server = spawn(process.execPath, ['scripts/dev-server.js', '--no-open'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: 'ignore',
  })
  baseUrl = `http://127.0.0.1:${port}`
  await waitForServer(`${baseUrl}/`)
})

/** 停止开发服务器并等待进程退出，端口释放后请求才会真正失败 */
async function stopServer() {
  if (!server || server.exitCode !== null) return
  const exited = new Promise(resolve => server.once('exit', resolve))
  server.kill()
  await exited
}

after(async () => {
  await browser?.close()
  await stopServer()
})

/** 打开页面并等待 IndexedDB 数据载入完成 */
async function openPage(context, pathname) {
  const page = await context.newPage()
  await page.goto(`${baseUrl}${pathname}`)
  await page.waitForFunction(() => window.QLS?.storageReady?.() && !document.documentElement.hasAttribute('data-storage-loading'))
  return page
}

async function assertCentered(page, selector) {
  await page.waitForFunction(selector => {
    const dialog = document.querySelector(selector)
    if (!dialog?.open) return false
    const { x, y, width, height } = dialog.getBoundingClientRect()
    return Math.abs(x + width / 2 - innerWidth / 2) < 1 &&
      Math.abs(y + height / 2 - innerHeight / 2) < 1 &&
      x >= 10 && y >= 10
  }, selector)
}

const skipIfNoBrowser = (t) => {
  if (browser) return false
  t.skip('未找到可用的 Chrome / Edge')
  return true
}

/** 断言直接读取真实 IndexedDB，避免把乐观缓存当作落盘成功的证据。 */
async function readDiskValue(page, key) {
  return page.evaluate(async storageKey => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('maers-qls-data', 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise((resolve, reject) => {
        const request = database.transaction('keyvalue').objectStore('keyvalue').get(storageKey)
        request.onsuccess = () => resolve(request.result ? JSON.parse(request.result.raw) : null)
        request.onerror = () => reject(request.error)
      })
    } finally { database.close() }
  }, key)
}

async function linkTimerTag(page, tag) {
  await page.fill('#ip-tag-search', tag)
  await page.click('#ip-tag-add-btn')
}

async function assertAgendaNotes(page, row, notes) {
  assert.equal(await row.getAttribute('title'), null)
  assert.ok(!(await row.textContent()).includes(notes))
  const tip = page.locator('#tb-detail-tip')
  await row.hover()
  assert.equal(await tip.isVisible(), false)
  await page.mouse.down()
  await tip.waitFor()
  assert.ok((await tip.textContent()).includes(notes))
  await page.mouse.up()
  assert.equal(await page.locator('#tb-modal').isVisible(), false)
}

test('真实单页入口：跨视图保留运行状态，手动保存后更新报告', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
  try {
    const page = await openPage(context, '/')
    const navigation = page.getByRole('navigation', { name: '主导航' })
    assert.deepEqual(await navigation.getByRole('link').allTextContents(), ['今日', '规划表', '时间轴', '记录', '统计报告'])
    assert.equal(await page.locator('.workspace-brand').textContent(), 'QLS')
    for (const width of [320, 390, 769, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      const brand = await page.locator('.workspace-brand').boundingBox()
      const actions = await page.locator('.workspace-actions').boundingBox()
      assert.ok(Math.abs(brand.x + brand.width / 2 - width / 2) < 1, `${width}px 时 QLS 应居中`)
      assert.ok(brand.x + brand.width <= actions.x)
      if (width <= 768) continue
      const bounds = await navigation.boundingBox()
      assert.ok(await navigation.evaluate(el => el.scrollWidth <= el.clientWidth))
      const toolbar = await page.locator('.workspace-topbar').boundingBox()
      assert.ok(bounds.y >= toolbar.y && bounds.y + bounds.height <= toolbar.y + toolbar.height)
      assert.ok(bounds.x + bounds.width <= brand.x)
    }
    const today = await page.evaluate(async () => {
      const { QLS, MS } = window
      const date = QLS.today()
      MS.saveBlock(date, { id: 'agenda-reading', label: '阅读与笔记', startH: 9, durationH: 1, category: 'learn' })
      MS.saveBlock(date, { id: 'agenda-walking', label: '午后散步', startH: 14, durationH: 1, category: 'health' })
      await QLS.store.flush()
      return date
    })
    const choose = view => page.click(`[data-app-link="${view}"]`)
    const visible = view => page.locator(`[data-app-view="${view}"]`).waitFor({ state: 'visible' })
    const reportPage = page.locator('.workspace-report')
    const capture = async name => {
      if (process.env.E2E_ARTIFACTS) {
        await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, `workspace-${name}.png`), animations: 'disabled' })
      }
    }

    await page.click('#workspace-data-open')
    const dataDialog = page.locator('#workspace-data-dialog')
    assert.deepEqual(await dataDialog.locator('.workspace-data-row :is(h3,label)').allTextContents(), ['全部数据', '启动默认页面'])
    assert.deepEqual(await dataDialog.locator('.workspace-data-footer button').allTextContents(), ['使用说明', '设备互传'])
    await page.click('#project-guide-btn')
    await assertCentered(page, '#project-guide-dialog')
    assert.equal(await dataDialog.isVisible(), false)
    await page.getByRole('button', { name: '知道了' }).click()
    await dataDialog.waitFor()
    assert.equal(await page.evaluate(() => document.activeElement.id), 'project-guide-btn')
    const startup = page.locator('#startup-page')
    if (await page.evaluate(() => CSS.supports('appearance: base-select') && CSS.supports('selector(select::picker(select))'))) {
      await startup.click()
      assert.ok(await startup.evaluate(el => el.matches(':open') &&
        getComputedStyle(el, '::picker(select)').backgroundColor === getComputedStyle(el).backgroundColor))
      await page.keyboard.press('Escape')
      assert.ok(await dataDialog.isVisible())
      await startup.click()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      assert.equal(await startup.inputValue(), 'timeline')
    } else {
      await startup.selectOption('timeline')
    }
    await page.evaluate(() => window.QLS.store.flush())
    await page.click('#workspace-data-close')
    assert.equal(await navigation.getByRole('link', { name: '今日' }).getAttribute('aria-current'), 'page')
    await page.reload()
    await page.waitForFunction(() => window.QLS?.storageReady?.())
    await page.locator('#view-timeline').waitFor()
    assert.equal(await page.getAttribute('#nav-timeline', 'aria-current'), 'page')
    const boot = await page.evaluate(() => performance.timeOrigin)
    await choose('report')
    const emptyIcon = page.locator('#report-content .empty-state svg')
    await emptyIcon.waitFor()
    assert.ok(await emptyIcon.evaluate(el => {
      const style = getComputedStyle(el)
      return style.fill === 'none' && style.stroke !== 'none' && el.clientWidth <= 24
    }))
    const chartSettings = page.locator('.report-chart-options summary')
    await chartSettings.click()
    for (const width of [320, 390, 450, 486, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      const heading = await chartSettings.boundingBox()
      const controls = await page.locator('.chart-controls').boundingBox()
      assert.ok(controls.y >= heading.y + heading.height - 1, `${width}px 时图表设置应向下展开`)
      const precision = await page.locator('#ctrl-precision').boundingBox()
      const density = await page.locator('#ctrl-density').boundingBox()
      const reset = await page.locator('#ctrl-reset').boundingBox()
      assert.ok(Math.abs(precision.y - density.y) < 1 && precision.x + precision.width < density.x)
      assert.ok(Math.abs(density.y - reset.y) < 2 && reset.x > density.x + density.width)
      assert.ok(Math.abs(reset.x + reset.width - controls.x - controls.width) < 1)
      assert.ok(await page.locator('.chart-controls button').evaluateAll(buttons => buttons.every(el => el.offsetHeight <= 34)))
    }
    await page.click('#precision-inc')
    await page.click('#density-inc')
    assert.equal(await page.inputValue('#ctrl-precision'), '2')
    assert.equal(await page.inputValue('#ctrl-density'), '8')
    await page.click('#ctrl-reset')
    assert.equal(await page.inputValue('#ctrl-precision'), '1')
    assert.equal(await page.inputValue('#ctrl-density'), '7')
    await chartSettings.click()
    await page.locator('.chart-controls').waitFor({ state: 'hidden' })
    await choose('timeblock')
    await page.locator('#tb-wrapper').waitFor()
    assert.equal(new URL(page.url()).hash, '#timeblock')
    await capture('schedule-desktop')

    await choose('records')
    await visible('records')
    await page.fill('#input-steps', '4860')
    await page.fill('#input-sleep', '7.5')
    await page.fill('#input-water', '1600')
    await capture('records-desktop')
    await page.click('#save-btn')
    await page.click('#nav-report')
    await reportPage.waitFor()
    assert.equal(await navigation.getByRole('link', { name: '记录' }).getAttribute('aria-current'), null)
    assert.equal(await page.getAttribute('#nav-report', 'aria-current'), 'page')
    assert.equal(await page.locator('.workspace-records').isVisible(), false)
    await page.locator('#report-content .report-basics').waitFor()
    assert.equal(await page.textContent('#report-record-days'), '记录天数 1/1')
    assert.equal(await page.locator('.report-overview, .kpi-grid').count(), 0)
    await page.click('.preset-btn[data-preset="7"]')
    assert.equal(await page.textContent('#report-record-days'), '记录天数 1/7')
    for (const width of [320, 390, 768, 900, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      const dates = await page.locator('#range-inputs').boundingBox()
      const count = await page.locator('#report-record-days').boundingBox()
      assert.ok(count.x >= dates.x + dates.width && count.y >= dates.y && count.y + count.height <= dates.y + dates.height)
      assert.ok(await page.locator('.range-picker input[readonly]').evaluateAll(inputs => inputs.every(el => el.scrollWidth <= el.clientWidth)))
      if (width === 320 || width === 390) await capture('report-days-' + width)
    }
    await page.evaluate(() => window.QLS.store.flush())
    assert.equal((await readDiskValue(page, `quantilife_${today}`)).basics.steps, 4860)
    await capture('report-desktop')
    await page.goBack()
    await page.locator('.workspace-records').waitFor()
    assert.equal(await page.inputValue('#input-steps'), '4860')

    await page.locator('.workspace-brand').click()
    await visible('home')
    assert.equal(await page.textContent('#home-steps'), '4,860 步')
    assert.match(await page.textContent('#home-agenda'), /阅读与笔记/)
    assert.equal(await page.evaluate(() => performance.timeOrigin), boot)
    assert.equal(await page.locator('[data-app-view]:not([hidden])').count(), 1)
    assert.equal(await navigation.getByRole('link', { name: '今日' }).getAttribute('aria-current'), 'page')
    for (const width of [320, 390, 861, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      const cards = page.locator('.workspace-overview-card')
      assert.deepEqual(await cards.locator(':scope > header h2').allTextContents().then(values => values.map(value => value.trim())), ['今日安排', '今日记录', '进行中'])
      const [agenda, records, timers] = await cards.evaluateAll(elements => elements.map(el => el.getBoundingClientRect().toJSON()))
      for (const card of [records, timers]) {
        assert.ok(Math.abs(agenda.width - card.width) < 1)
      }
      assert.ok(agenda.height > records.height && timers.height > records.height)
      assert.equal(agenda.left, records.left)
      assert.equal(records.left, timers.left)
      assert.ok(agenda.bottom < records.top && records.bottom < timers.top)
      const gap = width > 860 ? 16 : 12
      assert.ok(Math.abs(records.top - agenda.bottom - gap) < 1)
      assert.ok(Math.abs(timers.top - records.bottom - gap) < 1)
    }
    await capture('home-desktop')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await visible('home')
    const mobileNavigation = await navigation.boundingBox()
    assert.ok(Math.abs(mobileNavigation.y + mobileNavigation.height - 844) < 1, '手机导航应贴合底部')
    await capture('home-mobile')
    await choose('timeblock')
    await page.waitForFunction(() => {
      const today = document.querySelector('.tb-day-col.today')?.getBoundingClientRect()
      const grid = document.querySelector('#tb-wrapper')?.getBoundingClientRect()
      return today && grid && today.left > grid.left && today.right <= grid.right
    })
    await capture('schedule-mobile')
    await choose('records')
    await visible('records')
    await capture('records-mobile')
    await page.click('[data-theme-toggle]')
    await capture('records-dark')
    const navIcons = await page.evaluateHandle(() => [...document.querySelectorAll('.workspace-topbar svg')])

    assert.equal(await page.locator('.workspace-actions [data-open-panel="inprogress"]').count(), 0)
    await choose('home')
    await visible('home')
    await page.click('#home-add-plan')
    await assertCentered(page, '#tb-modal')
    assert.equal(await page.inputValue('#tb-block-date'), today)
    assert.equal(await page.locator('#tb-block-date').isDisabled(), true)
    assert.equal(await page.textContent('#tb-modal-title'), '添加安排')
    await page.fill('#tb-block-label', '晚间整理')
    await page.fill('#tb-block-notes', '核对清单')
    await page.click('#tb-block-save')
    const newRow = page.locator('#home-agenda .is-today').filter({ hasText: '晚间整理' })
    await newRow.waitFor()
    await assertAgendaNotes(page, newRow, '核对清单')
    await newRow.click()
    assert.equal(await page.inputValue('#tb-block-label'), '晚间整理')
    assert.equal(await page.locator('#tb-block-date').isEnabled(), true)
    await page.fill('#tb-block-label', '整理笔记')
    await page.click('#tb-block-save')
    await page.locator('#home-agenda').getByText('整理笔记').waitFor()
    assert.equal(new URL(page.url()).hash, '#home')
    await page.click('#ql-record-btn')
    await assertCentered(page, '#ql-record-panel')
    await page.click('#ql-record-close')
    const timer = page.locator('#view-inprogress')
    assert.equal(await timer.locator('xpath=ancestor::dialog').count(), 0)
    await page.click('#home-start-timer')
    await assertCentered(page, '#ip-add-modal')
    assert.equal(new URL(page.url()).hash, '#home')
    await page.fill('#ip-task-title', '碎片阅读')
    await linkTimerTag(page, '阅读')
    await page.click('#ip-add-save')
    await timer.getByText('碎片阅读', { exact: true }).waitFor()
    assert.equal(await page.locator('dialog[open]').count(), 0)
    const detail = page.locator('#ip-task-detail-modal')
    assert.equal(await detail.isVisible(), false)
    assert.equal(await timer.locator('.ip-segments').count(), 0)
    await timer.locator('.ip-task-chip').click()
    await detail.waitFor()
    const digits = detail.locator('.ip-timer-digits')
    const initial = await digits.textContent()
    await page.waitForFunction(value => document.querySelector('#ip-task-detail-modal .ip-timer-digits')?.textContent !== value, initial)
    const segments = detail.locator('.ip-segments li')
    await segments.first().waitFor()
    assert.ok(await detail.evaluate(el => el.querySelector('.ip-segment-duration').textContent === el.querySelector('.ip-timer-digits').textContent))
    await capture('timer-mobile')
    await detail.getByRole('button', { name: '暂停', exact: true }).click()
    await detail.getByRole('button', { name: '继续', exact: true }).waitFor()
    assert.equal(await page.locator('#ip-add-modal').isVisible(), false)
    assert.equal(await detail.isVisible(), true)
    const paused = await segments.first().textContent()
    assert.doesNotMatch(paused, /进行中/)
    await capture('timer-paused-mobile')
    await detail.getByRole('button', { name: '继续', exact: true }).click()
    assert.equal(await segments.count(), 2)
    assert.equal(await segments.first().textContent(), paused)
    assert.match(await segments.last().textContent(), /02\s+\d\d:\d\d – 进行中/)
    await page.setViewportSize({ width: 1440, height: 900 })
    await capture('timer-desktop')
    assert.equal(await page.evaluate(() => window.MS.loadInProgressTasks()[0].status), 'running')
    await page.setViewportSize({ width: 390, height: 844 })
    await detail.locator('#ip-task-detail-close').click()
    await detail.waitFor({ state: 'hidden' })
    await choose('records')
    await page.fill('#input-steps', '5210')
    await page.click('#save-btn')
    await choose('home')
    await visible('home')
    assert.ok(await navIcons.evaluate(icons => icons.every(icon => icon.isConnected && icon.getBBox().width > 0)))
    await navIcons.dispose()
    await timer.locator('.ip-task-chip').click()
    await detail.waitFor()
    await detail.getByRole('button', { name: '结束', exact: true }).click()
    await detail.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => window.QL.timeDetail.getEvents().some(event => event._isSync && event.name === '碎片阅读'))
    assert.equal(await timer.locator('.ip-card').count(), 0)
    const history = page.locator('#ip-history-modal')
    await page.click('#ip-history-toggle')
    await assertCentered(page, '#ip-history-modal')
    await history.getByText('碎片阅读', { exact: true }).waitFor()
    await history.locator('#ip-history-prev').click()
    assert.equal(await history.locator('.ip-card').count(), 0)
    await history.locator('#ip-history-next').click()
    await history.locator('[data-ip-action="edit"]').click()
    for (let i = 0; i < 6; i++) await page.click('#ip-settle-add-seg')
    assert.ok(await page.locator('#ip-settle-segments').evaluate(list =>
      list.scrollTop > 0 && Math.abs(list.scrollHeight - list.clientHeight - list.scrollTop) < 2))
    await page.click('#ip-settle-cancel')
    assert.equal(await timer.locator('.ip-card').count(), 0)
    assert.equal(await page.textContent('#home-timers-title'), '进行中')
    const moodButton = history.locator('[data-ip-action="mood-toggle"]')
    const panel = history.locator('.ip-history-panel')
    const panelBounds = await panel.boundingBox()
    await moodButton.click()
    const moodMenu = history.locator('.ip-mood-menu')
    const buttonBounds = await moodButton.boundingBox()
    const menuBounds = await moodMenu.boundingBox()
    assert.deepEqual(await panel.boundingBox(), panelBounds)
    assert.ok(menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= 390)
    assert.ok(menuBounds.y + menuBounds.height > panelBounds.y + panelBounds.height)
    assert.ok(Math.abs(menuBounds.x + menuBounds.width - buttonBounds.x - buttonBounds.width) < 1)
    assert.ok(menuBounds.y >= buttonBounds.y + buttonBounds.height && menuBounds.y <= buttonBounds.y + buttonBounds.height + 8)
    await moodMenu.locator('[data-mood="great"]').click()
    await history.locator('[data-ip-action="mood-toggle"] img').waitFor()
    await capture('timer-history-mobile')
    await page.setViewportSize({ width: 1440, height: 900 })
    await assertCentered(page, '#ip-history-modal')
    await capture('timer-history-desktop')
    await page.keyboard.press('Escape')
    await history.waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await timer.locator('.ip-card').count(), 0)
    assert.equal(await page.textContent('#home-steps'), '5,210 步')
    await page.click('#ql-record-btn')
    await page.locator('#ql-bridge-items').getByText('阅读', { exact: true }).waitFor()
    assert.ok(await page.locator('.ql-bridge-item').first().evaluate(row => {
      const style = getComputedStyle(row)
      return parseFloat(style.borderLeftWidth) > 1 && style.borderLeftColor !== style.borderRightColor
    }))
    await page.click('#ql-record-close')
    await choose('records')
    await visible('records')
    assert.equal(await page.inputValue('#input-steps'), '5210')
    await page.click('#nav-report')
    await reportPage.waitFor()
    await choose('home')
    await visible('home')
    await page.click('#home-start-timer')
    await page.locator('#ip-add-modal').waitFor()
    await page.mouse.click(4, 4)
    await page.locator('#ip-add-modal').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => location.hash === '#home')
    await choose('report')
    await reportPage.waitFor()
    await capture('report-mobile')
  } finally { await context.close() }
})

test('真实今日布局：内容紧跟标题，计时分段在弹窗中显示', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
  try {
    const page = await openPage(context, '/index.html#home')
    const cards = page.locator('.workspace-overview-card')
    const heights = () => cards.evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().height))
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 600 })
      const initial = await heights()
      assert.ok(initial[0] < initial[1] && initial[1] < initial[2])
      assert.ok(await cards.evaluateAll(nodes => nodes.every(el => {
        const heading = el.querySelector('.workspace-card-heading').getBoundingClientRect()
        const content = el.querySelector('.workspace-card-content > :not([hidden])').getBoundingClientRect()
        return content.top - heading.bottom <= 6 &&
          (el.id === 'view-inprogress' || el.getBoundingClientRect().bottom - content.bottom <= 20)
      })))
      await page.setViewportSize({ width, height: 900 })
      assert.ok((await heights()).every((height, i) => Math.abs(height - initial[i]) < 1))
    }
    await page.evaluate(async () => {
      const { MS, QLS } = window
      for (let i = 0; i < 8; i++) {
        MS.saveBlock(QLS.today(), { id: 'test-' + i, label: '安排' + i, startH: 8 + i, durationH: 0.5 })
      }
      const now = Date.now()
      const task = MS.startInProgressTask({ title: '分段计时', now: now - 3600000 })
      for (let i = 1; i <= 10; i++) {
        MS.pauseInProgressTask(task.id, now - 3600000 + i * 300000)
        MS.resumeInProgressTask(task.id, now - 3600000 + i * 300000 + 60000)
      }
      MS.pauseInProgressTask(task.id, now)
      await QLS.store.flush()
    })
    await page.reload()
    await page.waitForFunction(() => document.querySelectorAll('#home-agenda .tb-agenda-item').length === 8)
    assert.equal(await page.locator('#home-timers .ip-segments').count(), 0)
    await page.click('#home-timers .ip-task-chip')
    const detail = page.locator('#ip-task-detail-modal')
    await detail.waitFor()
    assert.equal(await detail.locator('.ip-segments li').count(), 11)
    assert.equal(await detail.locator('.ip-task-detail-task .ip-timer-digits').textContent(), '00:50:00')
    assert.equal(await detail.locator('.ip-segment-number').first().textContent(), '01')
    assert.equal(await detail.locator('.ip-segment-number').last().textContent(), '11')
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: width === 320 ? 500 : 900 })
      await assertCentered(page, '#ip-task-detail-modal')
      assert.ok(await detail.evaluate(el => {
        const rect = selector => el.querySelector(selector).getBoundingClientRect()
        const title = rect('.ip-card-title')
        const duration = rect('.ip-timer-digits')
        const list = rect('.ip-segments')
        const card = rect('.ip-task-detail')
        const actions = rect('.ip-actions')
        const abandon = rect('.ip-btn-abandon')
        const finish = rect('.ip-btn-finish')
        const aligned = (a, b) => Math.abs(a - b) < 1
        return title.right < duration.left && title.top < duration.bottom && title.bottom > duration.top &&
          duration.bottom < list.top && list.bottom < card.bottom && aligned(card.bottom, actions.top) &&
          aligned(card.left, actions.left) && aligned(card.right, actions.right) && abandon.top > card.bottom &&
          aligned(abandon.left, actions.left) && aligned(finish.right, actions.right) && aligned(abandon.top, finish.top) &&
          actions.bottom < el.getBoundingClientRect().bottom
      }), `${width}px 时名称与时长同排，分段在卡片内，底部操作在卡片外分列两侧`)
      const [agenda, records, timers] = await heights()
      assert.ok(agenda > records && timers > records && agenda !== timers)
      assert.ok(await cards.evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)))
      if (process.env.E2E_ARTIFACTS) {
        await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, `home-expanded-${width}.png`), animations: 'disabled' })
      }
    }
  } finally { await context.close() }
})

test('真实时间轴：电脑竖排，手机切换短期、中期和长期，保留当前分类', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
  try {
    const page = await openPage(context, '/index.html#timeline')
    const sections = page.locator('.timeline-section')
    const group = page.locator('#timeline-tiers')
    const sort = page.locator('#timeline-short .timeline-sort-btn')
    const label = sort.locator('.timeline-sort-label')
    const menu = page.locator('#timeline-sort-menu')
    const desktop = async () => {
      await group.waitFor({ state: 'hidden' })
      const [short, mid, long] = await sections.evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().toJSON()))
      assert.ok(short.bottom < mid.top && mid.bottom < long.top)
      assert.equal(short.left, mid.left)
      assert.equal(short.width, long.width)
    }
    await desktop()
    assert.equal(await page.locator('.timeline-header > .timeline-sort-btn').count(), 3)
    assert.equal(await page.locator('.timeline-toolbar .timeline-sort-btn').count(), 0)
    await page.setViewportSize({ width: 320, height: 750 })
    await group.waitFor()
    assert.deepEqual(await group.locator('button').allTextContents(), ['短期', '中期', '长期'])
    assert.equal(await sort.locator('.sort-btn-icon').textContent(), '⇅')
    assert.equal(await label.textContent(), '按手动')
    assert.deepEqual(await menu.locator('[data-sort-mode]:not([hidden]) > span:first-child').allTextContents(), [
      '手动拖拽排序', '按开始时间（早→晚）', '按截止时间（早→晚）', '按重要紧急程度排序',
    ])
    for (const [mode, name] of [['startDate', '按开始'], ['deadline', '按截止'], ['quadrant', '按重要紧急']]) {
      await sort.click()
      await menu.locator(`[data-sort-mode="${mode}"]`).click()
      assert.equal(await label.textContent(), name)
    }
    await menu.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
    assert.ok(await menu.evaluate(el => {
      const aligned = (a, b) => Math.abs(a.left - b.left) < 1 && Math.abs(a.right - b.right) < 1
      const header = el.closest('.timeline-header').getBoundingClientRect()
      const main = el.querySelector('[data-sort-mode="quadrant"]').getBoundingClientRect()
      const sub = el.querySelector('.sort-sub-options').getBoundingClientRect()
      return aligned(el.getBoundingClientRect(), header) && aligned(main, sub)
    }), '窄屏排序菜单应与标题行对齐，二级选项与上方选项同宽')
    await menu.locator('[data-sub-sort="deadline"]').click()
    assert.equal(await label.textContent(), '按重要紧急·截止')
    await sort.click()
    await menu.locator('[data-sub-sort="startDate"]').click()
    assert.equal(await label.textContent(), '按重要紧急·开始')
    assert.deepEqual(await page.evaluate(() => window.MS.loadTimelineSort('short')), { mode: 'quadrant', subTimeSort: 'startDate' })
    assert.ok(await page.locator('.timeline-toolbar').evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.ok(await label.evaluate(el => el.clientWidth > 1 && el.scrollWidth <= el.clientWidth))
    await page.evaluate(() => window.QLS.store.flush())
    await page.reload()
    await page.waitForFunction(() => window.QLS?.storageReady?.())
    await group.waitFor()
    assert.equal(await label.textContent(), '按重要紧急·开始')
    for (const tier of ['short', 'mid', 'long']) {
      await group.locator(`[aria-controls="timeline-${tier}"]`).click()
      assert.deepEqual(await sections.evaluateAll(nodes => nodes.filter(el => !el.hidden).map(el => el.id)), ['timeline-' + tier])
      const trigger = page.locator(`#timeline-${tier} .timeline-sort-btn`)
      if (tier !== 'short') {
        await trigger.click()
        await menu.locator(`[data-sort-mode="${tier === 'long' ? 'title' : 'deadline'}"]`).click()
        assert.equal(await trigger.locator('.timeline-sort-label').textContent(), tier === 'long' ? '按名称' : '按截止')
      }
      await page.click(`.timeline-inline-add[data-tier="${tier}"]`)
      await page.locator('dialog[open]').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('dialog[open]').waitFor({ state: 'hidden' })
    }
    await page.setViewportSize({ width: 1280, height: 900 })
    await desktop()
    assert.deepEqual(await page.locator('.timeline-sort-label').allTextContents(), ['按重要紧急·开始', '按截止', '按名称'])
    await page.setViewportSize({ width: 390, height: 844 })
    await group.waitFor()
    assert.equal(await page.locator('#timeline-long').isVisible(), true)
    if (process.env.E2E_ARTIFACTS) {
      await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, 'timeline-mobile.png'), animations: 'disabled' })
    }
  } finally { await context.close() }
})

test('时间分配：记录页展示分类时长，标签库和报告图例使用相同图标', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  try {
    const page = await openPage(context, '/index.html#records')
    const slots = page.locator('.time-slot')
    assert.equal(await slots.count(), 7)
    assert.equal(await slots.last().locator('.slot-label').textContent(), '冗杂类')
    const refs = await slots.locator('.slot-emoji use').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')))
    assert.equal(await page.locator('#td-overview-btn, #td-bars, .slot-chevron').count(), 0)
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      await slots.first().scrollIntoViewIfNeeded()
      assert.ok(await slots.evaluateAll(items => items.every(el => el.matches('li') && el.scrollWidth <= el.clientWidth)))
      await slots.nth(4).click()
      assert.equal(await page.locator('dialog[open]').count(), 0)
      if (process.env.E2E_ARTIFACTS) {
        await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, `record-time-${width}.png`), animations: 'disabled' })
      }
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.click('#td-open-btn')
    const headers = page.locator('.tag-cat-header svg use')
    assert.deepEqual(await headers.evaluateAll(nodes => nodes.map(node => node.getAttribute('href'))), refs)
    assert.match(await page.locator('.tag-cat-header').last().textContent(), /冗杂类/)
    await page.click('.tag-cat-header[data-cat="entertainment"]')
    const input = page.locator('#new-tag-entertainment')
    await input.fill('玩游戏')
    await input.press('Enter')
    await page.waitForFunction(() => document.querySelector('#new-tag-entertainment').value === '')
    const original = await page.evaluateHandle(() => [...document.querySelectorAll('.tag-cat-header svg, .tag-cat-body.open svg')])
    await input.fill('听音乐')
    await page.click('[data-add-cat="entertainment"]')
    const edit = page.locator('[data-edit-tag="听音乐"]')
    await edit.waitFor()
    assert.ok(await original.evaluate(icons => icons.every(svg => svg.isConnected && svg.getBBox().width > 0)))
    await page.waitForFunction(() => [...document.querySelectorAll('.tag-cat-header svg, .tag-cat-body.open svg')].every(svg => svg.getBBox().width > 0))
    await edit.click()
    const editor = page.locator('#tag-editor-dialog')
    await assertCentered(page, '#tag-editor-dialog')
    assert.equal(await page.locator('#tag-editor-name').inputValue(), '听音乐')
    const colors = page.locator('#tag-editor-category')
    assert.equal(await colors.locator('[aria-checked="true"]').getAttribute('data-category'), 'entertainment')
    assert.equal(await colors.locator('.tb-selected-category').textContent(), '娱乐类')
    assert.ok(await colors.evaluate(row => {
      const label = row.lastElementChild.getBoundingClientRect()
      const swatches = [...row.querySelectorAll('[role="radio"]')]
      return swatches.length === 7 && row.scrollWidth <= row.clientWidth &&
        Math.abs(label.right - row.getBoundingClientRect().right) < 1 &&
        swatches.every(button => {
          const box = button.getBoundingClientRect()
          return box.top < label.bottom && box.bottom > label.top && box.right <= label.left
        })
    }))
    assert.equal(await page.evaluate(() => document.activeElement.id === 'tag-editor-name'), false)
    await page.fill('#tag-editor-name', '玩游戏')
    page.once('dialog', dialog => {
      assert.match(dialog.message(), /会改变统计数据/)
      dialog.accept()
    })
    await page.click('#tag-editor-save')
    await editor.waitFor({ state: 'hidden' })
    assert.equal(await edit.count(), 0)
    assert.equal(await page.locator('[data-edit-tag="玩游戏"]').count(), 1)
    assert.ok(await original.evaluate(icons => icons.every(svg => svg.isConnected && svg.getBBox().width > 0)))
    await original.dispose()
    await page.click('#td-back')
    await page.fill('#input-steps', '100')
    await page.click('#save-btn')
    await page.evaluate(async () => {
      const { QL, QLS } = window
      await QLS.store.flush()
      QL.saveDayData({
        ...QL.loadDayData(QLS.today()),
        timeEvents: [
          { name: '工作', h: 12.25, tags: ['career'] },
          { name: '边听边写', h: 5.5, tags: ['career', 'learn'] },
        ],
      })
      await QLS.store.flush()
    })
    await page.click('#nav-report')
    const legend = page.locator('.report-time .chart-legend svg use')
    await legend.first().waitFor()
    assert.deepEqual(await legend.evaluateAll(nodes => nodes.map(node => node.getAttribute('href'))), refs)
    assert.match(await page.locator('.report-time .chart-legend').textContent(), /冗杂类/)
    const rank = page.locator('.report-rank .td-bar-value')
    assert.equal(await rank.first().textContent(), '12h15m + 5h30m')
    const aligned = () => page.locator('.report-rank .td-bar-name svg').evaluateAll(icons => {
      const left = document.querySelector('.report-rank .rank-heading').getBoundingClientRect().left
      return icons.length > 0 && icons.every(icon => {
        const indent = parseFloat(getComputedStyle(icon.parentElement).fontSize)
        return Math.abs(icon.getBoundingClientRect().left - left - indent) < 1
      })
    })
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      assert.ok(await aligned(), `${width}px 时大类图标应比排行标题缩进一个字`)
      assert.ok(await rank.evaluateAll(values => values.every(el =>
        el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= el.closest('.report-rank').getBoundingClientRect().right
      )), `${width}px 时排行时长应完整显示`)
      await page.locator('.report-rank [data-cat]').first().click()
      assert.ok(await aligned(), `${width}px 时标签和大类图标应左对齐`)
      await page.click('.report-rank .rank-back-btn')
    }
    const trend = page.locator('.report-time .chart-svg')
    const tip = page.locator('#chart-tip')
    await trend.locator('.chart-dot').first().click()
    await trend.locator('.series-dimmed .chart-dot').hover()
    assert.equal(await tip.isVisible(), false)
    await trend.locator('.series-highlighted .chart-dot').hover()
    assert.match(await tip.textContent(), /^\d{1,2}：\d+\.\dh$/)
  } finally { await context.close() }
})

test('真实记录编辑器：宽窄窗口连续填写，饮食使用独立的小窗口编辑', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
  try {
    const page = await openPage(context, '/index.html#records')
    assert.equal(await page.locator('.record-sections > .record-section').count(), 4)
    assert.equal(await page.locator('.record-sections .card, .save-bar').count(), 0)
    assert.equal(await page.locator('#food-list .food-item').count(), 0)
    assert.deepEqual(await page.locator('.metric-label').allTextContents(), ['步数(步)', '睡眠(小时)', '饮水(mL)'])

    const checkFoodButton = async () => {
      const button = await page.locator('#add-food-btn').boundingBox()
      const section = await page.locator('#section-diet').boundingBox()
      const padding = await page.locator('#section-diet').evaluate(el => parseFloat(getComputedStyle(el).paddingRight))
      assert.ok(Math.abs(button.x + button.width + padding - section.x - section.width) < 1)
    }
    for (const width of [1706, 769, 701, 700, 440, 390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      assert.ok(await page.locator('.workspace-records-heading, .record-sections').evaluateAll(cards => {
        const report = getComputedStyle(document.querySelector('.range-picker'))
        return cards.every(card => {
          const style = getComputedStyle(card)
          return style.backgroundColor === report.backgroundColor && style.border === report.border &&
            style.borderRadius === report.borderRadius && style.boxShadow === report.boxShadow
        })
      }), `${width}px 时记录页和统计报告应使用相同的卡片样式`)
      for (const input of ['input-steps', 'input-sleep', 'input-water']) {
        const label = await page.locator(`label[for="${input}"]`).boundingBox()
        const field = await page.locator(`#${input}`).boundingBox()
        assert.ok(field.y >= label.y + label.height && Math.abs(field.x - label.x) < 1)
        assert.ok(await page.locator(`label[for="${input}"]`).evaluate(el => el.scrollWidth <= el.clientWidth))
      }
      await checkFoodButton()
      const toolbar = page.locator('.workspace-records-heading')
      assert.ok(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth))
      assert.ok(await page.locator('#workspace-main').evaluate(el => el.scrollWidth <= el.clientWidth))
      const date = await page.locator('#date-display').boundingBox()
      const save = await page.locator('#save-btn').boundingBox()
      assert.ok(date.x >= 0 && save.x + save.width <= width && date.x + date.width <= save.x)
      if (width <= 700) {
        assert.equal(await page.locator('#exp-open-btn .record-tool-label').isVisible(), true, `${width}px 时显示期望文字`)
        assert.equal(await page.locator('#save-btn .record-tool-label').isVisible(), false, `${width}px 时隐藏保存文字`)
      }
      if (width <= 768) {
        const dock = await page.getByRole('navigation', { name: '主导航' }).boundingBox()
        const reportLink = await page.locator('#nav-report').boundingBox()
        assert.ok(reportLink.x + reportLink.width <= width)
        assert.ok(await page.locator('#nav-report').evaluate(el => el.scrollWidth <= el.clientWidth))
        assert.ok(Math.abs(dock.y + dock.height - 844) <= 1)
      }
    }

    await page.evaluate(async () => {
      window.MS.createTemplate('常规')
      await window.QLS.store.flush()
    })
    await page.focus('#input-water')
    assert.ok(await page.locator('#input-water').evaluate(input => {
      const style = getComputedStyle(input)
      return style.boxShadow === 'none' && style.outlineStyle === 'solid' && ['start', 'left'].includes(style.textAlign)
    }))
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 750 })
      await page.click('#workspace-data-open')
      await assertCentered(page, '#workspace-data-dialog')
      await page.click('#workspace-data-close')
      await page.click('#exp-open-btn')
      await assertCentered(page, '#exp-overlay')
      assert.equal(await page.textContent('#exp-title'), '期望')
      assert.equal(await page.textContent('.exp-sync-btn'), '同步模板·常规')
      assert.match(await page.locator('.exp-sync-btn').evaluate(el => getComputedStyle(el, '::before').content), /↻/)
      assert.ok(await page.locator('.exp-diet-targets .exp-basic-row').evaluateAll(rows => rows.every(row => {
        const [label, total, unit] = [...row.children].map(el => el.getBoundingClientRect())
        const output = row.querySelector('output')
        const center = el => el.y + el.height / 2
        return output && getComputedStyle(output).textAlign === 'right' &&
          total.width >= 36 && label.right <= total.left && total.right <= unit.left &&
          Math.abs(center(label) - center(total)) < 1 && Math.abs(center(unit) - center(total)) < 1
      })), `${width}px 时饮食期望的名称、右对齐合计和单位应在同一行`)
      assert.ok(await page.locator('#exp-cal').evaluate(output => {
        const row = output.parentElement
        const unit = row.querySelector('.exp-u')
        return unit.textContent === 'kcal' && unit.getBoundingClientRect().right <= row.getBoundingClientRect().right &&
          row.scrollWidth <= row.clientWidth && output.clientWidth > 0
      }))
      await page.click('[data-action="add-food"]')
      assert.ok(await page.locator('.exp-food-row').evaluate(row => {
        const headers = document.querySelectorAll('.exp-food-header span')
        const fields = [...row.querySelectorAll('.exp-fi-num')]
        return fields.length === 4 && fields.every((input, i) => {
          const style = getComputedStyle(input)
          const box = input.getBoundingClientRect()
          const header = headers[i + 1].getBoundingClientRect()
          return style.borderTopStyle === 'solid' && parseFloat(style.borderTopWidth) > 0 &&
            Math.abs(box.left + box.width / 2 - header.left - header.width / 2) < 1
        })
      }), `${width}px 时四个营养输入框应与表头对齐`)
      await page.click('#exp-close')
      await page.click('#td-open-btn')
      await assertCentered(page, '#time-detail-overlay')
      await page.click('#td-back')
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.fill('#input-steps', '6420')
    await page.click('#add-food-btn')
    const editor = page.locator('#food-editor-dialog')
    await editor.waitFor()
    await assertCentered(page, '#food-editor-dialog')
    assert.equal(await page.evaluate(() => document.activeElement.matches('input, textarea')), false)
    await page.fill('#food-editor-name', '燕麦牛奶')
    await page.fill('#food-editor-carb', '50')
    await page.fill('#food-editor-protein', '20')
    await page.fill('#food-editor-fat', '10')
    assert.equal(await page.inputValue('#food-editor-cal'), '370')
    await page.click('#food-editor-save')
    await editor.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: /燕麦牛奶/ }).waitFor()
    assert.equal(await page.textContent('#record-save-status'), '待保存')
    assert.equal(await page.textContent('#sum-cal'), '370')
    await page.getByRole('button', { name: /燕麦牛奶/ }).click()
    await page.fill('#food-editor-carb', '60')
    await page.keyboard.press('Escape')
    await editor.waitFor({ state: 'hidden' })
    assert.equal(await page.textContent('#sum-carb'), '50.0')
    for (const width of [1440, 320, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await checkFoodButton()
      assert.ok(await page.locator('#section-diet').evaluate(el => el.scrollWidth <= el.clientWidth))
      if (process.env.E2E_ARTIFACTS) {
        await page.locator('.record-sections').screenshot({
          path: path.join(process.env.E2E_ARTIFACTS, `record-layout-${width}.png`), animations: 'disabled',
        })
      }
    }

    assert.ok(await page.locator('#workspace-main').evaluate(el => {
      const heading = el.querySelector('.workspace-records-heading')
      const top = heading.getBoundingClientRect().top
      el.scrollTop = el.scrollHeight
      return el.scrollTop > 0 && Math.abs(heading.getBoundingClientRect().top - top + el.scrollTop) < 1
    }), '记录日期栏应随内容滚动')
    await page.click('#save-btn')
    await page.click('#nav-report')
    await page.locator('.workspace-report').waitFor()
    assert.ok(await page.locator('#nav-records').isVisible())
    await page.click('#nav-records')
    await page.locator('.workspace-records').waitFor()
    assert.equal(await page.inputValue('#input-steps'), '6420')
    assert.equal(await page.locator('#food-list .food-item').count(), 1)
    await page.click('#prev-day')
    await page.waitForFunction(() => document.querySelector('#food-list .food-item') === null)
    const yesterday = await page.textContent('#date-display')
    await page.click('#date-display')
    await page.click('#qls-cal-next-month')
    await page.click('#qls-cal-today-btn')
    assert.ok(await page.locator('#qls-calendar').isVisible())
    assert.equal(await page.textContent('#date-display'), yesterday)
    const today = page.locator('#qls-calendar .cal-day.today:not(.other-month)')
    assert.equal(await today.getAttribute('data-date'), await page.evaluate(() => window.QLS.today()))
    await today.click()
    await page.getByRole('button', { name: /燕麦牛奶/ }).waitFor()
    assert.equal(await page.inputValue('#input-steps'), '6420')
  } finally { await context.close() }
})

test('周清单展示重叠安排，直接创建、修改与日期定位', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
  try {
    const page = await openPage(context, '/index.html#timeblock')
    await page.evaluate(async () => {
      const { MS, QLS } = window
      const today = QLS.today()
      MS.saveBlock(today, { id: 'brief', label: '回复邮件', startH: 10 + 20 / 60, durationH: 5 / 60, category: 'career' })
      MS.saveBlock(today, { id: 'long', label: '整理会议笔记', startH: 10, durationH: 0.5, category: 'career' })
      await QLS.store.flush()
    })
    const rows = page.locator('.tb-day-col.today .tb-agenda-item')
    const capture = async name => {
      if (process.env.E2E_ARTIFACTS) {
        await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, name + '.png'), animations: 'disabled' })
      }
    }
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 800 })
      await page.click('#tb-goto-today')
      assert.equal(await page.locator('#view-timeblock [data-seg]').count(), 0)
      assert.equal(await page.locator('.tb-grid-day:visible').count(), width > 920 ? 7 : 0)
      assert.deepEqual(await rows.locator('.tb-agenda-time').allTextContents(), ['10:00–10:30', '10:20–10:25'])
      const first = await rows.first().boundingBox()
      const last = await rows.last().boundingBox()
      assert.ok(first.height >= 44 && last.height >= 44 && first.y + first.height <= last.y)
      assert.ok(first.x >= 0 && first.x + first.width <= width)
      assert.ok(await rows.evaluateAll(items => items.every(row =>
        getComputedStyle(row).position === 'static' && row.scrollWidth <= row.clientWidth)))
      await capture('week-list-' + width)
    }
    assert.equal(await page.locator('.tb-day-col.today .is-today').count(), 2)
    assert.ok(await rows.evaluateAll(items => items.every(row => {
      const style = getComputedStyle(row)
      return style.backgroundColor === 'rgba(0, 0, 0, 0)' && !style.boxShadow.includes('inset')
    })))
    await rows.last().click()
    await assertCentered(page, '#tb-modal')
    assert.equal(await page.inputValue('#tb-block-label'), '回复邮件')
    await page.click('#tb-block-cancel')
    const todayColumn = page.locator('.tb-day-col.today')
    const columnBounds = await todayColumn.boundingBox()
    await todayColumn.click({ position: { x: 20, y: columnBounds.height - 8 } })
    assert.equal(await page.locator('#tb-modal').isVisible(), false)
    assert.deepEqual(await page.locator('#view-timeblock .tb-mode-btn:visible').allTextContents(), ['周', '月', '年', '模板'])
    assert.equal(await page.locator('.tb-ideal-col').isVisible(), false)
    assert.equal(await page.locator('#view-timeblock button[data-agenda-block]').count(), 2)

    const nextWeekDay = page.locator('.tb-week-date[aria-current="date"] + .tb-week-date')
    const nextWeekKey = await nextWeekDay.getAttribute('data-week-date')
    await nextWeekDay.click()
    assert.equal(await nextWeekDay.getAttribute('aria-pressed'), 'true')
    assert.ok(await page.locator(`.tb-day-col[data-date="${nextWeekKey}"]`).isVisible())
    assert.equal(await todayColumn.isVisible(), false)
    await page.click('#tb-goto-today')
    assert.ok(await todayColumn.isVisible())

    await rows.last().click()
    await assertCentered(page, '#tb-modal')
    assert.equal(await page.inputValue('#tb-block-start'), '10:20')
    await page.fill('#tb-block-label', '回复客户邮件')
    await page.fill('#tb-block-notes', '确认会议信息')
    await capture('edit-mobile')
    await page.setViewportSize({ width: 1440, height: 900 })
    await assertCentered(page, '#tb-modal')
    await capture('edit-desktop')
    await page.click('#tb-block-save')
    await page.locator('#tb-modal').waitFor({ state: 'hidden' })
    assert.equal(new URL(page.url()).hash, '#timeblock')
    await page.evaluate(() => window.QLS.setThemeMode('dark'))
    await capture('week-dark')
    await page.evaluate(() => window.QLS.setThemeMode('system'))
    await rows.last().getByText('回复客户邮件').waitFor()
    assert.deepEqual(await rows.locator('.tb-agenda-label').allTextContents(), ['整理会议笔记', '回复客户邮件'])
    const nextDate = page.locator('.tb-day-col.today + .tb-day-col .tb-grid-day')
    const nextKey = await nextDate.getAttribute('data-grid-date')
    await nextDate.click()
    assert.equal(await page.locator('#tb-modal').isVisible(), false)
    await page.click('#tb-add')
    assert.equal(await page.inputValue('#tb-block-date'), nextKey)
    assert.equal(await page.locator('#tb-block-date').isEnabled(), true)
    await page.fill('#tb-block-label', '准备资料')
    await page.click('#tb-block-save')
    await page.locator(`.tb-day-body[data-date="${nextKey}"]`).getByText('准备资料').waitFor()
    assert.equal(await nextDate.getAttribute('aria-pressed'), 'true')
    assert.match(await page.locator(`.tb-day-body[data-date="${nextKey}"]`).textContent(), /准备资料/)
    assert.equal(await page.locator(`.tb-day-body[data-date="${nextKey}"] .is-today`).count(), 0)
    await page.click('#tb-goto-today')
    await page.locator(`.tb-day-body[data-date="${nextKey}"] button[data-agenda-block]`).click()
    assert.equal(await page.inputValue('#tb-block-date'), nextKey)
    await page.click('#tb-block-cancel')
    await page.setViewportSize({ width: 1280, height: 800 })

    await page.evaluate(async () => {
      const { MS, QLS } = window
      const today = QLS.today()
      for (let i = 0; i < 20; i++) {
        MS.saveBlock(today, { id: 'dense-' + i, label: '整理笔记 ' + i, startH: 12 + i / 4, durationH: 0.25 })
      }
      await QLS.store.flush()
    })
    await page.click('#tb-goto-today')
    assert.equal(await rows.count(), 22)
    const wrapper = page.locator('#tb-wrapper')
    await wrapper.evaluate(el => { el.scrollTop = el.scrollHeight })
    assert.ok(await wrapper.evaluate(el => el.scrollTop > 0 && [...el.querySelectorAll('.tb-header-cell')].every(header =>
      Math.abs(header.getBoundingClientRect().top - el.getBoundingClientRect().top) <= 2)))
    await rows.last().click()
    assert.equal(await page.inputValue('#tb-block-label'), '整理笔记 19')
    await page.keyboard.press('Escape')
    await page.locator('#tb-modal').waitFor({ state: 'hidden' })
  } finally { await context.close() }
})

test('真实规划日历：月历与年历直接编辑清单，保存后保持日期', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
  try {
    const page = await openPage(context, '/index.html#timeblock')
    const data = await page.evaluate(async () => {
      const { QLS, MS } = window
      const anchor = QLS.parseDateKey(QLS.today())
      const batch = [-1, 0, 1].map(offset => QLS.dateKey(QLS.addDays(anchor, offset)))
      const detached = QLS.dateKey(new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() < 15 ? 24 : 5))
      const repeatMonth = (anchor.getMonth() + 5) % 12
      const repeated = [10, 11, 12, 13].map(day => QLS.dateKey(new Date(anchor.getFullYear(), repeatMonth, day)))
      MS.saveBlocksFromEditor({
        origDate: batch[0], targetDates: batch,
        block: { label: '晨间阅读', startH: 9, durationH: 1, seriesId: 'tbs_calendar' },
      }, null)
      await QLS.store.flush()
      MS.saveBlock(detached, { id: 'single-calendar', label: '一次安排', startH: 14, durationH: 1 })
      await QLS.store.flush()
      MS.saveRepeatBlock({
        label: '固定计划', startH: 10, durationH: 0.5,
        repeat: { baseDate: repeated[0], unit: 'day', interval: 1 },
        untilDate: repeated[2], excludedDates: [repeated[1]],
      })
      await QLS.store.flush()
      return { batch, detached, repeated, selected: batch[1] }
    })
    const planner = page.locator('#view-timeblock')
    const dateCell = key => page.locator(`[data-calendar-date="${key}"]`)
    const mode = key => page.locator(`[data-calendar-mode-button="${key}"]`).click()
    const agenda = page.locator('#tb-day-agenda')
    const capture = async name => {
      if (process.env.E2E_ARTIFACTS) {
        await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, `planner-${name}.png`), animations: 'disabled' })
      }
    }

    await mode('month')
    await dateCell(data.selected).click()
    assert.ok(await dateCell(data.selected).evaluate(cell => cell.classList.contains('has-blocks')))
    assert.equal(await dateCell(data.detached).getAttribute('aria-pressed'), 'false')
    const month = await page.locator('#tb-calendar-dates').boundingBox()
    const details = await agenda.boundingBox()
    assert.ok(details.x >= month.x + month.width, '宽屏当天清单应在月历旁边')
    await capture('month-desktop')
    await agenda.getByText('晨间阅读', { exact: true }).click()
    await assertCentered(page, '#tb-modal')
    await page.fill('#tb-block-label', '调整后阅读')
    await page.getByRole('checkbox', { name: '同步到此日期及之后的关联时间块' }).check()
    await page.click('#tb-block-save')
    await agenda.getByText('调整后阅读', { exact: true }).waitFor()
    assert.equal(await planner.getAttribute('data-calendar-mode'), 'month')
    assert.equal(await dateCell(data.selected).getAttribute('aria-pressed'), 'true')
    const labels = await page.evaluate(keys => keys.map(key => window.MS.loadBlocks(key)[0].label), data.batch)
    assert.deepEqual(labels, ['晨间阅读', '调整后阅读', '调整后阅读'])

    await dateCell(data.detached).click()
    await page.click('#tb-add')
    assert.equal(await page.inputValue('#tb-block-date'), data.detached)
    await page.click('#tb-block-cancel')
    await agenda.getByRole('button', { name: /一次安排/ }).click()
    await page.evaluate(() => { window.confirm = () => true })
    await page.click('#tb-block-delete')
    await agenda.getByText('这一天还没有安排').waitFor()
    assert.equal(await dateCell(data.detached).getAttribute('aria-description'), null)

    await mode('year')
    assert.equal(await page.locator('#tb-calendar-dates .tb-month').count(), 12)
    assert.equal(await dateCell(data.detached).getAttribute('aria-pressed'), 'true')
    assert.equal(await dateCell(data.repeated[0]).getAttribute('aria-description'), '有安排')
    assert.equal(await dateCell(data.repeated[1]).getAttribute('aria-description'), null)
    assert.equal(await dateCell(data.repeated[2]).getAttribute('aria-description'), '有安排')
    assert.equal(await dateCell(data.repeated[3]).getAttribute('aria-description'), null)
    await dateCell(data.selected).click()
    await capture('year-desktop')
    await agenda.getByText('调整后阅读', { exact: true }).click()
    await assertCentered(page, '#tb-modal')
    await page.fill('#tb-block-notes', '在年历中修改')
    await page.click('#tb-block-save')
    await page.locator('#tb-modal').waitFor({ state: 'hidden' })
    assert.equal(await planner.getAttribute('data-calendar-mode'), 'year')
    assert.equal(await dateCell(data.selected).getAttribute('aria-pressed'), 'true')
    await assertAgendaNotes(page, agenda.getByRole('button', { name: /调整后阅读/ }), '在年历中修改')
    assert.equal(await page.evaluate(date => window.MS.loadBlocks(date)[0].notes, data.selected), '在年历中修改')

    await mode('week')
    assert.equal(await page.locator(`[data-grid-date="${data.selected}"]`).getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('.tb-day-col:not(.tb-ideal-col)').count(), 7)

    await page.setViewportSize({ width: 320, height: 720 })
    await mode('month')
    assert.equal(await agenda.isVisible(), false)
    await dateCell(data.selected).click()
    await agenda.waitFor()
    const panel = await agenda.boundingBox()
    const dock = await page.getByRole('navigation', { name: '主导航' }).boundingBox()
    assert.ok(panel.y + panel.height <= dock.y, '手机清单应位于导航上方')
    assert.ok(await page.locator('#workspace-main').evaluate(el => el.scrollWidth <= el.clientWidth))
    await capture('month-mobile')
    await assertAgendaNotes(page, agenda.getByRole('button', { name: /调整后阅读/ }), '在年历中修改')
    await agenda.getByText('调整后阅读', { exact: true }).click()
    await assertCentered(page, '#tb-modal')
    assert.equal(await page.inputValue('#tb-block-date'), data.selected)
    await page.click('#tb-block-cancel')
    await page.locator('#tb-add').press('Enter')
    assert.equal(await page.inputValue('#tb-block-date'), data.selected)
    await page.click('#tb-block-cancel')
    await agenda.waitFor()
    await page.click('#tb-close-agenda')
    await agenda.waitFor({ state: 'hidden' })
    assert.equal(await dateCell(data.selected).getAttribute('aria-pressed'), 'true')
  } finally { await context.close() }
})

async function touchSwipe(page) {
  const session = await page.context().newCDPSession(page)
  return async (startX, startY, endX, endY) => {
    const send = (type, points) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points })
    await send('touchStart', [{ x: startX, y: startY }])
    for (let step = 1; step <= 8; step++) {
      await send('touchMove', [{ x: startX + (endX - startX) * step / 8, y: startY + (endY - startY) * step / 8 }])
    }
    await send('touchEnd', [])
  }
}

test('手机日程抽屉：先随手指上拉，抵达顶部才滚动，松手不误开编辑窗口', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  try {
    const page = await openPage(context, '/index.html#timeblock')
    const swipe = await touchSwipe(page)
    const date = await page.evaluate(async () => {
      const { MS, QLS } = window
      const today = QLS.today()
      for (let i = 0; i < 15; i++) {
        MS.saveBlock(today, { id: 'agenda-' + i, label: '安排 ' + i, startH: 8 + i / 2, durationH: 0.5 })
      }
      await QLS.store.flush()
      return today
    })
    await page.locator('[data-calendar-mode-button="month"]').tap()
    await page.locator(`[data-calendar-date="${date}"]`).tap()
    const agenda = page.locator('#tb-day-agenda')
    const grip = agenda.locator('.tb-agenda-grip')
    const body = agenda.locator('.tb-agenda-body')
    await page.touchscreen.tap(195, 96)
    await agenda.waitFor({ state: 'hidden' })
    assert.equal(await page.locator('#view-timeblock').getAttribute('data-calendar-mode'), 'month')
    await page.locator(`[data-calendar-date="${date}"]`).tap()
    const start = await agenda.boundingBox()
    const top = (await page.locator('#workspace-main').boundingBox()).y
    await swipe(195, start.y + 10, 195, start.y - 90)
    const partial = await agenda.boundingBox()
    assert.ok(partial.y < start.y && partial.y > top)
    assert.equal(await body.evaluate(el => getComputedStyle(el).overflowY), 'clip')
    assert.equal(await body.evaluate(el => el.scrollTop), 0)
    await swipe(195, partial.y + 10, 195, top)
    assert.ok(Math.abs((await agenda.boundingBox()).y - top) < 1)
    assert.equal(await body.evaluate(el => getComputedStyle(el).overflowY), 'auto')
    await swipe(195, 510, 195, 350)
    await page.waitForFunction(() => document.querySelector('.tb-agenda-body').scrollTop > 0)
    assert.equal(await page.locator('#tb-modal').isVisible(), false)
    await swipe(195, top + 10, 195, start.y + 10)
    assert.equal((await agenda.boundingBox()).height, start.height)
    assert.equal(await body.evaluate(el => el.scrollTop), 0)
    await grip.tap()
    assert.equal(await body.evaluate(el => el.scrollTop), 0)
  } finally { await context.close() }
})

test('真实滑动切换：手机手势、桌面横向滚动及弹窗内交互', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  try {
    const page = await openPage(context, '/index.html#home')
    const swipe = await touchSwipe(page)
    const route = async view => page.waitForFunction(view => location.hash === `#${view}`, view)
    const main = await page.locator('#workspace-main').boundingBox()
    const y = main.y + 20
    const timers = await page.locator('#view-inprogress').boundingBox()
    const timerY = timers.y + timers.height / 2
    const panel = page.locator('#ip-sources-panel')
    const grip = page.locator('.ip-source-grip')
    const handle = await grip.boundingBox()
    assert.ok(Math.abs(handle.x + handle.width - timers.x - timers.width) < 2)
    const timerHeading = await page.locator('#view-inprogress > .workspace-card-heading').boundingBox()
    assert.ok(handle.y >= timerHeading.y + timerHeading.height, '抽屉把手应完整位于标题操作行下方')
    assert.equal(await page.locator('#view-inprogress button').filter({ hasText: '计时源' }).count(), 0)
    await swipe(handle.x + handle.width / 2, timerY, timers.x + 18, timerY)
    await panel.waitFor()
    assert.equal((await page.locator('#view-inprogress').boundingBox()).height, timers.height)
    assert.equal(new URL(page.url()).hash, '#home')
    await swipe(timers.x + 18, timerY, timers.x + timers.width - 12, timerY)
    await panel.waitFor({ state: 'hidden' })
    await page.click('#home-add-plan')
    await page.fill('#tb-block-label', '滑动测试')
    await page.click('#tb-block-save')
    const row = await page.locator('#home-agenda button').boundingBox()
    const startX = row.x + row.width / 2
    const startY = row.y + row.height / 2
    await swipe(startX, startY, startX - 22, startY)
    assert.equal(new URL(page.url()).hash, '#home')
    assert.equal(await page.locator('#tb-modal').isVisible(), false)
    await swipe(startX, startY, startX - 48, startY)
    await route('timeblock')
    assert.equal(await page.locator('#tb-modal').isVisible(), false)
    await swipe(382, y, 125, y)
    await route('timeline')
    await swipe(382, y, 125, y)
    await route('records')
    await page.fill('#input-steps', '3579')
    await swipe(382, y, 125, y)
    await route('report')
    await page.locator('#report-content .empty-state').waitFor()
    assert.equal(await page.getAttribute('#nav-report', 'aria-current'), 'page')
    await swipe(8, y, 260, y)
    await route('records')
    assert.equal(await page.inputValue('#input-steps'), '3579')
    await page.click('#save-btn')
    await swipe(8, main.y + 60, 8, main.y + 260)
    assert.equal(new URL(page.url()).hash, '#records')

    await page.click('#add-food-btn')
    await assertCentered(page, '#food-editor-dialog')
    const food = await page.locator('#food-editor-dialog').boundingBox()
    await swipe(food.x + food.width - 12, food.y + 52, food.x + 30, food.y + 52)
    assert.equal(new URL(page.url()).hash, '#records')
    assert.equal(await page.locator('#food-editor-dialog').isVisible(), true)
    await page.keyboard.press('Escape')
    await page.locator('#food-editor-dialog').waitFor({ state: 'hidden' })
    await swipe(8, y, 260, y)
    await route('timeline')
    await swipe(8, y, 260, y)
    await route('timeblock')
    // The mobile week is a regular list, so it can also be used to switch workspaces.
    const week = await page.locator('#tb-wrapper').boundingBox()
    await swipe(week.x + week.width - 20, week.y + 110, week.x + 20, week.y + 110)
    await route('timeline')
    await swipe(8, y, 260, y)
    await route('timeblock')
    await swipe(8, y, 260, y)
    await route('home')
    await page.waitForFunction(() => document.querySelector('#home-steps').textContent === '3,579 步')

    await page.setViewportSize({ width: 1440, height: 900 })
    const desktop = await page.locator('#workspace-main').boundingBox()
    await page.mouse.move(desktop.x + 15, desktop.y + 30)
    await page.mouse.wheel(55, 0)
    await route('timeblock')
    await page.mouse.wheel(260, 0)
    assert.equal(new URL(page.url()).hash, '#timeblock')
    await page.waitForTimeout(220)
    await page.mouse.wheel(-260, 0)
    await route('home')
    await page.mouse.move(desktop.x + 300, desktop.y + desktop.height - 50)
    await page.mouse.down()
    await page.mouse.move(desktop.x + 235, desktop.y + desktop.height - 50, { steps: 8 })
    await page.mouse.up()
    await route('timeblock')

    await page.setViewportSize({ width: 980, height: 800 })
    await page.waitForFunction(() => {
      const grid = document.querySelector('#tb-wrapper')
      return grid.scrollWidth > grid.clientWidth
    })
    const grid = await page.locator('#tb-wrapper').boundingBox()
    await page.locator('#tb-wrapper').evaluate(el => { el.scrollLeft = 0 })
    await page.mouse.move(grid.x + 50, grid.y + 100)
    await page.mouse.wheel(260, 0)
    await page.waitForFunction(() => document.querySelector('#tb-wrapper').scrollLeft > 0)
    assert.equal(new URL(page.url()).hash, '#timeblock')
    await page.click('[data-app-link="home"]')
    await route('home')
    await page.mouse.move(desktop.x + 35, desktop.y + 35)
    await page.mouse.down()
    await page.mouse.move(desktop.x + 180, desktop.y + 35, { steps: 8 })
    await page.mouse.up()
    assert.equal(new URL(page.url()).hash, '#home', '首页向右滑动不会循环到记录')
  } finally { await context.close() }
})

test('真实旧入口：旧页面地址转到 index 中对应的视图', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const page = await openPage(context, '/MAERS-QuantiLife/report.html')
    assert.equal(new URL(page.url()).pathname, '/index.html')
    assert.equal(new URL(page.url()).hash, '#report')
    assert.equal(await page.locator('.workspace-report').isVisible(), true)
    assert.equal(await page.locator('[data-app-view="report"]').isVisible(), true)
    assert.equal(await page.locator('[data-app-view="records"]').isVisible(), false)
    assert.equal(await page.getAttribute('#nav-report', 'aria-current'), 'page')
  } finally { await context.close() }
})

test('真实 IndexedDB：数据在刷新后保留，业务键不写入 localStorage', async (t) => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext()
  try {
    const page = await openPage(context, '/index.html#records')
    assert.equal(await page.evaluate(() => window.QLS.store.mode), 'indexeddb')

    await page.evaluate(async () => {
      window.QLS.store.set('quantilife_2026-10-15', { date: '2026-10-15', basics: { steps: 4321 } })
      await window.QLS.store.flush()
    })
    await page.reload()
    await page.waitForFunction(() => window.QLS?.storageReady?.())
    assert.equal(await page.evaluate(() => window.QLS.store.get('quantilife_2026-10-15').basics.steps), 4321)
    assert.equal(await page.evaluate(() => localStorage.getItem('quantilife_2026-10-15')), null)
  } finally {
    await context.close()
  }
})

test('真实 BroadcastChannel：Schedule 结束计时后，另一标签页的 QuantiLife 记录页自动出现同步事件', async (t) => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext()
  try {
    const ql = await openPage(context, '/index.html#records')
    const schedule = await openPage(context, '/index.html#schedule')

    await schedule.evaluate(() => {
      const start = new Date()
      start.setHours(9, 0, 0, 0)
      const task = window.MS.startInProgressTask({ title: '端到端计时', category: 'learn', tags: ['阅读'], now: start.getTime() })
      window.MS.finishInProgressTask(task.id, start.getTime() + 3600 * 1000)
    })

    await ql.waitForFunction(() => window.QL.timeDetail.getEvents().some(ev => ev._isSync && ev.name === '端到端计时'), null, { timeout: 5000 })
    // 页面可见内容同步更新：时间卡片出现已记录时长
    await ql.waitForFunction(() => document.body.textContent.includes('1h'), null, { timeout: 5000 })
  } finally {
    await context.close()
  }
})

test('真实 <dialog>：任务弹窗以模态方式打开，Esc 关闭', async (t) => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext()
  try {
    const page = await openPage(context, '/index.html#schedule')
    await page.click('#nav-timeline')
    await page.click('.timeline-inline-add[data-tier="short"]')
    assert.equal(await page.evaluate(() => document.querySelector('#task-modal').matches(':modal')), true)
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => document.querySelector('#task-modal').open), false)
  } finally {
    await context.close()
  }
})

test('真实 IndexedDB 并发：没有广播时同时新增的任务全部保留', async (t) => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext()
  try {
    await context.addInitScript(() => { window.BroadcastChannel = undefined })
    const a = await openPage(context, '/index.html#schedule')
    const b = await openPage(context, '/index.html#schedule')
    await Promise.all([
      a.evaluate(async () => {
        window.MS.saveTaskOrGoal({ title: '并发任务 A', tier: 'short' })
        await window.QLS.store.flush()
      }),
      b.evaluate(async () => {
        window.MS.saveTaskOrGoal({ title: '并发任务 B', tier: 'short' })
        await window.QLS.store.flush()
      }),
    ])
    const viewer = await openPage(context, '/index.html#schedule')
    assert.deepEqual(await viewer.evaluate(() => window.MS.loadTasks().map(task => task.title).sort()), ['并发任务 A', '并发任务 B'])
  } finally { await context.close() }
})

test('真实手动保存：未提交的输入只留在当前页面，关闭后重新打开仍为上次保存的值', async (t) => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const page = await openPage(context, '/index.html#records')
    await page.fill('#input-steps', '1234')
    await page.click('#save-btn')
    await page.locator('#record-save-status[data-state="saved"]').waitFor()
    assert.match(await page.textContent('#toast'), /^已保存 /)
    await page.fill('#input-steps', '6789')
    await page.click('#workspace-data-open')
    await page.click('#workspace-data-close')
    await page.waitForTimeout(900)
    assert.equal(await page.textContent('#record-save-status'), '待保存')
    assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('qls_pending_day_'))), false)
    const key = await page.evaluate(() => window.QLS.QL_PREFIX + window.QLS.today())
    assert.equal((await readDiskValue(page, key)).basics.steps, 1234)
    await page.close()
    const restored = await openPage(context, '/index.html#records')
    assert.equal(await restored.inputValue('#input-steps'), '1234')
  } finally { await context.close() }
})

test('真实静态服务：大小写绕过与根目录开发文件均返回拒绝', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext()
  try {
    for (const pathname of ['/Tests/qls-test-data.json', '/Scripts/dev-server.js', '/NODE_MODULES/jsdom/package.json', '/package.json']) {
      assert.equal((await context.request.get(baseUrl + pathname)).status(), 403, pathname)
    }
    assert.equal((await context.request.get(baseUrl + '/common/js/core.js')).status(), 200)
  } finally { await context.close() }
})

test('真实午夜时间块：保存 23:59–00:00 后刷新仍保持最后一分钟', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext()
  try {
    const page = await openPage(context, '/index.html#schedule')
    await page.evaluate(() => window.MS.openBlockModal({ dateStr: '2026-10-28', startH: 23 + 59 / 60, durationH: 1 / 60 }))
    await page.fill('#tb-block-label', '午夜前一分钟')
    await page.click('#tb-block-save')
    await page.evaluate(() => window.QLS.store.flush())
    await page.reload()
    await page.waitForFunction(() => window.QLS?.storageReady?.())
    assert.equal(await page.evaluate(() => window.MS.loadBlocks('2026-10-28')[0].startH), 23 + 59 / 60)
  } finally { await context.close() }
})

test('真实任务弹窗：收到广播后只改备注，保留另一页已保存的新标题', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const a = await openPage(context, '/index.html#schedule')
    const task = await a.evaluate(async () => {
      const task = window.MS.saveTaskOrGoal({ title: '旧标题', tier: 'short' })
      await window.QLS.store.flush()
      return task
    })
    const b = await openPage(context, '/index.html#schedule')
    await a.evaluate(id => window.MS.openModal(id), task.id)
    await b.evaluate(async id => {
      window.MS.saveTaskOrGoal({ id, title: '另一页的新标题' })
      await window.QLS.store.flush()
    }, task.id)
    await a.waitForFunction(id => window.MS.loadTasks().find(task => task.id === id)?.title === '另一页的新标题', task.id)
    await a.fill('#modal-notes', '只修改备注')
    await a.click('#modal-save')
    await a.evaluate(() => window.QLS.store.flush())
    const tasks = await readDiskValue(a, 'schedule_tasks')
    assert.equal(tasks[0].title, '另一页的新标题')
    assert.equal(tasks[0].notes, '只修改备注')
  } finally { await context.close() }
})

test('真实连续保存：1000 提交期间再保存 2000，重试后界面与磁盘仍为 2000', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const page = await openPage(context, '/index.html#records')
    const key = await page.evaluate(() => {
      const input = document.querySelector('#input-steps')
      for (const value of ['1000', '2000']) {
        input.value = value
        input.dispatchEvent(new Event('input', { bubbles: true }))
        document.querySelector('#save-btn').click()
      }
      return window.QLS.QL_PREFIX + window.QLS.today()
    })
    await waitUntil(async () => (await readDiskValue(page, key))?.basics.steps === 2000, 5000, '第二次输入未能落盘')
    assert.equal(await page.inputValue('#input-steps'), '2000')
    await page.click('#save-btn')
    await page.evaluate(() => window.QLS.store.flush())
    assert.equal(await page.inputValue('#input-steps'), '2000')
    assert.equal((await readDiskValue(page, key)).basics.steps, 2000)
  } finally { await context.close() }
})

test('真实多标签页：打开 B 不提交活跃 A 的输入，A 随后保存 2000 成功', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const a = await openPage(context, '/index.html#records')
    await a.fill('#input-steps', '1000')
    const key = await a.evaluate(() => window.QLS.QL_PREFIX + window.QLS.today())
    const b = await openPage(context, '/index.html#records')
    assert.equal(await readDiskValue(b, key), null)
    assert.equal(await b.inputValue('#input-steps'), '')
    await a.fill('#input-steps', '2000')
    await a.click('#save-btn')
    await waitUntil(async () => (await readDiskValue(a, key))?.basics.steps === 2000, 5000, '手动保存失败')
    await a.click('#save-btn')
    await a.evaluate(() => window.QLS.store.flush())
    assert.equal(await a.inputValue('#input-steps'), '2000')
    assert.equal((await readDiskValue(a, key)).basics.steps, 2000)
  } finally { await context.close() }
})

test('真实保存失败重试：2000 写入失败后仍保留输入，再次保存落盘为 2000', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const page = await openPage(context, '/index.html#records')
    const result = await page.evaluate(async () => {
      const key = window.QLS.QL_PREFIX + window.QLS.today()
      const put = IDBObjectStore.prototype.put
      let fail = true
      IDBObjectStore.prototype.put = function (record, ...args) {
        if (fail && record.key === key && JSON.parse(record.raw)?.basics?.steps === 2000) {
          fail = false
          throw new DOMException('injected second write failure', 'QuotaExceededError')
        }
        return put.call(this, record, ...args)
      }
      try {
        const input = document.querySelector('#input-steps')
        for (const value of ['1000', '2000']) {
          input.value = value
          input.dispatchEvent(new Event('input', { bubbles: true }))
          document.querySelector('#save-btn').click()
        }
        return { key, saved: await window.QL.flushEditor(), input: input.value }
      } finally { IDBObjectStore.prototype.put = put }
    })
    assert.equal(result.saved, false)
    assert.equal(result.input, '2000')
    assert.equal((await readDiskValue(page, result.key)).basics.steps, 1000)
    await page.click('#save-btn')
    assert.equal(await page.evaluate(() => window.QL.flushEditor()), true)
    assert.equal(await page.inputValue('#input-steps'), '2000')
    assert.equal((await readDiskValue(page, result.key)).basics.steps, 2000)
  } finally { await context.close() }
})

test('真实崩溃恢复：点击保存后事务中断，页面销毁释放所有权后恢复已提交的内容', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const page = await openPage(context, '/index.html#records')
    await page.fill('#input-steps', '3456')
    const key = await page.evaluate(() => {
      window.QL.saveDayData = () => true
      window.QLS.store.flush = () => new Promise(() => {})
      document.querySelector('#save-btn').click()
      return window.QLS.QL_PREFIX + window.QLS.today()
    })
    await page.fill('#input-steps', '9999')
    assert.equal(await readDiskValue(page, key), null)
    const client = await context.newCDPSession(page)
    const crashed = page.waitForEvent('crash')
    void client.send('Page.crash').catch(() => {})
    await crashed
    await page.close()
    const restored = await openPage(context, '/index.html#records')
    assert.equal((await readDiskValue(restored, key)).basics.steps, 3456)
    assert.equal(await restored.inputValue('#input-steps'), '3456')
  } finally { await context.close() }
})

test('真实时间块弹窗：旧名称读书、另一页改学习，本页保存备注后磁盘仍为学习', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const a = await openPage(context, '/index.html#schedule')
    await a.evaluate(async () => {
      window.MS.saveBlock('2026-10-28', { id: 'reading', label: '读书', startH: 9, durationH: 1 })
      await window.QLS.store.flush()
      window.MS.openBlockModal({ dateStr: '2026-10-28', block: window.MS.loadBlocks('2026-10-28')[0] })
    })
    const b = await openPage(context, '/index.html#schedule')
    await b.evaluate(async () => {
      window.MS.saveBlock('2026-10-28', { ...window.MS.loadBlocks('2026-10-28')[0], label: '学习' })
      await window.QLS.store.flush()
    })
    await a.waitForFunction(() => window.MS.loadBlocks('2026-10-28')[0].label === '学习')
    await a.fill('#tb-block-notes', '只改备注')
    await a.click('#tb-block-save')
    await a.waitForFunction(() => !document.querySelector('#tb-modal').open)
    const key = await a.evaluate(() => window.QLS.TIMEBLOCK_KEY)
    const block = (await readDiskValue(a, key))['2026-10-28'][0]
    assert.equal(block.label, '学习')
    assert.equal(block.notes, '只改备注')
  } finally { await context.close() }
})

test('真实批量时间块：失败保留输入，重试只同步所选日期及之后的关联块', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const page = await openPage(context, '/index.html#schedule')
    const dates = ['2026-10-26', '2026-10-28', '2026-11-04']
    const key = 'schedule_timeblocks'
    await page.evaluate(async targetDates => {
      const { MS, QLS } = window
      MS.saveBlocksFromEditor({
        origDate: targetDates[0], targetDates,
        block: { label: '晨读', startH: 9, durationH: 1, seriesId: 'tbs_reading' },
      }, null)
      await QLS.store.flush()
      MS.saveBlock(targetDates[2], { id: 'unrelated', label: '晨读', startH: 14, durationH: 1 })
      await QLS.store.flush()
      const dateStr = targetDates[1]
      MS.openBlockModal({ dateStr, block: MS.loadBlocks(dateStr)[0] })
    }, dates)
    const before = await readDiskValue(page, key)
    const scope = page.getByRole('checkbox', { name: '同步到此日期及之后的关联时间块' })
    assert.equal(await scope.isChecked(), false)
    await page.fill('#tb-block-label', '晨间阅读')
    await scope.check()
    if (process.env.E2E_ARTIFACTS) {
      await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, 'timeblock-sync-desktop.png'), animations: 'disabled' })
    }
    await page.setViewportSize({ width: 320, height: 568 })
    if (process.env.E2E_ARTIFACTS) {
      await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, 'timeblock-sync-mobile.png'), animations: 'disabled' })
    }
    await page.evaluate(storageKey => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (record, ...args) {
        if (record.key === storageKey) {
          IDBObjectStore.prototype.put = put
          throw new DOMException('injected timeblock save failure', 'QuotaExceededError')
        }
        return put.call(this, record, ...args)
      }
    }, key)
    await page.click('#tb-block-save')
    await page.waitForFunction(() => !document.querySelector('#tb-block-save').disabled && document.querySelector('#toast').textContent.includes('保存失败'))
    assert.deepEqual(await readDiskValue(page, key), before)
    assert.equal(await page.inputValue('#tb-block-label'), '晨间阅读')
    assert.equal(await scope.isChecked(), true)

    await page.click('#tb-block-save')
    await page.waitForFunction(() => !document.querySelector('#tb-modal').open)
    const saved = await readDiskValue(page, key)
    assert.deepEqual(saved[dates[0]], before[dates[0]])
    for (const date of dates.slice(1)) {
      assert.deepEqual(saved[date], [{ ...before[date][0], label: '晨间阅读' }, ...before[date].slice(1)])
    }
  } finally { await context.close() }
})

test('真实量化写入失败：任务完成与一小时记录整体回滚，刷新重试后一次入账', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const page = await openPage(context, '/index.html#home')
    const fixture = await page.evaluate(async () => {
      const start = new Date()
      start.setHours(9, 0, 0, 0)
      const task = window.MS.startInProgressTask({ title: '一小时阅读', category: 'learn', tags: ['阅读'], now: start.getTime() })
      window.MS.pauseInProgressTask(task.id, start.getTime() + 3600000)
      await window.QLS.store.flush()
      window.MS.renderInProgress()
      const key = window.QLS.QL_PREFIX + task.date
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (record, ...args) {
        if (record.key === key) {
          IDBObjectStore.prototype.put = put
          throw new DOMException('injected day write failure', 'QuotaExceededError')
        }
        return put.call(this, record, ...args)
      }
      return { id: task.id, dayKey: key, tasksKey: window.QLS.INPROGRESS_KEY }
    })
    await page.click(`#view-inprogress .ip-card[data-ip-card-id="${fixture.id}"] .ip-task-chip`)
    await page.click(`[data-ip-action="finish"][data-id="${fixture.id}"]`)
    assert.equal(await page.evaluate(() => window.QLS.store.flush().then(() => true, () => false)), false)
    assert.equal((await readDiskValue(page, fixture.tasksKey))[0].status, 'paused')
    assert.equal(await readDiskValue(page, fixture.dayKey), null)
    await page.locator('#view-inprogress .ip-task-chip').waitFor()
    await page.reload()
    await page.waitForFunction(() => window.QLS?.storageReady?.())
    await page.locator('#view-inprogress .ip-card').waitFor()
    await page.click(`#view-inprogress .ip-card[data-ip-card-id="${fixture.id}"] .ip-task-chip`)
    await page.click(`[data-ip-action="finish"][data-id="${fixture.id}"]`)
    await page.evaluate(() => window.QLS.store.flush())
    assert.equal((await readDiskValue(page, fixture.tasksKey))[0].status, 'completed')
    const day = await readDiskValue(page, fixture.dayKey)
    assert.equal(day.time.learn, 1)
    assert.equal(day.timeEvents.length, 1)
  } finally { await context.close() }
})

test('真实计时源：从添加窗口保存，刷新后点击源直接计时，删除源保留原任务', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', hasTouch: true, viewport: { width: 390, height: 844 } })
  try {
    const page = await openPage(context, '/index.html#inprogress')
    const sources = page.locator('.ip-source')
    const timer = page.locator('#view-inprogress')
    const panel = page.locator('#ip-sources-panel')
    const grip = timer.locator('.ip-source-grip')
    const dragSources = async (open, reversePixels = 0, shouldOpen = open) => {
      await timer.scrollIntoViewIfNeeded()
      const bounds = await timer.boundingBox()
      const heading = timer.locator('header').first()
      const headingX = (await heading.boundingBox()).x
      const handle = await grip.boundingBox()
      const x = handle.x + handle.width / 2
      const y = handle.y + handle.height / 2
      assert.ok(Math.abs(x - (open ? bounds.x + bounds.width : bounds.x)) < 16)
      const direction = open ? -1 : 1
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 70 * direction, y, { steps: 5 })
      const position = await panel.boundingBox()
      assert.ok(Math.abs(position.x - (bounds.x + (open ? bounds.width - 70 : 70))) < 3)
      assert.ok(await panel.evaluate(el => {
        const style = getComputedStyle(el)
        return parseFloat(style.borderTopLeftRadius) > 0 && parseFloat(style.borderBottomLeftRadius) > 0 &&
          style.boxShadow !== 'none'
      }))
      const moved = await grip.boundingBox()
      assert.ok(Math.abs(moved.x + moved.width / 2 - position.x) < 2)
      assert.equal((await heading.boundingBox()).x, headingX)
      if (reversePixels) {
        await page.mouse.move(x + (70 - reversePixels) * direction, y, { steps: 4 })
      }
      await page.mouse.up()
      assert.equal(await panel.evaluate(el => !el.inert), shouldOpen)
      await panel.waitFor({ state: shouldOpen ? 'visible' : 'hidden' })
      await timer.evaluate(el => Promise.allSettled(el.getAnimations({ subtree: true })
        .filter(animation => animation.effect?.getComputedTiming?.().iterations !== Infinity)
        .map(animation => animation.finished)))
      assert.equal((await timer.boundingBox()).height, bounds.height, '滑动计时源时保持进行中卡片原高')
    }
    await page.click('#home-start-timer')
    await page.fill('#ip-task-title', '阅读')
    await page.click('#ip-color-swatches [data-category="learn"]')
    await linkTimerTag(page, '书籍')
    await linkTimerTag(page, '学习')
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      const actions = page.locator('#ip-add-modal .modal-actions')
      assert.ok(await actions.evaluate(el => el.scrollWidth <= el.clientWidth))
      const swatches = await page.locator('#ip-color-swatches > *').evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().toJSON()))
      assert.equal(swatches.length, 8)
      assert.ok(swatches.every(el => el.top < swatches[0].bottom && el.bottom > swatches[0].top))
      assert.ok(await page.locator('#ip-tag-search').evaluate(el => el.clientWidth >= 128))
      const buttons = await actions.locator('button:visible').evaluateAll(items => items.map(el => el.getBoundingClientRect().y))
      assert.equal(new Set(buttons).size, 1)
      if (process.env.E2E_ARTIFACTS) {
        await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, `timer-add-${width}.png`), animations: 'disabled' })
      }
    }
    await page.click('#ip-add-source')
    await page.locator('#ip-add-modal').waitFor({ state: 'hidden' })
    await dragSources(true, 10, false)
    await dragSources(true, 9, true)
    await sources.waitFor()
    assert.equal(await page.locator('.ip-card').count(), 0)
    assert.equal(await sources.locator('.ip-source-edit use').getAttribute('href'), '#qls-icon-pencil')
    const saved = await readDiskValue(page, 'schedule_timer_sources')
    assert.equal(saved[0].title, '阅读')
    assert.equal(saved[0].category, 'learn')
    assert.deepEqual(saved[0].tags, ['书籍', '学习'])
    await sources.locator('.ip-source-name').click()
    await panel.waitFor({ state: 'hidden' })
    const first = await page.locator('.ip-card').getAttribute('data-ip-card-id')
    assert.equal(await page.locator('.ip-card').getByText('添加为源').count(), 0)
    await page.click('.ip-card .ip-task-chip')
    await page.click('[data-ip-action="pause"]')
    assert.equal(await page.locator('.ip-card').getByText('添加为源').count(), 0)
    assert.deepEqual(await page.locator('#ip-task-detail-modal .ip-actions button').allTextContents(), ['放弃', '继续', '结束'])
    assert.equal(await page.locator('#ip-add-modal').isVisible(), false)
    await page.click('#ip-task-detail-close')
    await page.evaluate(() => window.QLS.store.flush())
    await page.reload()
    await dragSources(true)
    await sources.waitFor()
    assert.equal(await page.locator('#view-inprogress').isVisible(), true)
    await page.evaluate(() => window.QLS.setThemeMode('dark'))
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      assert.ok(await sources.evaluate(el => el.scrollWidth <= el.clientWidth))
      assert.ok(await page.locator('#view-inprogress').evaluate(el => el.scrollWidth <= el.clientWidth))
      assert.ok(await page.locator('.ip-card').evaluate(el => el.scrollWidth <= el.clientWidth))
      const start = await sources.locator('.ip-source-start').boundingBox()
      const edit = await sources.locator('.ip-source-edit').boundingBox()
      assert.ok(start.width >= 64 && start.height >= 44, `${width}px 时计时源触发区域应足够大`)
      assert.equal(edit.width, 40)
      assert.equal(edit.height, 40)
      assert.ok(start.x < edit.x && start.x + start.width > edit.x + edit.width && edit.height < start.height)
      assert.ok(await sources.evaluate(el => {
        const rect = el.getBoundingClientRect()
        const edit = el.querySelector('.ip-source-edit').getBoundingClientRect()
        const hit = (x, y) => document.elementFromPoint(x, y)?.closest('[data-ip-action]')?.dataset.ipAction
        const center = edit.x + edit.width / 2
        return hit(center, edit.y + edit.height / 2) === 'edit-source' &&
          hit(edit.left + 4, edit.y + edit.height / 2) === 'edit-source' &&
          hit(center, edit.bottom - 4) === 'edit-source' &&
          hit(center, rect.top + 2) === 'start-source' &&
          hit(center, rect.bottom - 2) === 'start-source' &&
          hit(rect.right - 2, edit.y + edit.height / 2) === 'start-source'
      }), `${width}px 时只有编辑按钮区域触发编辑`)
      if (process.env.E2E_ARTIFACTS) {
        await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, `timer-source-${width}.png`), animations: 'disabled' })
      }
    }
    const bounds = await sources.boundingBox()
    await page.mouse.click(bounds.x + bounds.width - 2, bounds.y + bounds.height / 2)
    assert.equal(await page.locator('#ip-add-modal').isVisible(), false)
    const tasks = await page.evaluate(() => window.MS.loadInProgressTasks())
    assert.equal(tasks.length, 2)
    assert.equal(tasks[0].status, 'running')
    assert.deepEqual(tasks[0].tags, ['书籍', '学习'])
    assert.equal(tasks[0].category, 'learn')
    assert.notEqual(tasks[0].id, first)
    assert.equal(tasks[1].status, 'paused')
    await panel.waitFor({ state: 'hidden' })
    await dragSources(true)
    await sources.locator('.ip-source-edit').click()
    assert.equal(await page.textContent('#ip-add-modal-title'), '编辑计时源')
    assert.equal(await page.inputValue('#ip-task-title'), '阅读')
    await page.fill('#ip-task-title', '书籍阅读')
    await page.click('[data-remove-tag="学习"]')
    await page.click('#ip-add-save')
    await page.locator('#ip-add-modal').waitFor({ state: 'hidden' })
    assert.deepEqual(await readDiskValue(page, 'schedule_timer_sources'), [
      { id: 'learn:书籍阅读', title: '书籍阅读', category: 'learn', tags: ['书籍'] },
    ])
    await sources.locator('.ip-source-edit').click()
    page.once('dialog', dialog => {
      assert.match(dialog.message(), /确定删除计时源/)
      dialog.accept()
    })
    await page.click('#ip-settle-delete')
    await sources.waitFor({ state: 'hidden' })
    await page.evaluate(() => window.QLS.store.flush())
    assert.deepEqual(await readDiskValue(page, 'schedule_timer_sources'), [])
    assert.equal(await page.locator('.ip-card').count(), 2)
    await dragSources(false)
    await page.click('#home-start-timer')
    await page.fill('#ip-task-title', '散步')
    await page.click('#ip-add-source')
    await page.locator('#ip-add-modal').waitFor({ state: 'hidden' })
    await dragSources(true)
    await sources.waitFor()
    assert.equal(await page.locator('#ip-add-modal').isVisible(), false)
    assert.equal(await page.locator('.ip-card').count(), 2)
    assert.equal(await sources.locator('.ip-source-name').textContent(), '散步')
  } finally { await context.close() }
})

test('真实历史任务：窄屏日期与标题同一行，名称和时长分别打开详情和调整窗口', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  try {
    const page = await openPage(context, '/index.html#home')
    const date = await page.evaluate(async () => {
      const { MS, QLS } = window
      const at = hour => new Date(new Date().getFullYear(), 11, 31, hour).getTime()
      const task = MS.startInProgressTask({ title: '健身', category: 'health', tags: ['健身'], now: at(9) })
      MS.pauseInProgressTask(task.id, at(10))
      MS.resumeInProgressTask(task.id, at(11))
      MS.finishInProgressTask(task.id, at(12))
      MS.today = () => task.date
      await QLS.store.flush()
      return task.date
    })
    await page.click('#ip-history-toggle')
    const header = page.locator('.ip-history-heading')
    const row = page.locator('#ip-history-modal .ip-card')
    const dateIcons = await header.evaluateHandle(el => [...el.querySelectorAll('svg')])
    for (const day of ['12月31日', '1月1日']) {
      for (const width of [320, 360, 390, 420, 430, 768, 1440]) {
        await page.setViewportSize({ width, height: 844 })
        assert.ok(await header.evaluate(el => {
          const boxes = [...el.querySelectorAll('h2, button')].map(item => item.getBoundingClientRect())
          const center = box => box.top + box.height / 2
          return el.scrollWidth <= el.clientWidth && boxes.every(box => Math.abs(center(box) - center(boxes[0])) < 1)
        }), `${width}px ${day} 标题、日期和关闭按钮应在同一行`)
      }
      if (day === '12月31日') await page.click('#ip-history-next')
    }
    await page.click('#ip-history-prev')
    assert.ok(await dateIcons.evaluate(icons => icons.every(icon => icon.isConnected)))
    await dateIcons.dispose()
    await page.setViewportSize({ width: 320, height: 700 })
    assert.ok(await row.evaluate(el => {
      const time = el.querySelector('.ip-timer-digits').getBoundingClientRect()
      const moodBtn = el.querySelector('.ip-btn-mood')
      const mood = moodBtn.getBoundingClientRect()
      const border = getComputedStyle(moodBtn)
      return time.right <= mood.left && time.top < mood.bottom && time.bottom > mood.top &&
        time.width >= 44 && time.height >= 44 && parseFloat(border.borderTopWidth) > 0 && border.borderTopStyle === 'solid'
    }))
    const detail = page.locator('#ip-add-modal')
    const duration = page.locator('#ip-settle-modal')
    await row.locator('.ip-card-title').click()
    await assertCentered(page, '#ip-add-modal')
    assert.equal(await duration.isVisible(), false)
    assert.equal(await detail.locator('h2').textContent(), '任务详情')
    assert.equal(await detail.locator('#ip-add-source').isVisible(), false)
    assert.equal(await detail.locator('#ip-task-tags-label').textContent(), '关联标签(可选)')
    assert.equal(await detail.locator('#ip-task-tags input, #ip-task-tags [contenteditable]').count(), 0)
    assert.equal(await detail.locator('#ip-color-label').textContent(), '分类 / 标签')
    assert.equal(await detail.locator('#ip-tag-search').getAttribute('placeholder'), '搜索标签')
    assert.equal(await page.locator('input:not(#ip-tag-search)[placeholder], textarea[placeholder]').count(), 0)
    assert.ok(await detail.evaluate(el => {
      const [name, category, tags] = ['#ip-task-title', '#ip-color-swatches', '#ip-task-tags']
        .map(selector => el.querySelector(selector).getBoundingClientRect())
      return name.bottom < category.top && category.bottom < tags.top &&
        name.width === category.width && tags.width === category.width
    }))
    assert.ok(await detail.locator('.tb-modal, .modal-actions, .tb-color-row, .tb-tag-picker-grid').evaluateAll(
      nodes => nodes.every(el => el.scrollWidth <= el.clientWidth)))
    assert.equal(await detail.locator('.modal-actions button:visible').evaluateAll(nodes => new Set(nodes.map(el => el.offsetTop)).size), 1)
    await detail.locator('[data-category="learn"]').click()
    await page.click('[data-remove-tag="健身"]')
    await linkTimerTag(page, '运动学习')
    assert.equal(await detail.locator('#ip-task-tags [data-remove-tag]').getAttribute('data-remove-tag'), '运动学习')
    await page.click('#ip-add-save')
    await detail.waitFor({ state: 'hidden' })
    assert.equal((await readDiskValue(page, 'quantilife_' + date)).time.learn, 2)
    await row.locator('.ip-timer-digits').click()
    await assertCentered(page, '#ip-settle-modal')
    assert.equal(await detail.isVisible(), false)
    assert.equal(await duration.locator('h2').textContent(), '调整时长')
    assert.equal(await duration.locator('.tb-color-row, #ip-task-title, #ip-task-tags, #ip-settle-delete').count(), 0)
    assert.ok(await duration.locator('.modal, .modal-actions, .ip-settle-seg-row').evaluateAll(
      nodes => nodes.every(el => el.scrollWidth <= el.clientWidth)))
    const total = duration.locator('#ip-settle-total')
    assert.equal(await total.textContent(), '02:00')
    await total.click()
    const wheel = page.locator('#qls-wheel-picker')
    await assertCentered(page, '#qls-wheel-picker')
    assert.equal(await wheel.locator('.wp-title').textContent(), '总时长')
    assert.equal(await wheel.locator('#qls-wp-h').getAttribute('aria-valuemax'), '23')
    assert.equal(await wheel.locator('#qls-wp-m').getAttribute('aria-valuemax'), '59')
    await wheel.locator('#qls-wp-h').press('ArrowUp')
    for (let i = 0; i < 5; i++) await wheel.locator('#qls-wp-m').press('ArrowDown')
    await wheel.locator('.wp-confirm').click()
    assert.equal(await total.textContent(), '01:05')
    await page.click('#ip-settle-save')
    await duration.waitFor({ state: 'hidden' })
    const record = await readDiskValue(page, 'quantilife_' + date)
    assert.equal(record.time.learn, 1.08)
    assert.equal(record.time.health || 0, 0)
    assert.equal(await row.locator('.ip-timer-digits').textContent(), '1h5m')
    await row.locator('.ip-card-title').click()
    assert.equal(await detail.locator('.tb-color-swatch.selected').getAttribute('data-category'), 'learn')
    page.once('dialog', prompt => prompt.accept())
    await page.click('#ip-settle-delete')
    await detail.waitFor({ state: 'hidden' })
    assert.equal(await row.count(), 0)
    assert.equal((await readDiskValue(page, 'quantilife_' + date))?.time?.learn || 0, 0)
  } finally { await context.close() }
})

test('真实累计 30 小时：打开调整面板直接保存，刷新后仍为 30 小时', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const page = await openPage(context, '/index.html#home')
    const fixture = await page.evaluate(async () => {
      const start = new Date()
      start.setHours(9, 0, 0, 0)
      const task = window.MS.startInProgressTask({ title: '三十小时', category: 'learn', tags: ['阅读'], now: start.getTime() })
      window.MS.finishInProgressTask(task.id, start.getTime() + 30 * 3600000)
      await window.QLS.store.flush()
      return { id: task.id, key: window.QLS.INPROGRESS_KEY }
    })
    await page.click('#ip-history-toggle')
    await page.click(`#ip-history-modal [data-ip-action="edit"][data-id="${fixture.id}"]`)
    assert.equal(await page.textContent('#ip-settle-total'), '30:00')
    await page.click('#ip-settle-save')
    await page.evaluate(() => window.QLS.store.flush())
    await page.locator('#ip-settle-modal').waitFor({ state: 'hidden' })
    assert.equal(await page.locator('#ip-history-modal').isVisible(), true)
    await page.reload()
    await page.waitForFunction(() => window.QLS?.storageReady?.())
    assert.equal((await readDiskValue(page, fixture.key))[0].finalHours, 30)
  } finally { await context.close() }
})

test('真实跨日分段：28 日创建、29 日结束时间调至 10:30，29 日记 1.5 小时', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const page = await openPage(context, '/index.html#home')
    const id = await page.evaluate(async () => {
      window.MS.today = () => '2026-10-28'
      const at = (day, hour) => new Date(2026, 9, day, hour).getTime()
      const task = window.MS.startInProgressTask({ title: '跨日阅读', category: 'learn', tags: ['阅读'], now: at(28, 9) })
      window.MS.pauseInProgressTask(task.id, at(28, 10))
      window.MS.resumeInProgressTask(task.id, at(29, 9))
      window.MS.finishInProgressTask(task.id, at(29, 10))
      await window.QLS.store.flush()
      return task.id
    })
    await page.click('#ip-history-toggle')
    await page.click(`#ip-history-modal [data-ip-action="edit"][data-id="${id}"]`)
    await page.click('[data-seg-field="endHm"][data-seg-idx="1"]')
    for (let minute = 0; minute < 30; minute++) await page.locator('#qls-wp-m').press('ArrowDown')
    await page.click('#qls-wheel-picker .wp-confirm')
    assert.equal(await page.textContent('#ip-settle-total'), '02:30')
    await page.click('#ip-settle-save')
    await page.evaluate(() => window.QLS.store.flush())
    await page.locator('#ip-settle-modal').waitFor({ state: 'hidden' })
    assert.equal(await page.locator('#ip-history-modal').isVisible(), true)
    assert.equal((await readDiskValue(page, 'quantilife_2026-10-28')).time.learn, 1)
    assert.equal((await readDiskValue(page, 'quantilife_2026-10-29')).time.learn, 1.5)
  } finally { await context.close() }
})

test('真实自定义列：直接创建、弹窗切换、量化名称与时间联动，刷新后保留', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } })
  try {
    const schedule = await openPage(context, '/index.html#timeblock')
    const quanti = await openPage(context, '/index.html#records')
    assert.equal(await quanti.textContent('#exp-open-btn'), '期望')
    await quanti.click('#exp-open-btn')
    assert.match(await quanti.textContent('#toast'), /请先创建自定义模板/)
    assert.equal(await quanti.locator('#exp-overlay').evaluate(dialog => dialog.open), false)
    await schedule.click('[data-calendar-mode-button="template"]')
    assert.equal(await schedule.locator('#tb-week-strip, #tb-add, .tb-nav-top, .tb-calendar-overview').evaluateAll(nodes => nodes.every(el => el.hidden)), true)
    await schedule.click('#tb-manage-templates')
    assert.equal(await schedule.evaluate(() => document.activeElement.matches('input, textarea')), false)
    await schedule.fill('#tb-template-name', '工作')
    await schedule.click('#tb-template-add')
    await schedule.waitForFunction(() => document.querySelector('#tb-template-name').value === '' && !document.querySelector('#tb-template-add').disabled)
    const workId = await schedule.evaluate(() => window.MS.loadActiveTemplate().id)
    await schedule.click(`[data-template-select="${workId}"]`)
    await schedule.waitForFunction(() => !document.querySelector('#tb-templates-modal').open)
    await schedule.click('#tb-add-template-block')
    await schedule.evaluate(() => { document.querySelector('#tb-block-end').value = '11:00' })
    await schedule.fill('#tb-block-label', '工作安排')
    await schedule.click('#tb-block-save')
    await schedule.waitForFunction(() => !document.querySelector('#tb-modal').open)
    await quanti.waitForFunction(() => window.MS.loadActiveTemplate()?.name === '工作' && window.QL.loadExpectations().time.basic.hours === 2)

    await schedule.click('#tb-manage-templates')
    await schedule.fill('#tb-template-name', '假期')
    await schedule.click('#tb-template-add')
    await schedule.waitForFunction(() => document.querySelector('#tb-template-name').value === '' && !document.querySelector('#tb-template-add').disabled)
    await quanti.waitForFunction(() => window.MS.loadActiveTemplate()?.name === '假期' && window.QL.loadExpectations().time.basic.hours === 0)
    if (process.env.E2E_ARTIFACTS) await schedule.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, 'custom-columns-mobile.png') })
    await schedule.click(`[data-template-select="${workId}"]`)
    await schedule.waitForFunction(() => !document.querySelector('#tb-templates-modal').open)
    await schedule.waitForFunction(() => location.hash === '#timeblock')
    await schedule.locator('.tb-ideal-title').waitFor()
    await schedule.reload()
    await schedule.waitForFunction(() => window.QLS?.storageReady?.())
    await schedule.click('[data-calendar-mode-button="template"]')
    assert.equal(await schedule.textContent('.tb-ideal-title'), '工作')
    assert.match(await schedule.textContent('.tb-ideal-col'), /工作安排/)
    await schedule.setViewportSize({ width: 1440, height: 900 })
    assert.deepEqual(await schedule.locator('.tb-calendar-modes button').allTextContents(), ['周', '月', '年', '模板'])
    assert.equal(await schedule.locator('.tb-ideal-col').isVisible(), true)
    await schedule.click('[data-calendar-mode-button="week"]')
    await schedule.locator('.tb-day-col.today').waitFor()
    assert.equal(await schedule.locator('.tb-day-col').count(), 7)
    assert.equal(await schedule.locator('.tb-ideal-col').count(), 0)
    await schedule.click('[data-calendar-mode-button="template"]')
    assert.match(await schedule.textContent('.tb-ideal-col'), /工作安排/)
    const data = await readDiskValue(schedule, 'schedule_timeblocks')
    assert.equal(data._templates.activeId, workId)
    assert.equal(data._templates.items.length, 2)
    assert.equal((await readDiskValue(schedule, 'quantilife_expectations')).time.basic.hours, 2)
    await quanti.waitForFunction(() => window.MS.loadActiveTemplate()?.name === '工作')
    await quanti.click('#exp-open-btn')
    assert.equal(await quanti.textContent('#exp-title'), '期望')
    assert.equal(await quanti.textContent('.exp-sync-btn'), '同步模板·工作')
    await quanti.fill('.exp-time-cat[data-tk="basic"] .exp-time-total', '1')
    assert.equal(await quanti.textContent('.exp-sync-btn'), '同步模板·未同步')
    await quanti.click('.exp-sync-btn')
    assert.equal(await quanti.textContent('.exp-sync-btn'), '同步模板·工作')
    if (process.env.E2E_ARTIFACTS) {
      await quanti.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, 'custom-targets-mobile.png'), animations: 'disabled' })
    }
  } finally { await context.close() }
})

test('真实自定义列保存失败：不留下半套量化数据，名称保留并可重试', async t => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const page = await openPage(context, '/index.html#timeblock')
    await page.click('[data-calendar-mode-button="template"]')
    await page.click('#tb-manage-templates')
    await page.fill('#tb-template-name', '生活')
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (record, ...args) {
        if (record.key === window.QLS.EXPECTATIONS_KEY) {
          IDBObjectStore.prototype.put = put
          throw new DOMException('injected template projection failure', 'QuotaExceededError')
        }
        return put.call(this, record, ...args)
      }
    })
    await page.click('#tb-template-add')
    await page.waitForFunction(() => !document.querySelector('#tb-template-add').disabled && document.querySelector('#toast')?.textContent.includes('保存失败'))
    assert.equal(await page.inputValue('#tb-template-name'), '生活')
    assert.equal(await page.locator('#tb-templates-modal').evaluate(dialog => dialog.open), true)
    assert.equal(await readDiskValue(page, 'schedule_timeblocks'), null)
    assert.equal(await readDiskValue(page, 'quantilife_expectations'), null)
    await page.click('#tb-template-add')
    await page.waitForFunction(() => document.querySelector('#tb-template-name').value === '')
    assert.equal((await readDiskValue(page, 'schedule_timeblocks'))._templates.items[0].name, '生活')
    assert.ok((await readDiskValue(page, 'quantilife_expectations')).time)
    if (process.env.E2E_ARTIFACTS) await page.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, 'custom-columns-desktop.png') })
  } finally { await context.close() }
})

async function pairDevices(sender, receiver) {
  for (const page of [sender, receiver]) {
    await page.routeWebSocket('wss://0.peerjs.com/**', socket => socket.close())
    await page.click('#workspace-data-open')
    await page.click('#qls-transfer-btn')
    await page.locator('#device-transfer-dialog').waitFor()
    assert.equal(await page.locator('#workspace-data-dialog').isVisible(), false)
  }
  await sender.click('[data-transfer-mode="code"]')
  await receiver.click('[data-transfer-mode="code"]')
  await receiver.click('[data-transfer-role="receive"]')
  await sender.waitForFunction(() => document.querySelector('#transfer-local-code').value.startsWith('QLS1.'))
  await receiver.fill('#transfer-remote-code', await sender.inputValue('#transfer-local-code'))
  await receiver.click('#transfer-connect')
  await receiver.waitForFunction(() => document.querySelector('#transfer-local-code').value.startsWith('QLS1.'))
  await sender.fill('#transfer-remote-code', await receiver.inputValue('#transfer-local-code'))
  await sender.click('#transfer-connect')
  await sender.waitForFunction(() => document.querySelector('#transfer-status').textContent.includes('已连接'))
  await receiver.waitForFunction(() => document.querySelector('#transfer-status').textContent.includes('已连接'))
}

test('真实设备互传：两个独立浏览器数据区交换连接码，离线直传大段中文，确认覆盖后可恢复', async t => {
  if (skipIfNoBrowser(t)) return
  const sendContext = await browser.newContext({ serviceWorkers: 'block' })
  const receiveContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } })
  try {
    const sender = await openPage(sendContext, '/')
    const receiver = await openPage(receiveContext, '/')
    await sender.evaluate(async () => {
      window.MS.saveTaskOrGoal({ title: '发送端任务' })
      window.MS.createTemplate('工作')
      window.MS.saveBlock('ideal', { label: '阅读', category: 'learn', startH: 9, durationH: 2 })
      window.QL.saveDayData({ date: '2026-11-02', basics: { steps: 8000 }, moodNote: '中文互传数据。'.repeat(20000), timeEvents: [] })
      await window.QLS.store.flush()
    })
    await receiver.evaluate(async () => {
      window.MS.saveTaskOrGoal({ title: '接收端原任务' })
      window.QL.saveDayData({ date: '2026-10-01', basics: { steps: 99 }, timeEvents: [] })
      await window.QLS.store.flush()
    })
    // 页面装载后阻断 HTTP 请求；连接码和业务数据交换不依赖信令或其他网络服务。
    await sendContext.route('**/*', route => route.abort())
    await receiveContext.route('**/*', route => route.abort())
    await pairDevices(sender, receiver)
    await sender.click('#transfer-send')
    await receiver.waitForFunction(() => !document.querySelector('#transfer-preview').hidden)
    assert.equal((await readDiskValue(receiver, 'schedule_tasks'))[0].title, '接收端原任务', '确认前不能覆盖')
    if (process.env.E2E_ARTIFACTS) await receiver.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, 'device-transfer-receive-mobile.png') })
    await receiver.click('#transfer-accept')
    await receiver.waitForFunction(() => document.querySelector('#transfer-status').textContent.includes('已替换并保存'))
    await sender.waitForFunction(() => document.querySelector('#transfer-status').textContent.includes('对方已确认并保存'))
    assert.equal((await readDiskValue(receiver, 'schedule_tasks'))[0].title, '发送端任务')
    assert.equal(await readDiskValue(receiver, 'quantilife_2026-10-01'), null)
    assert.equal((await readDiskValue(receiver, 'quantilife_2026-11-02')).moodNote.length, '中文互传数据。'.repeat(20000).length)
    assert.equal((await readDiskValue(receiver, 'schedule_timeblocks'))._templates.items[0].name, '工作')
    assert.equal((await readDiskValue(receiver, 'quantilife_expectations')).time.learn.hours, 2)
    receiver.once('dialog', dialog => dialog.accept())
    await receiver.click('#transfer-restore')
    await receiver.waitForFunction(() => document.querySelector('#transfer-status').textContent.includes('已恢复到'))
    assert.equal((await readDiskValue(receiver, 'schedule_tasks'))[0].title, '接收端原任务')
    assert.ok(await readDiskValue(receiver, 'quantilife_2026-10-01'))
    assert.equal(await readDiskValue(receiver, 'quantilife_2026-11-02'), null)
  } finally { await sendContext.close(); await receiveContext.close() }
})

test('真实设备互传：保存失败不产生半覆盖，接收端保留预览并能再次确认', async t => {
  if (skipIfNoBrowser(t)) return
  const a = await browser.newContext({ serviceWorkers: 'block' }), b = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const sender = await openPage(a, '/'), receiver = await openPage(b, '/')
    await sender.evaluate(async () => { window.MS.saveTaskOrGoal({ title: '发送数据' }); await window.QLS.store.flush() })
    await receiver.evaluate(async () => { window.MS.saveTaskOrGoal({ title: '原数据' }); await window.QLS.store.flush() })
    await pairDevices(sender, receiver)
    await sender.click('#transfer-send')
    await receiver.waitForFunction(() => !document.querySelector('#transfer-preview').hidden)
    await receiver.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (record, ...args) {
        if (record.key === '__transfer_receipt__') { IDBObjectStore.prototype.put = put; throw new DOMException('空间不足', 'QuotaExceededError') }
        return put.call(this, record, ...args)
      }
    })
    await receiver.click('#transfer-accept')
    await receiver.waitForFunction(() => document.querySelector('#transfer-status').classList.contains('error'))
    assert.equal((await readDiskValue(receiver, 'schedule_tasks'))[0].title, '原数据')
    assert.equal(await readDiskValue(receiver, '__transfer_recovery__'), null)
    assert.equal(await receiver.locator('#transfer-preview').evaluate(element => element.hidden), false)
    await receiver.click('#transfer-accept')
    await sender.waitForFunction(() => document.querySelector('#transfer-status').textContent.includes('对方已确认并保存'))
    assert.equal((await readDiskValue(receiver, 'schedule_tasks'))[0].title, '发送数据')
  } finally { await a.close(); await b.close() }
})

test('公共配对实测：官方 PeerJS 短码配对、双方确认、直传及刷新后点击设备重连', async t => {
  if (!process.env.E2E_PUBLIC_PAIRING) { t.skip('设置 E2E_PUBLIC_PAIRING=1 才连接官方公共服务'); return }
  if (skipIfNoBrowser(t)) return
  const a = await browser.newContext({ serviceWorkers: 'block' }), b = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } })
  try {
    for (const context of [a, b]) await context.addInitScript(() => {
      const NativePeer = window.RTCPeerConnection
      window.pairingPeerConnections = []
      window.RTCPeerConnection = class extends NativePeer {
        constructor(config) { super(config); window.pairingPeerConnections.push(this) }
      }
    })
    const sender = await openPage(a, '/'), receiver = await openPage(b, '/')
    const errors = []
    sender.on('pageerror', e => errors.push(e.message)); receiver.on('pageerror', e => errors.push(e.message))
    async function online(page) {
      await page.click('#workspace-data-open')
      await page.click('#qls-transfer-btn')
      try { await page.waitForFunction(() => document.querySelector('#transfer-status').textContent.includes('已连接公共配对服务'), null, { timeout: 25000 }) }
      catch (error) { throw new Error('公共服务未就绪：' + await page.textContent('#transfer-status'), { cause: error }) }
    }
    await online(sender); await online(receiver)
    await sender.fill('#transfer-public-name', '配对测试电脑'); await sender.click('#transfer-public-rename')
    await receiver.fill('#transfer-public-name', '配对测试手机'); await receiver.click('#transfer-public-rename')
    await sender.evaluate(async () => { window.MS.saveTaskOrGoal({ title: '公共配对直传' }); await window.QLS.store.flush() })
    await receiver.click('[data-transfer-role="receive"]')
    await receiver.waitForFunction(() => /^\d{3}$/.test(document.querySelector('#transfer-public-local-code').textContent))
    if (process.env.E2E_ARTIFACTS) await receiver.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, 'peerjs-code-mobile.png') })
    await sender.fill('#transfer-public-remote-code', await receiver.textContent('#transfer-public-local-code'))
    await sender.click('#transfer-public-connect')
    await sender.locator('#transfer-public-request').waitFor({ state: 'visible' })
    await receiver.locator('#transfer-public-request').waitFor({ state: 'visible' })
    await sender.click('#transfer-public-approve'); await receiver.click('#transfer-public-approve')
    try { await sender.waitForFunction(() => document.querySelector('#transfer-status').textContent.includes('已连接，可以发送'), null, { timeout: 20000 }) }
    catch(error) { throw new Error('配对后未连接：' + await sender.textContent('#transfer-status') + ' / ' + await receiver.textContent('#transfer-status'), { cause: error }) }
    const originalReceiver = await readDiskValue(receiver, 'qls_paired_devices')
    assert.equal(originalReceiver.peers.length, 1)
    await sender.click('#transfer-send')
    await receiver.locator('#transfer-preview').waitFor({ state: 'visible' }); await receiver.click('#transfer-accept')
    await sender.waitForFunction(() => document.querySelector('#transfer-status').textContent.includes('对方已确认并保存'))
    assert.equal((await readDiskValue(receiver, 'schedule_tasks'))[0].title, '公共配对直传')
    assert.equal((await readDiskValue(receiver, 'qls_paired_devices')).id, originalReceiver.id)
    await sender.click('#transfer-close'); await receiver.click('#transfer-close')
    await sender.reload(); await receiver.reload()
    await sender.waitForFunction(() => window.QLS?.storageReady()); await receiver.waitForFunction(() => window.QLS?.storageReady())
    await online(sender); await online(receiver)
    await sender.locator('#transfer-public-devices button').filter({ hasText: '配对测试手机' }).click()
    await sender.waitForFunction(() => document.querySelector('#transfer-status').textContent.includes('已连接，可以发送'))
    assert.equal(await receiver.locator('#transfer-public-request').isVisible(), false)
    assert.equal((await readDiskValue(receiver, 'qls_paired_devices')).id, originalReceiver.id)
    assert.equal(errors.length, 0, errors.join('\n'))
    // PeerJS briefly constructs and closes a capability probe; inspect the live application connections.
    for (const page of [sender, receiver]) assert.equal(await page.evaluate(() => {
      const live = window.pairingPeerConnections.filter(pc => pc.connectionState !== 'closed')
      return live.length > 0 && live.every(pc => !pc.getConfiguration().iceServers?.length)
    }), true, '实际应用连接均显式禁用 STUN/TURN')
    if (process.env.E2E_ARTIFACTS) await receiver.screenshot({ path: path.join(process.env.E2E_ARTIFACTS, 'peerjs-paired-mobile.png') })
  } finally { await a.close(); await b.close() }
})

test('真实 Service Worker：预缓存完成后断网仍可打开各子系统页面', async (t) => {
  if (skipIfNoBrowser(t)) return
  const context = await browser.newContext()
  try {
    const page = await openPage(context, '/')
    // 等待 SW 激活并接管页面，且清单内每个资源都已进入缓存（逐项核对，不依赖条目数量）
    // 注意：page.waitForFunction 不会等待异步谓词，因此在 Node 侧轮询 evaluate 结果
    await waitUntil(() => page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration()
      if (registration?.active?.state !== 'activated' || !navigator.serviceWorker.controller) return false
      const names = (await caches.keys()).filter(name => name.startsWith('maers-qls-'))
      if (names.length !== 1) return false
      const cache = await caches.open(names[0])
      const text = await (await fetch('/precache-manifest.js')).text()
      const manifest = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
      for (const url of [...manifest.shell, ...manifest.rest]) {
        if (!(await cache.match(new URL(url, location.origin + '/')))) return false
      }
      return true
    }), 30000, 'Service Worker 未在期限内完成预缓存')

    // 真实断网：关闭服务器（Chromium 的 setOffline 会在 SW 介入前拦截导航，无法代表真实离线）
    await stopServer()
    for (const pathname of ['/', '/index.html#timeblock', '/index.html#timeline', '/index.html#inprogress', '/index.html#records', '/index.html#report', '/MAERS-Schedule/index.html']) {
      const offlinePage = await context.newPage()
      const failures = []
      offlinePage.on('requestfailed', request => failures.push(request.url()))
      await offlinePage.goto(`${baseUrl}${pathname}`)
      await offlinePage.waitForFunction(() => window.QLS?.storageReady?.(), null, { timeout: 10000 })
      if (pathname === '/index.html#records') {
        await offlinePage.click('#td-open-btn')
        await offlinePage.click('.tag-cat-header[data-cat="entertainment"]')
        await offlinePage.fill('#new-tag-entertainment', '听音乐')
        await offlinePage.click('[data-add-cat="entertainment"]')
        await offlinePage.waitForFunction(() => document.querySelector('#new-tag-entertainment').value === '')
        assert.ok(await offlinePage.locator('.tag-cat-header svg, .tag-cat-body.open svg').evaluateAll(
          icons => icons.length === 9 && icons.every(icon => icon.getBBox().width > 0)))
        await offlinePage.click('[data-edit-tag="听音乐"]')
        await offlinePage.fill('#tag-editor-name', '听歌')
        await offlinePage.click('#tag-editor-category [data-category="health"]')
        offlinePage.once('dialog', dialog => dialog.accept())
        await offlinePage.click('#tag-editor-save')
        await offlinePage.locator('#tag-cat-body-health [data-edit-tag="听歌"]').waitFor()
      }
      if (pathname === '/') {
        const icons = await offlinePage.evaluate(async () => {
          const linked = [...document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')]
            .map(link => ({ src: link.href, purpose: 'any' }))
          const manifestUrl = document.querySelector('link[rel="manifest"]').href
          const manifest = await (await fetch(manifestUrl)).json()
          const installed = manifest.icons.map(icon => ({ ...icon, src: new URL(icon.src, manifestUrl).href }))
          return Promise.all([...linked, ...installed].map(async icon => {
            const img = new Image()
            img.src = icon.src
            await img.decode()
            const canvas = document.createElement('canvas')
            canvas.width = img.naturalWidth
            canvas.height = img.naturalHeight
            const ctx = canvas.getContext('2d')
            ctx.drawImage(img, 0, 0)
            const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data
            const corner = '#' + [r, g, b].map(channel => channel.toString(16).padStart(2, '0')).join('')
            return { src: icon.src, purpose: icon.purpose, alpha, corner, background: manifest.background_color }
          }))
        })
        assert.ok(icons.some(icon => icon.src.includes('/icon.ico')), 'Windows 窗口图标应可离线加载')
        for (const icon of icons) {
          assert.equal(icon.alpha, icon.purpose === 'maskable' ? 255 : 0, `${icon.src} 的角部透明度`)
          if (icon.purpose === 'maskable') assert.equal(icon.corner, icon.background)
        }
      }
      assert.deepEqual(failures.filter(url => url.startsWith(baseUrl)), [], `${pathname} 离线时存在加载失败的资源`)
      await offlinePage.close()
    }
  } finally {
    await context.close()
  }
})
