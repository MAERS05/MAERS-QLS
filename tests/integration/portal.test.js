/**
 * 门户（主页）全局备份导入集成测试 (tests/integration/portal.test.js)
 * 验证跨系统原子导入：QuantiLife 与 Schedule 条目合并后一次性写入，任一失败整体回滚。
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createPage, click, waitFor } = require('../helpers/dom')

/** 通过隐藏的文件选择框向主页注入一份备份 JSON */
function importViaPortal(page, json) {
  const { window, document } = page
  page.module('common/js/json-transfer.js').jsonTransfer.chooseImportMode = async () => 'replace'
  const input = document.getElementById('qls-import-file')
  const text = JSON.stringify(json)
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [{ size: text.length, text: async () => text }],
  })
  input.dispatchEvent(new window.Event('change'))
}

const dayData = (date, steps) => ({
  date, basics: { steps, sleep: 0, water: 0 }, diet: [], timeEvents: [], mood: null,
})

/** 等待 Toast 出现指定文案 */
const waitToast = (document, fragment) => waitFor(() => document.body.textContent.includes(fragment))

test('启动默认页面与主导航一致，仅在下次无指定页面时生效', async () => {
  const page = createPage('index.html')
  const { document, window, QLS } = page
  const select = document.querySelector('#startup-page')
  const current = doc => doc.querySelector('[aria-current="page"]').dataset.appLink
  const links = [...document.querySelectorAll('[data-app-link]')]
  assert.deepEqual([...select.options].map(option => [option.value, option.textContent]),
    links.map(link => [link.dataset.appLink, link.textContent]))
  assert.equal(select.value, 'home')
  select.value = 'records'
  select.dispatchEvent(new window.Event('change'))
  assert.equal(page.read(QLS.STARTUP_PAGE_KEY), 'records')
  assert.equal(current(document), 'home')
  const saved = { [QLS.STARTUP_PAGE_KEY]: 'records' }
  assert.equal(current(createPage('index.html', { storage: saved }).document), 'records')
  assert.equal(current(createPage('index.html#report', { storage: saved }).document), 'report')
  assert.equal(current(createPage('index.html', { storage: { [QLS.STARTUP_PAGE_KEY]: 'invalid' } }).document), 'home')
  assert.equal(document.querySelector('#link-ql').hash, '#records')
  click(document.querySelector('#workspace-data-open'))
  await waitFor(() => document.querySelector('#workspace-data-dialog').open)
  const panel = document.querySelector('#workspace-data-dialog')
  assert.deepEqual([...panel.querySelectorAll('.workspace-data-row :is(h3,label)')].map(el => el.textContent), ['全部数据', '启动默认页面'])
  assert.deepEqual([...panel.querySelectorAll('.workspace-data-footer button')].map(el => el.textContent), ['使用说明', '设备互传'])
  assert.equal(document.querySelector('#schedule-entry, #quanti-entry, #ms-import-file, #import-file'), null)
  click(document.querySelector('#project-guide-btn'))
  assert.equal(panel.open, false)
  assert.equal(document.querySelector('#project-guide-dialog').open, true)
  assert.equal(current(document), 'home')
})

test('门户导入：QuantiLife 与 Schedule 条目一次性写入并同步内存标签库', async () => {
  const page = createPage('index.html')
  const { QL, QLS, document } = page
  await page.ready()

  importViaPortal(page, QLS.createBackup({
    quantilife_tags: { 新标签: 'career' },
    'quantilife_2026-10-15': dayData('2026-10-15', 9000),
    [QLS.SCH_ENTRY_KEY]: 'timeline',
  }))
  await waitToast(document, '已恢复 3 条')

  assert.equal(QL.loadDayData('2026-10-15').basics.steps, 9000)
  assert.equal(QL.TAG_META['新标签'], 'career')
  assert.equal(page.read(QLS.SCH_ENTRY_KEY), 'timeline')
})

test('门户导入：仅含 QuantiLife 数据的备份可正常导入（Schedule 无条目）', async () => {
  const page = createPage('index.html')
  const { QL, QLS, document } = page
  await page.ready()

  importViaPortal(page, QLS.createBackup({
    'quantilife_2026-10-15': dayData('2026-10-15', 4321),
  }))
  await waitToast(document, '已恢复 1 条')
  assert.equal(QL.loadDayData('2026-10-15').basics.steps, 4321)
})

test('门户导入：仅含 Schedule 数据的备份可正常导入（QuantiLife 无条目）', async () => {
  const page = createPage('index.html')
  const { QLS, document } = page
  await page.ready()

  importViaPortal(page, QLS.createBackup({ [QLS.SCH_ENTRY_KEY]: 'inprogress' }))
  await waitToast(document, '已恢复 1 条')
  assert.equal(page.read(QLS.SCH_ENTRY_KEY), 'inprogress')
})

test('门户导入：无可识别数据时提示警告且不写入', async () => {
  const page = createPage('index.html')
  const { QLS, document, localStorage } = page
  await page.ready()
  const before = localStorage.length

  importViaPortal(page, QLS.createBackup({ unknown_key: 1 }))
  await waitToast(document, '没有可识别的 QLS 数据')
  assert.equal(localStorage.length, before)
})

test('门户导入：后一子系统写入失败时，前一子系统数据同样整体回滚', async () => {
  const page = createPage('index.html')
  const { QL, QLS, document, localStorage } = page
  await page.ready()
  QL.saveTag('旧标签', 'learn')

  const proto = Object.getPrototypeOf(localStorage)
  const originalSetItem = proto.setItem
  const originalError = console.error
  console.error = () => {}
  try {
    Object.defineProperty(proto, 'setItem', {
      configurable: true,
      value(key, value) {
        // QuantiLife 条目先写入，Schedule 条目在其后失败，验证跨系统回滚
        if (key === QLS.SCH_ENTRY_KEY) throw new Error('quota exceeded')
        return originalSetItem.call(this, key, value)
      },
    })
    importViaPortal(page, QLS.createBackup({
      quantilife_tags: { 新标签: 'career' },
      'quantilife_2026-10-15': dayData('2026-10-15', 9000),
      [QLS.SCH_ENTRY_KEY]: 'timeline',
    }))
    await waitToast(document, '导入失败')

    assert.equal(QL.loadDayData('2026-10-15'), null, 'QuantiLife 日记录必须回滚')
    assert.equal(QL.loadTags()['新标签'], undefined)
    assert.equal(QL.TAG_META['旧标签'], 'learn')
    assert.equal(QL.TAG_META['新标签'], undefined, '失败时不得更新内存标签库')
  } finally {
    Object.defineProperty(proto, 'setItem', { configurable: true, value: originalSetItem })
    console.error = originalError
  }
})

test('门户导入：不改写“上次导出备份”时间', async () => {
  const stamp = '2020-01-01T00:00:00.000Z'
  const page = createPage('index.html', { storage: { qls_last_exported_at: stamp } })
  const { QLS, document } = page
  await page.ready()

  importViaPortal(page, { ...QLS.createBackup({ [QLS.SCH_ENTRY_KEY]: 'timeline' }), exportedAt: new Date().toISOString() })
  await waitToast(document, '已恢复 1 条')
  assert.equal(page.read('qls_last_exported_at'), stamp)
})

test('示例数据集：门户完整导入记录、安排、模板和饮食期望', async () => {
  const backup = require('../qls-test-data.json')
  const page = createPage('index.html')
  const { QL, MS, QLS, document } = page
  await page.ready()

  importViaPortal(page, backup)
  const totalKeys = Object.keys(backup.data).length
  await waitToast(document, `已恢复 ${totalKeys} 条`)

  const date = '2026-12-30'
  assert.ok(QL.loadDayData(date))
  assert.ok(MS.loadBlocks(date).length > 0)
  assert.equal(QL.loadExpectations().cal, backup.data.quantilife_expectations.cal)
  const { _templates, ...days } = backup.data.schedule_timeblocks
  assert.equal(MS.loadTemplates().items.length, _templates.items.length)
  const blocks = [...Object.values(days).flat(), ..._templates.items.flatMap(item => item.blocks)]
  const inprogress = backup.data.schedule_inprogress
  assert.equal([...blocks, ...inprogress].some(item => 'color' in item), false, '不得残留旧版 color 字段')
  assert.equal([...blocks, ...inprogress].every(item => Boolean(QLS.TIME_META[item.category])), true, '分类键必须全部合法')
})
