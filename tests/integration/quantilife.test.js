/**
 * QuantiLife 集成测试 (tests/integration/quantilife.test.js)
 * 以真实记录页 HTML 与脚本验证：饮食/心情保存、标签库、分类时长、期望设定。
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createPage, click, type, plain } = require('../helpers/dom')

/** 记录页 + Schedule 领域层（同页用于生成联动数据） */
const setup = (options = {}) => createPage('index.html#records', {

  ...options,
})

/** 返回「今天」某时刻的毫秒时间戳（使用页面窗口内的 Date） */
const todayAt = (window, h, m = 0) => {
  const d = new window.Date()
  return new window.Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m, 0).getTime()
}

/** 创建一组当日并行计时数据并载入记录页 */
function seedParallelDay({ MS, QL, window }) {
  const a = MS.startInProgressTask({ title: '任务一', category: 'learn', tags: ['阅读'], now: todayAt(window, 14, 0) })
  const b = MS.startInProgressTask({ title: '任务二', category: 'career', tags: ['编程'], now: todayAt(window, 14, 0) + 1 })
  MS.finishInProgressTask(b.id, todayAt(window, 14, 30))
  const done = MS.finishInProgressTask(a.id, todayAt(window, 15, 0))
  QL.timeDetail.setEventsFromDayData(QL.loadDayData(done.date))
  return done.date
}

test('饮食记录：清单和编辑窗口分离，自动计算热量并在确认后更新汇总', () => {
  const { document, QL } = setup()
  const rows = () => document.querySelectorAll('#food-list .food-item')
  const add = () => click(document.getElementById('add-food-btn'))
  const editor = document.getElementById('food-editor-dialog')
  const save = () => click(document.getElementById('food-editor-save'))
  assert.equal(rows().length, 0)
  assert.equal(document.getElementById('food-empty').hidden, false)

  add()
  assert.equal(editor.open, true)
  type(document.getElementById('food-editor-name'), '燕麦')
  type(document.getElementById('food-editor-carb'), '50')
  type(document.getElementById('food-editor-protein'), '20')
  type(document.getElementById('food-editor-fat'), '10')
  assert.equal(document.getElementById('food-editor-cal').value, '370', '热量 = 碳水×4 + 蛋白×4 + 脂肪×9')
  assert.equal(rows().length, 0, '确认前只编辑窗口内的输入')
  save()
  assert.equal(editor.open, false)
  assert.equal(rows().length, 1)
  assert.match(rows()[0].textContent, /燕麦/)
  assert.equal(document.getElementById('sum-carb').textContent, '50.0')
  assert.equal(document.getElementById('sum-cal').textContent, '370')
  const firstIcon = rows()[0].querySelector('svg')

  add()
  type(document.getElementById('food-editor-name'), '苹果')
  type(document.getElementById('food-editor-carb'), '21')
  save()
  assert.equal(rows().length, 2)
  assert.equal(rows()[0].querySelector('svg'), firstIcon)
  const secondIcon = rows()[1].querySelector('svg')
  click(rows()[0])
  assert.equal(document.getElementById('food-editor-name').value, '燕麦')
  type(document.getElementById('food-editor-carb'), '60')
  click(document.getElementById('food-editor-cancel'))
  assert.equal(QL.diet.getItems()[0].carb, 50)
  click(rows()[0])
  type(document.getElementById('food-editor-carb'), '60')
  save()
  assert.equal(document.getElementById('sum-carb').textContent, '81.0')
  click(rows()[0])
  click(document.getElementById('food-editor-delete'))
  assert.equal(rows().length, 1)
  assert.match(rows()[0].textContent, /苹果/)
  assert.equal(rows()[0].querySelector('svg'), secondIcon)
  click(document.getElementById('save-btn'))
  assert.equal(QL.loadDayData(QL.today()).diet[0].name, '苹果')
})

test('饮食编辑打开后清单被其他更新替换，保存时保留输入并防止改错条目', () => {
  const { document, QL } = setup()
  QL.diet.setItems([{ name: '', carb: 0 }, { name: '旧食物', carb: 15 }])
  assert.equal(document.querySelectorAll('#food-list .food-item').length, 1)
  click(document.querySelector('#food-list .food-item'))
  type(document.getElementById('food-editor-name'), '本次修改')
  QL.diet.setItems([{ name: '其他修改', carb: 30 }])
  click(document.getElementById('food-editor-save'))
  assert.equal(document.getElementById('food-editor-dialog').open, true)
  assert.equal(document.getElementById('food-editor-name').value, '本次修改')
  assert.equal(QL.diet.getItems()[0].name, '其他修改')
  assert.match(document.getElementById('toast').textContent, /饮食记录已更新/)
})

test('保存与日期切换：只有点保存才写入，来回切换保留各日输入', () => {
  const { QL, document } = setup()
  type(document.getElementById('input-steps'), '8000')
  click(document.querySelector('#mood-selector .mood-btn[data-mood="great"]'))
  assert.equal(document.querySelector('.mood-btn[data-mood="great"]').getAttribute('aria-checked'), 'true')

  click(document.getElementById('save-btn'))
  const today = QL.today()
  const saved = QL.loadDayData(today)
  assert.equal(saved.basics.steps, 8000)
  assert.equal(saved.mood, 'great')

  type(document.getElementById('input-steps'), '9000')
  click(document.getElementById('prev-day'))
  assert.equal(document.getElementById('input-steps').value, '', '昨天无记录，输入框应清空')
  assert.equal(QL.loadDayData(today).basics.steps, 8000)
  type(document.getElementById('input-water'), '1500')
  click(document.getElementById('next-day'))
  assert.equal(document.getElementById('input-steps').value, '9000')
  assert.equal(document.getElementById('record-save-status').textContent, '待保存')
  click(document.getElementById('save-btn'))
  assert.equal(QL.loadDayData(today).basics.steps, 9000)
  click(document.getElementById('prev-day'))
  assert.equal(document.getElementById('input-water').value, '1500')
  assert.equal(QL.loadDayData(QL.dateKey(QL.addDays(QL.parseDateKey(today), -1))), null)
})

test('保存状态：已保存只短暂提示，新编辑与日期切换都会回到空闲状态', () => {
  const savedCallbacks = new Map()
  let nextId = 1_000_000_000
  const { document } = setup({
    beforeScripts(window) {
      const nativeSetTimeout = window.setTimeout.bind(window)
      const nativeClearTimeout = window.clearTimeout.bind(window)
      window.setTimeout = (callback, delay, ...args) => {
        if (delay !== 1600) return nativeSetTimeout(callback, delay, ...args)
        const id = nextId++
        savedCallbacks.set(id, () => callback(...args))
        return id
      }
      window.clearTimeout = (id) => {
        if (savedCallbacks.delete(id)) return
        nativeClearTimeout(id)
      }
    },
  })
  const indicator = document.getElementById('record-save-status')
  const runSavedNotice = () => {
    for (const [id, run] of [...savedCallbacks]) {
      savedCallbacks.delete(id)
      run()
    }
  }
  assert.equal(indicator.dataset.state, 'idle')
  type(document.getElementById('input-steps'), '8000')
  assert.equal(indicator.dataset.state, 'pending')
  assert.equal(indicator.textContent, '待保存')
  click(document.getElementById('save-btn'))
  assert.equal(indicator.dataset.state, 'saved')
  assert.equal(indicator.textContent, '已保存')
  type(document.getElementById('input-steps'), '9000')
  assert.equal(indicator.dataset.state, 'pending', '新的编辑应立即覆盖已保存提示')
  assert.equal(savedCallbacks.size, 0, '新的编辑应取消隐藏已保存提示的定时器')
  click(document.getElementById('save-btn'))
  assert.equal(indicator.dataset.state, 'saved')
  runSavedNotice()
  assert.equal(indicator.dataset.state, 'idle')
  assert.equal(indicator.textContent, '')
  click(document.getElementById('prev-day'))
  assert.equal(indicator.dataset.state, 'idle', '切换到其他日期后不保留已保存提示')
})

test('空白表单保存：移除空记录', () => {
  const { QL, document } = setup()
  type(document.getElementById('input-water'), '1500')
  click(document.getElementById('save-btn'))
  assert.ok(QL.loadDayData(QL.today()))

  type(document.getElementById('input-water'), '')
  click(document.getElementById('save-btn'))
  assert.equal(QL.loadDayData(QL.today()), null)
  assert.equal(document.getElementById('input-water').value, '')
})

test('标签库面板：同名异类独立，编辑名称和分类后可合并到已有标签', () => {
  const page = setup()
  const { QL, document, window } = page
  seedParallelDay(page)

  const events = QL.timeDetail.getEvents()
  click(document.getElementById('td-open-btn'))
  const dlg = document.getElementById('time-detail-overlay')
  assert.equal(dlg.open, true)
  assert.equal(document.getElementById('td-overlay-title').textContent, '标签库')
  assert.equal(dlg.querySelectorAll('.tag-cat-header').length, 7)
  assert.equal(dlg.querySelector('#td-toggle-details-btn, #td-record-details-list'), null)
  assert.doesNotMatch(dlg.textContent, /时间记录|任务一|任务二/)

  // 新增标签
  const icons = [...dlg.querySelectorAll('svg')]
  const input = document.getElementById('new-tag-learn')
  click(dlg.querySelector('.tag-cat-header[data-cat="learn"]'))
  type(input, '算法刷题')
  click(document.querySelector('[data-add-cat="learn"]'))
  assert.notEqual(document.activeElement, input)
  assert.ok(icons.length > 7 && icons.every(icon => icon.isConnected))
  assert.equal(QL.TAG_META['算法刷题'], 'learn')
  assert.equal(document.querySelector('#tag-cat-body-learn').classList.contains('open'), true, '新增后该分类保持展开')

  // 折叠/展开：aria-expanded 与 .open 同步
  const header = document.querySelector('.tag-cat-header[data-cat="career"]')
  assert.equal(header.getAttribute('aria-expanded'), 'false')
  click(header)
  assert.equal(header.getAttribute('aria-expanded'), 'true')
  assert.equal(document.getElementById('tag-cat-body-career').classList.contains('open'), true)
  click(header)
  assert.equal(document.getElementById('tag-cat-body-career').classList.contains('open'), false)

  assert.equal(dlg.querySelector('[data-del-tag]'), null)
  const chip = dlg.querySelector('[data-edit-tag="算法刷题"]')
  assert.equal(chip.querySelector('.ui-icon use').getAttribute('href'), '#qls-icon-pencil')
  click(chip)
  const editor = document.getElementById('tag-editor-dialog')
  const name = document.getElementById('tag-editor-name')
  const category = document.getElementById('tag-editor-category')
  assert.equal(editor.open, true)
  assert.notEqual(document.activeElement, name)
  assert.equal(name.value, '算法刷题')
  assert.equal(category.querySelectorAll('[role="radio"]').length, 7)
  assert.equal(category.querySelector('[aria-checked="true"]').dataset.category, 'learn')
  assert.equal(category.querySelector('.tb-selected-category').textContent, '学习类')
  type(name, '   ')
  click(document.getElementById('tag-editor-save'))
  assert.equal(editor.open, true)
  type(name, '  算法练习  ')
  click(category.querySelector('[data-category="career"]'))
  assert.equal(category.querySelector('.tb-selected-category').textContent, '事业类')
  let prompt = ''
  window.confirm = message => { prompt = message; return false }
  click(document.getElementById('tag-editor-save'))
  assert.match(prompt, /会改变统计数据/)
  assert.equal(editor.open, true)
  assert.equal(QL.TAG_META['算法刷题'], 'learn')
  window.confirm = () => true
  click(document.getElementById('tag-editor-save'))
  assert.equal(editor.open, false)
  assert.equal(QL.TAG_META['算法刷题'], undefined)
  assert.equal(QL.TAG_META['算法练习'], 'career')
  assert.equal(header.getAttribute('aria-expanded'), 'true')
  const target = dlg.querySelector('#tag-cat-body-career [data-edit-tag="算法练习"]')
  assert.ok(target)
  type(input, '算法练习')
  click(dlg.querySelector('[data-add-cat="learn"]'))
  type(input, ' 算法练习 ')
  click(dlg.querySelector('[data-add-cat="learn"]'))
  const matching = () => QL.listTags().filter(tag => tag.name === '算法练习')
  assert.deepEqual(plain(matching().map(tag => tag.category).sort()), ['career', 'learn'])
  assert.equal(input.value, '')
  const duplicate = [...dlg.querySelectorAll('#tag-cat-body-learn [data-edit-tag]')].find(item => item.textContent.trim() === '算法练习')
  assert.ok(duplicate)
  click(duplicate)
  click(category.querySelector('[data-category="career"]'))
  click(document.getElementById('tag-editor-save'))
  assert.equal(matching().length, 1)
  assert.equal(duplicate.isConnected, false)
  assert.equal(target.isConnected, true)
  assert.ok(icons.every(icon => icon.isConnected))

  click(target)
  prompt = ''
  window.confirm = message => { prompt = message; return false }
  click(document.getElementById('tag-editor-delete'))
  assert.match(prompt, /删除.*算法练习.*会改变统计数据/)
  assert.equal(editor.open, true)
  assert.equal(matching().length, 1)
  window.confirm = () => true
  click(document.getElementById('tag-editor-delete'))
  assert.equal(editor.open, false)
  assert.equal(matching().length, 0)
  assert.equal(target.isConnected, false)

  click(document.getElementById('td-back'))
  assert.equal(dlg.open, false, '返回按钮应关闭面板')
  click(document.getElementById('td-open-btn'))
  assert.ok(icons.every(icon => icon.isConnected))
  click(document.getElementById('td-back'))
  assert.deepEqual(QL.timeDetail.getEvents(), events)
})

test('记录页仅展示分类时长，切换并行事项后直接更新清单与总计', () => {
  const page = setup()
  const { document } = page
  seedParallelDay(page)

  const slots = document.querySelectorAll('.time-slot')
  assert.equal(slots.length, 7)
  assert.equal(document.getElementById('td-overview-btn'), null)
  assert.equal(document.getElementById('td-bars'), null)
  for (const slot of slots) {
    assert.equal(slot.tagName, 'LI')
    assert.equal(slot.querySelector('.slot-chevron'), null)
    click(slot)
    assert.equal(document.getElementById('time-detail-overlay').open, false)
  }
  const summary = document.getElementById('slot-summary-learn')
  const total = document.getElementById('time-total')
  assert.equal(summary.querySelector('.slot-fused-plus'), null)
  assert.equal(total.querySelector('.slot-fused-plus'), null)
  click(document.getElementById('td-fusion-toggle'))
  assert.ok(summary.querySelector('.slot-fused-plus'))
  assert.ok(total.querySelector('.slot-fused-plus'))
})

test('期望面板：编辑后保存才持久化，取消放弃修改，分类可折叠展开', () => {
  const { MS, QL, document } = setup()
  MS.createTemplate('生活')
  QL.saveExpectations({ cal: 2000 })
  const dlg = document.getElementById('exp-overlay')

  click(document.getElementById('exp-open-btn'))
  assert.equal(dlg.open, true)

  type(document.getElementById('exp-steps'), '10000')
  click(document.getElementById('exp-cancel'))
  assert.equal(dlg.open, false)
  assert.equal(QL.loadExpectations().steps, 0, '取消不得持久化')

  click(document.getElementById('exp-open-btn'))
  type(document.getElementById('exp-steps'), '12000')
  type(document.getElementById('exp-sleep'), '7.5')
  assert.equal(dlg.querySelector('#exp-sec-basics').parentElement.querySelector('#exp-cal'), null)
  const totals = () => [...dlg.querySelectorAll('.exp-diet-targets output')].map(el => Number(el.textContent))
  assert.equal(dlg.querySelector('.exp-diet-targets input, .exp-food-totals'), null)
  assert.deepEqual(totals(), [0, 0, 0, 0])

  const cat = dlg.querySelector('.exp-time-cat[data-tk="learn"]')
  const toggle = cat.querySelector('.exp-cat-toggle')
  assert.equal(cat.classList.contains('collapsed'), true)
  click(toggle)
  assert.equal(cat.classList.contains('collapsed'), false)
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')

  click(dlg.querySelector('[data-action="add-food"]'))
  assert.notEqual(document.activeElement, dlg.querySelector('.exp-fi-name'))
  assert.equal(dlg.querySelectorAll('.exp-food-row').length, QL.loadExpectations().diet.length + 1, '新增行仅修改草稿')
  assert.equal(dlg.querySelector('.exp-time-cat[data-tk="learn"]').classList.contains('collapsed'), false, '重绘后保留展开状态')
  const firstFood = dlg.querySelector('.exp-food-row')
  type(firstFood.querySelector('[data-field="carb"]'), '46')
  type(firstFood.querySelector('[data-field="protein"]'), '25')
  type(firstFood.querySelector('[data-field="fat"]'), '13')
  type(firstFood.querySelector('[data-field="cal"]'), '401')
  click(dlg.querySelector('[data-action="add-food"]'))
  const secondFood = dlg.querySelector('.exp-food-row:last-child')
  type(secondFood.querySelector('[data-field="carb"]'), '64')
  type(secondFood.querySelector('[data-field="protein"]'), '46')
  type(secondFood.querySelector('[data-field="fat"]'), '15')
  type(secondFood.querySelector('[data-field="cal"]'), '575')
  assert.deepEqual(totals(), [110, 71, 28, 976])
  assert.equal(QL.loadExpectations().cal, 2000)
  click(secondFood.querySelector('[data-action="del-food"]'))
  assert.deepEqual(totals(), [46, 25, 13, 401])

  click(document.getElementById('exp-save'))
  assert.equal(dlg.open, false)
  const exp = QL.loadExpectations()
  assert.equal(exp.steps, 12000)
  assert.equal(exp.sleep, 7.5)
  assert.deepEqual([exp.carb, exp.protein, exp.fat, exp.cal], [46, 25, 13, 401])
})

test('期望面板：模板匹配、编辑和还原后即时更新同步状态', () => {
  const { MS, QL, document, window } = setup()
  MS.createTemplate('常熟')
  MS.saveBlock('ideal', { id: 'b1', label: '期望学习', startH: 8, durationH: 3, category: 'learn' })

  click(document.getElementById('exp-open-btn'))
  const sync = () => document.querySelector('[data-action="sync"]')
  const cat = document.querySelector('.exp-time-cat[data-tk="learn"]')
  assert.equal(sync().textContent, '同步模板·常熟')
  type(cat.querySelector('[data-cat-total]'), '4')
  assert.equal(sync().textContent, '同步模板·未同步')
  type(cat.querySelector('[data-cat-total]'), '3.0')
  assert.equal(sync().textContent, '同步模板·常熟')
  type(cat.querySelector('.exp-ti-name'), '写作')
  assert.equal(sync().textContent, '同步模板·未同步')
  type(cat.querySelector('.exp-ti-name'), '期望学习')
  assert.equal(sync().textContent, '同步模板·常熟')
  click(document.querySelector('[data-action="add-food"]'))
  type(document.querySelector('.exp-food-row [data-field="carb"]'), '180')
  assert.equal(sync().textContent, '同步模板·未同步')
  click(document.querySelector('.exp-time-cat[data-tk="learn"] [data-action="add-item"]'))
  assert.notEqual(document.activeElement, document.querySelector('.exp-time-item:last-child .exp-ti-name'))
  const added = document.querySelector('.exp-time-item:last-child')
  type(added.querySelector('.exp-ti-name'), '练习')
  window.confirm = text => { assert.match(text, /练习/); return false }
  click(added.querySelector('.exp-ti-del'))
  assert.equal(document.querySelectorAll('.exp-time-item').length, 2)
  window.confirm = () => true
  click(added.querySelector('.exp-ti-del'))
  assert.equal(document.querySelectorAll('.exp-time-item').length, 1)
  click(sync())
  assert.equal(sync().textContent, '同步模板·常熟')
  assert.equal(document.getElementById('exp-carb').textContent, '180')
  assert.equal(document.querySelectorAll('.exp-time-cat[data-tk="learn"] .exp-time-item').length, 1)
  type(document.querySelector('.exp-time-cat[data-tk="learn"] .exp-ti-h'), '2')
  click(document.getElementById('exp-save'))
  click(document.getElementById('exp-open-btn'))
  assert.equal(sync().textContent, '同步模板·未同步')
  click(sync())
  click(document.getElementById('exp-save'))
  assert.equal(QL.loadExpectations().time.learn.hours, 3)
  assert.equal(QL.loadExpectations().time.learn.items[0].hours, 3)
})

test('备份：导出信封可被再次导入', async () => {
  const { QL } = setup()
  QL.saveTag('编程', 'career')
  QL.saveDayData({ date: '2026-10-14', basics: { steps: 5000, sleep: 7, water: 1500 }, diet: [], timeEvents: [], mood: 'good' })

  const { data } = QL.exportBackup()
  assert.ok(data.app === 'MAERS-QLS' || data.data, '导出应携带备份信封')

  const imported = createPage('index.html#report')
  const count = await imported.QL.importBackup(plain(data))
  assert.ok(count >= 1)
  assert.equal(imported.QL.loadDayData('2026-10-14').basics.steps, 5000)
  assert.equal(imported.QL.TAG_META['编程'], 'career')
})

test('合并备份：保留同名异类标签并重定向导入记录，重复导入复用已有标签', async () => {
  const { QL, QLS } = setup()
  QL.saveTag('阅读', 'learn')
  const date = '2026-10-15'
  const backup = QLS.createBackup({
    quantilife_tags: { 阅读: 'career' },
    ['quantilife_' + date]: { date, timeEvents: [{ name: '查资料', h: 1, tags: ['阅读'] }] },
  })
  await QL.importBackup(backup, 'merge-overwrite')
  await QL.importBackup(backup, 'merge-skip')
  assert.equal(QL.listTags().length, 2)
  assert.equal(QL.resolveTagCategory('阅读'), 'learn')
  assert.equal(QL.resolveTagCategory(QL.loadDayData(date).timeEvents[0].tags[0]), 'career')
  const restored = setup()
  await restored.QL.importBackup(QL.exportBackup().data)
  assert.deepEqual(plain(restored.QL.listTags()), plain(QL.listTags()))
  assert.deepEqual(plain(restored.QL.loadDayData(date).timeEvents), plain(QL.loadDayData(date).timeEvents))
})

test('备份导入：存储写入失败时完整回滚且不污染内存标签库', async () => {
  const { QL, QLS, localStorage } = setup()
  QL.saveTag('旧标签', 'learn')
  QL.saveDayData({ date: '2026-10-14', basics: { steps: 1000, sleep: 0, water: 0 }, diet: [], timeEvents: [], mood: null })

  const proto = Object.getPrototypeOf(localStorage)
  const originalSetItem = proto.setItem
  const originalError = console.error
  console.error = () => {}
  try {
    Object.defineProperty(proto, 'setItem', {
      configurable: true,
      value(key, value) {
        if (key === 'quantilife_2026-10-15') {
          // 模拟浏览器在配额耗尽边缘的异常写入，验证当前失败项同样回滚。
          originalSetItem.call(this, key, value)
          throw new Error('quota exceeded')
        }
        return originalSetItem.call(this, key, value)
      },
    })
    const count = await QL.importBackup(QLS.createBackup({
      quantilife_tags: { 新标签: 'career' },
      'quantilife_2026-10-15': { date: '2026-10-15', basics: { steps: 9000, sleep: 0, water: 0 }, diet: [], timeEvents: [], mood: null },
    }))
    assert.equal(count, 0)
    assert.equal(QL.loadTags()['旧标签'], 'learn')
    assert.equal(QL.loadTags()['新标签'], undefined)
    assert.equal(QL.loadDayData('2026-10-14').basics.steps, 1000)
    assert.equal(QL.loadDayData('2026-10-15'), null)
    assert.equal(QL.TAG_META['旧标签'], 'learn', '失败时不得更新内存标签库')
    assert.equal(QL.TAG_META['新标签'], undefined)
  } finally {
    Object.defineProperty(proto, 'setItem', { configurable: true, value: originalSetItem })
    console.error = originalError
  }
})

test('备份导入：预估空间不足时不写入，原数据保持不变', async () => {
  const { QL, QLS } = setup()
  QL.saveTag('旧标签', 'learn')
  const originalBudget = QLS.LOCAL_STORAGE_BUDGET_BYTES
  const originalEstimate = QLS.localStoreBackend.estimateUsage
  let estimated = false
  try {
    // 将预算压至当前已用量，任何新增导入都会在写入前被拒绝。
    QLS.localStoreBackend.estimateUsage = () => {
      estimated = true
      return originalEstimate()
    }
    QLS.LOCAL_STORAGE_BUDGET_BYTES = originalEstimate()
    const count = await QL.importBackup(QLS.createBackup({
      quantilife_tags: { 新标签: 'career' },
      'quantilife_2026-10-15': { date: '2026-10-15', basics: { steps: 9000, sleep: 0, water: 0 }, diet: [], timeEvents: [], mood: null },
    }))
    assert.equal(count, 0)
    assert.equal(estimated, true, '导入前必须估算当前存储用量')
    assert.equal(QL.loadTags()['旧标签'], 'learn')
    assert.equal(QL.loadTags()['新标签'], undefined)
    assert.equal(QL.loadDayData('2026-10-15'), null)
  } finally {
    QLS.LOCAL_STORAGE_BUDGET_BYTES = originalBudget
    QLS.localStoreBackend.estimateUsage = originalEstimate
  }
})

test('备份解析：prepareImportEntries 仅校验归一化，不产生任何写入且忽略非法条目', () => {
  const { QL, QLS, localStorage } = setup()
  const before = localStorage.length
  const { entries, pendingTags } = QL.prepareImportEntries(QLS.createBackup({
    quantilife_tags: { 新标签: 'career' },
    'quantilife_2026-10-15': { date: '2026-10-15', basics: { steps: 9000, sleep: 0, water: 0 }, diet: [], timeEvents: [], mood: null },
    quantilife_not_a_date: { foo: 1 },
    other_app_key: 'x',
  }))

  assert.equal(localStorage.length, before, '解析阶段不得写入存储')
  assert.equal(pendingTags['新标签'], 'career')
  const keys = entries.map(e => e.key)
  assert.ok(keys.includes('quantilife_2026-10-15'))
  assert.ok(keys.includes(QLS.TAGS_KEY))
  assert.ok(!keys.includes('other_app_key'))
  assert.ok(!keys.includes('quantilife_not_a_date'))

  assert.deepEqual(plain(QL.prepareImportEntries(null)), { entries: [], pendingTags: null })
})

test('主页：展示上次导出备份天数，导出后即时更新', () => {
  const p1 = createPage('index.html')
  assert.equal(p1.document.getElementById('backup-status').textContent, '上次导出备份: 从未')

  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString()
  const p2 = createPage('index.html', { storage: { qls_last_exported_at: threeDaysAgo } })
  assert.equal(p2.document.getElementById('backup-status').textContent, '上次导出备份: 3天前')

  click(p2.document.getElementById('qls-export-btn'))
  assert.equal(p2.document.getElementById('backup-status').textContent, '上次导出备份: 0天前')
})
