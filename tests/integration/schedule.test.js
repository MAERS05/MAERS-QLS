/**
 * Schedule 集成测试 (tests/integration/schedule.test.js)
 * 通过真实 HTML + 真实脚本 + 真实 DOM 事件验证页面交互，而非调用内部函数替身。
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createPage, click, type, plain, waitFor } = require('../helpers/dom')

/** Schedule 页面 + QuantiLife 领域层（与双系统同页场景一致） */
const setup = (options = {}) => createPage('index.html#schedule', {

  ...options,
})

function linkTimerTag(document, tag) {
  type(document.getElementById('ip-tag-search'), tag)
  click(document.getElementById('ip-tag-add-btn'))
}

function linkedTimerTags(document) {
  return [...document.querySelectorAll('#ip-task-tags [data-remove-tag]')].map(el => el.dataset.removeTag)
}

test('主导航：添加安排与开始计时直接打开表单，今日可控制计时', async () => {
  const { document, window, MS } = setup()
  const link = (name) => document.querySelector(`[data-app-link="${name}"]`)
  const view = (name) => document.getElementById(`view-${name}`)
  const editor = document.getElementById('tb-modal')
  const startTimer = document.getElementById('home-start-timer')
  const timer = document.getElementById('ip-add-modal')

  assert.deepEqual([...document.querySelectorAll('.workspace-navigation a')].map(el => el.textContent), ['今日', '规划表', '时间轴', '记录', '统计报告'])
  assert.equal(link('timeblock').getAttribute('aria-current'), 'page')
  assert.equal(view('timeblock').hidden, false)
  assert.equal(view('timeline').hidden, true)

  assert.equal(document.getElementById('workspace-plan-dialog'), null)
  assert.equal(document.querySelector('.workspace-actions [data-open-panel="inprogress"]'), null)
  click(document.getElementById('tb-add'))
  assert.equal(editor.open, true)
  assert.equal(window.location.hash, '#schedule')
  assert.equal(document.getElementById('tb-modal-title').textContent, '添加安排')
  click(document.getElementById('tb-block-cancel'))
  assert.equal(editor.open, false)

  click(link('timeline'))
  await waitFor(() => !view('timeline').hidden)
  assert.equal(window.location.hash, '#timeline')
  assert.equal(link('timeline').getAttribute('aria-current'), 'page')
  assert.equal(link('timeblock').getAttribute('aria-current'), null)
  assert.equal(view('timeline').hidden, false)
  assert.equal(view('timeblock').hidden, true)

  MS.startInProgressTask({ title: '阅读', tags: [] })
  click(link('home'))
  await waitFor(() => window.location.hash === '#home')
  assert.match(document.getElementById('home-timers').textContent, /阅读/)
  assert.equal(view('inprogress').closest('dialog'), null)
  click(startTimer)
  assert.equal(timer.open, true)
  assert.equal(window.location.hash, '#home')
  click(document.getElementById('ip-add-cancel'))
  assert.equal(timer.open, false)
  const detailDlg = document.getElementById('ip-task-detail-modal')
  assert.equal(detailDlg.open, false)
  assert.equal(view('inprogress').querySelector('.ip-task-detail'), null)
  click(view('inprogress').querySelector('.ip-task-chip'))
  assert.equal(detailDlg.open, true)
  assert.ok(detailDlg.querySelector('.ip-task-detail-task .ip-timer-digits'))
  assert.deepEqual([...detailDlg.querySelectorAll('.ip-actions button')].map(el => el.textContent), ['放弃', '暂停', '结束'])
  click(detailDlg.querySelector('[data-ip-action="pause"]'))
  assert.equal(MS.loadInProgressTasks()[0].status, 'paused')
  assert.deepEqual([...detailDlg.querySelectorAll('.ip-actions button')].map(el => el.textContent), ['放弃', '继续', '结束'])
  assert.doesNotMatch(view('inprogress').textContent, /已暂停/)
  assert.equal(detailDlg.open, true, '刷新后保持计时详情弹窗')
  const paused = detailDlg.querySelector('.ip-segments li').textContent
  assert.match(paused, /01\s+\d\d:\d\d – \d\d:\d\d/)
  click(detailDlg.querySelector('[data-ip-action="resume"]'))
  assert.equal(MS.loadInProgressTasks()[0].status, 'running')
  assert.equal(MS.loadInProgressTasks()[0].segments.length, 2)
  const segments = detailDlg.querySelectorAll('.ip-segments li')
  assert.equal(segments.length, 2)
  assert.equal(segments[0].textContent, paused)
  assert.match(segments[1].textContent, /02\s+\d\d:\d\d – 进行中/)
  assert.equal(window.location.hash, '#home')
  window.history.back()
  await waitFor(() => window.location.hash === '#timeline')
  window.history.forward()
  await waitFor(() => window.location.hash === '#home')
  assert.equal(link('home').getAttribute('aria-current'), 'page')
  assert.match(view('inprogress').textContent, /阅读/)
  assert.doesNotMatch(document.getElementById('toast').textContent, /已继续计时/)
  click(view('inprogress').querySelector('.ip-task-chip'))
  click(detailDlg.querySelector('[data-ip-action="abandon"]'))
  await Promise.resolve()
  assert.equal(MS.loadInProgressTasks().length, 0)
  assert.doesNotMatch(document.getElementById('toast').textContent, /已放弃任务/)
})

test('今日直接添加和编辑安排，保存后更新清单并保留同一页面', () => {
  const { MS, document, window } = createPage('index.html#home')
  const find = selector => document.querySelector(selector)
  assert.equal(find('.workspace-today button'), null)
  assert.equal(find('#home-add-plan').textContent, '添加安排')
  click(find('#home-add-plan'))
  assert.equal(find('#tb-modal').open, true)
  assert.equal(find('#tb-block-date').value, MS.today())
  assert.equal(find('#tb-block-date').disabled, true)
  click(find('#tb-block-date'))
  assert.notEqual(find('#qls-calendar')?.open, true)
  type(find('#tb-block-label'), '晨读')
  click(find('#tb-block-save'))
  assert.equal(find('#home-agenda-count').textContent, '1 项安排')
  assert.equal(find('#home-agenda .is-today .tb-agenda-label').textContent, '晨读')
  click(find('#home-agenda .tb-agenda-time'))
  assert.equal(find('#tb-block-label').value, '晨读')
  assert.equal(find('#tb-block-date').disabled, false)
  type(find('#tb-block-label'), '复习')
  click(find('#tb-block-save'))
  assert.equal(find('#home-agenda .tb-agenda-label').textContent, '复习')
  assert.equal(MS.loadBlocks(MS.today())[0].label, '复习')
  assert.equal(window.location.hash, '#home')
})

test('进行中添加弹窗：标签与任务名称解耦，空名称拦截，保存后关闭并创建任务', () => {
  const { MS, QLS, document } = setup()
  MS.registerNewTag('通勤', 'basic')

  click(document.getElementById('home-start-timer'))
  const dlg = document.getElementById('ip-add-modal')
  assert.equal(dlg.open, true, '弹窗应以模态方式打开')
  assert.notEqual(document.activeElement, document.getElementById('ip-task-title'), '打开弹窗不得自动聚焦输入框以避免调起虚拟键盘')

  const selectedCategory = dlg.querySelector('.tb-selected-category')
  assert.equal(selectedCategory.textContent, QLS.CATEGORY_COLORS[0].label, '默认应显示当前所选分类名称')
  click(dlg.querySelector('[data-category="health"]'))
  assert.equal(selectedCategory.textContent, QLS.CATEGORY_COLORS[1].label, '切换颜色后应同步显示对应分类名称')
  click(dlg.querySelector('[data-category="basic"]'))

  const chip = dlg.querySelector('#ip-tag-suggestions .tb-tag-chip[data-tag="通勤"]')
  assert.equal(chip.textContent, '通勤')
  assert.ok(chip, '默认分类下应渲染已登记标签的建议项')
  click(chip)
  assert.equal(document.getElementById('ip-task-tags-label').textContent, '关联标签(可选)')
  assert.equal(document.querySelector('#ip-task-tags [data-remove-tag]').textContent, '通勤')
  assert.equal(document.querySelector('#ip-task-tags input, #ip-task-tags [contenteditable]'), null)
  assert.deepEqual(linkedTimerTags(document), ['通勤'])
  assert.equal(chip.getAttribute('aria-pressed'), 'true')
  assert.equal(document.getElementById('ip-task-title').value, '', '点选标签不得自动篡改任务名称')

  click(document.getElementById('ip-add-save'))
  assert.equal(MS.loadInProgressTasks().length, 0, '任务名称为空时不得创建任务')
  assert.equal(dlg.open, true, '校验失败时弹窗保持打开')

  type(document.getElementById('ip-task-title'), '阅读《编译原理》')
  click(document.getElementById('ip-add-save'))
  assert.equal(dlg.open, false, '保存后弹窗应关闭')

  const [task] = MS.loadInProgressTasks()
  assert.equal(task.title, '阅读《编译原理》')
  assert.deepEqual(plain(task.tags), ['通勤'])
})

test('计时源：直接计时，编辑和删除计时源保留已启动的任务与关联标签', async () => {
  const { MS, document, QLS, QL, window } = createPage('index.html#home')
  const find = selector => document.querySelector(selector)
  const panel = find('#ip-sources-panel')
  const openSources = () => find('#view-inprogress').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }))
  click(find('#home-start-timer'))
  click(find('#ip-add-source'))
  assert.equal(find('#ip-add-modal').open, true)
  assert.equal(MS.loadTimerSources().length, 0)
  type(find('#ip-task-title'), '  阅读 <笔记>  ')
  click(find('#ip-color-swatches [data-category="learn"]'))
  linkTimerTag(document, '阅读')
  linkTimerTag(document, '专业课')
  click(find('#ip-add-source'))
  await waitFor(() => !find('#ip-add-modal').open)
  assert.equal(MS.loadInProgressTasks().length, 0)
  assert.equal(panel.hasAttribute('inert'), true)
  assert.equal(find('#ip-sources-toggle'), null)
  openSources()
  assert.equal(panel.hasAttribute('inert'), false)
  assert.equal(find('.ip-source-name').textContent, '阅读 <笔记>')
  assert.match(find('.ip-source-start').getAttribute('aria-label'), /学习类.*阅读、专业课/)
  assert.ok(find('.ip-source-dot'))
  assert.equal(find('.ip-source .ip-timer-digits'), null)
  const sourceIcon = find('.ip-source-edit svg')
  click(find('.ip-source'))
  assert.equal(find('.ip-source-edit svg'), sourceIcon)
  const [task] = MS.loadInProgressTasks()
  assert.equal(task.status, 'running')
  assert.equal(task.title, '阅读 <笔记>')
  assert.equal(task.category, 'learn')
  assert.deepEqual(plain(task.tags), ['阅读', '专业课'])
  assert.equal(find('#ip-add-modal').open, false)
  assert.equal(panel.hasAttribute('inert'), true)
  openSources()
  click(find('.ip-source-edit'))
  assert.equal(find('#ip-add-modal-title').textContent, '编辑计时源')
  assert.equal(find('#ip-task-title').value, '阅读 <笔记>')
  assert.deepEqual(linkedTimerTags(document), ['阅读', '专业课'])
  assert.equal(find('#ip-add-source').hidden, true)
  assert.equal(find('#ip-settle-delete').hidden, false)
  type(find('#ip-task-title'), '整理周报')
  click(find('#ip-color-swatches [data-category="career"]'))
  click(find('[data-remove-tag="阅读"]'))
  click(find('[data-remove-tag="专业课"]'))
  linkTimerTag(document, '周报')
  click(find('#ip-add-save'))
  await waitFor(() => !find('#ip-add-modal').open)
  assert.deepEqual(plain(MS.loadTimerSources()), [{ id: 'career:整理周报', title: '整理周报', category: 'career', tags: ['周报'] }])
  assert.deepEqual(plain(MS.loadInProgressTasks()[0].tags), ['阅读', '专业课'])
  click(find('.ip-source-edit'))
  let prompt = ''
  window.confirm = message => { prompt = message; return false }
  click(find('#ip-settle-delete'))
  assert.match(prompt, /确定删除计时源「整理周报」/)
  assert.ok(find('.ip-source'))
  window.confirm = () => true
  click(find('#ip-settle-delete'))
  assert.equal(find('.ip-source'), null)
  assert.equal(MS.loadInProgressTasks().length, 1)
  assert.equal(MS.loadInProgressTasks()[0].id, task.id)
  const endAt = task.createdAt + 30 * 60000
  MS.finishInProgressTask(task.id, endAt)
  // 任务可能跨过午夜，时间分配会分两天入账。
  const days = new Set([task.date, QLS.dateKey(new Date(endAt))])
  const hours = [...days].reduce((sum, date) => sum + (QL.loadDayData(date)?.time.learn || 0), 0)
  assert.equal(hours, 0.5)
})

test('计时源：仅添加窗口提供保存入口，重复保存更新标签，备份仅带入任务信息', async () => {
  const { MS, document, QLS } = setup()
  const original = MS.startInProgressTask({ title: '写作', category: 'career', tags: ['文稿'] })
  MS.renderInProgress()
  assert.doesNotMatch(document.querySelector('.ip-card').textContent, /添加为源/)
  click(document.getElementById('home-start-timer'))
  type(document.getElementById('ip-task-title'), '写作')
  click(document.querySelector('#ip-color-swatches [data-category="career"]'))
  click(document.querySelector('#ip-tag-suggestions [data-tag="文稿"]'))
  click(document.getElementById('ip-add-source'))
  await waitFor(() => document.querySelector('.ip-source'))
  assert.equal(MS.loadInProgressTasks()[0].status, 'running')
  assert.equal(MS.loadInProgressTasks()[0].id, original.id)
  const source = MS.loadTimerSources()[0]
  assert.deepEqual(plain(source.tags), ['文稿'])
  assert.equal(source.segments, undefined)
  assert.equal(source.status, undefined)
  assert.equal(source.createdAt, undefined)
  MS.addTimerSource({ title: '写作', category: 'career', tags: ['周报'] })
  MS.addTimerSource({ title: '写作', category: 'learn', tags: [] })
  assert.equal(MS.loadTimerSources().length, 2)
  const backup = MS.exportBackup().data
  const sources = backup.data[QLS.TIMER_SOURCES_KEY]
  sources.push({ title: '', category: 'learn' }, { title: '异常分类', category: 'unknown' })
  const restored = setup()
  await restored.MS.importBackup(backup)
  const clean = restored.MS.loadTimerSources()
  assert.equal(clean.length, 2)
  assert.deepEqual(plain(clean.find(item => item.category === 'career').tags), ['周报'])
  assert.equal(clean.find(item => item.category === 'learn').tags.length, 0)
})

test('进行中添加弹窗：搜索框创建新标签并关联，取消关联时保留标签库', () => {
  const { document, MAERS_BRIDGE } = setup()
  click(document.getElementById('home-start-timer'))

  type(document.getElementById('ip-tag-search'), '算法')
  click(document.getElementById('ip-tag-add-btn'))
  assert.deepEqual(linkedTimerTags(document), ['算法'])
  click(document.querySelector('#ip-task-tags [data-remove-tag="算法"]'))
  assert.deepEqual(linkedTimerTags(document), [])
  assert.equal(document.querySelector('#ip-tag-suggestions [data-tag="算法"]').getAttribute('aria-pressed'), 'false')
  assert.equal(MAERS_BRIDGE.getQLTags()['算法'], 'basic', '新标签应登记到当前选中分类')
  assert.equal(document.getElementById('ip-tag-search').value, '', '添加后清空搜索框')
})

test('同名异类标签可同时关联，合并后计时源、进行中和跨日记录只保留目标标签', async () => {
  const { document, MS, QL, QLS } = createPage('index.html#home')
  click(document.getElementById('home-start-timer'))
  type(document.getElementById('ip-task-title'), '项目回顾')
  linkTimerTag(document, '复盘')
  click(document.querySelector('#ip-color-swatches [data-category="career"]'))
  linkTimerTag(document, '复盘')
  linkTimerTag(document, '复盘')
  const linked = [...document.querySelectorAll('#ip-task-tags [data-remove-tag]')]
  assert.deepEqual(linked.map(chip => chip.textContent), ['复盘', '复盘'])
  assert.deepEqual(linked.map(chip => chip.title), ['生活类', '事业类'])
  click(document.getElementById('ip-add-source'))
  await waitFor(() => !document.getElementById('ip-add-modal').open)
  const [source] = MS.loadTimerSources()
  assert.deepEqual(plain(source.tags.map(QL.resolveTagCategory)), ['basic', 'career'])
  const start = new Date(2026, 9, 28, 23, 30).getTime()
  const task = MS.startInProgressTask({ ...source, now: start })
  MS.finishInProgressTask(task.id, start + 3600000)
  const active = MS.startFromSource(source.id)
  MS.pauseInProgressTask(active.id)
  const dates = ['2026-10-28', '2026-10-29']
  for (const date of dates) {
    const data = QL.loadDayData(date)
    assert.equal(data.time.basic, 0.5)
    assert.equal(data.time.career, 0.5)
    assert.equal(data.timeEvents[0]._isParallel, true)
  }
  const agg = QL.aggregateTimeEvents(QL.loadDayData(dates[0]).timeEvents)
  for (const category of ['basic', 'career']) {
    const rank = QL.timeStats.buildRankList(agg, category)
    assert.deepEqual(plain(rank.map(row => row.label)), ['复盘'])
  }
  assert.equal(QL.editTag(source.tags[0], '复盘', 'career'), true)
  assert.equal(QL.listTags().length, 1)
  const target = source.tags[1]
  assert.deepEqual(plain(MS.loadTimerSources()[0].tags), [target])
  for (const item of MS.loadInProgressTasks()) {
    assert.deepEqual(plain(item.tags), [target])
    assert.equal(item.title, '项目回顾')
  }
  for (const date of dates) {
    const data = QL.loadDayData(date)
    assert.equal(data.time.basic, 0)
    assert.equal(data.time.career, 0.5)
    assert.deepEqual(plain(data.timeEvents[0].tags), [target])
    assert.equal(data.timeEvents[0]._isParallel, false)
  }
  assert.equal(QLS.tagName(target), '复盘')
  assert.equal(QL.deleteTag(target), true)
  assert.deepEqual(plain(MS.loadTimerSources()[0].tags), [])
  assert.ok(MS.loadInProgressTasks().every(item => item.tags.length === 0 && item.title === '项目回顾'))
  for (const date of dates) assert.equal(QLS.store.has(QLS.QL_PREFIX + date), false)
})

test('历史窗口：打开时显示当天，切换日期时进行中任务仍在原处', () => {
  const { MS, QLS, document } = createPage('index.html#home')
  const pastDate = QLS.dateKey(QLS.addDays(QLS.parseDateKey(QLS.today()), -1))
  const start = QLS.parseDateKey(pastDate).setHours(9, 0, 0, 0)
  const task = MS.startInProgressTask({ title: '昨日复盘', category: 'learn', tags: ['复盘'], now: start })
  MS.finishInProgressTask(task.id, start + 30 * 60 * 1000)
  MS.startInProgressTask({ title: '晨读', category: 'learn' })
  MS.renderInProgress()

  const history = document.getElementById('ip-history-modal')
  const active = document.getElementById('view-inprogress')
  assert.equal(history.open, false)
  assert.equal(active.querySelector('.ip-card-title').textContent, '晨读')
  click(document.getElementById('ip-history-toggle'))
  assert.equal(history.open, true)
  assert.equal(history.querySelector('.ip-date-full').textContent, QLS.formatDate(QLS.today()))
  assert.match(history.textContent, /没有已结束的任务/)
  assert.equal(active.querySelector('.ip-card-title').textContent, '晨读')
  assert.equal(document.getElementById('home-timers-title').textContent, '进行中')
  assert.equal(document.getElementById('home-start-timer').hidden, false)

  click(document.getElementById('ip-history-prev'))
  assert.equal(history.querySelector('.ip-card-title').textContent, '昨日复盘')
  click(document.getElementById('ip-history-next'))
  assert.match(history.textContent, /没有已结束的任务/)
  click(document.getElementById('ip-history-prev'))
  click(document.getElementById('ip-history-date'))
  click(document.querySelector(`#qls-calendar [data-date="${QLS.today()}"]`))
  assert.equal(history.open, true)
  assert.match(history.textContent, /没有已结束的任务/)
  click(document.getElementById('ip-history-close'))
  assert.equal(history.open, false)
  assert.equal(active.querySelector('.ip-card-title').textContent, '晨读')
  assert.equal(MS.loadInProgressTasks()[0].status, 'running')
})

test('时间块弹窗：编辑块的起止时间正确回填，点击结束时间打开以结束时间为初值的滚轮', () => {
  const { MS, document } = setup()
  MS.saveBlock('2026-10-15', { id: 'tb_test', label: '深度工作', startH: 9, durationH: 2.5, category: 'career' })
  MS.openBlockModal({
    dateStr: '2026-10-15',
    block: { id: 'tb_test', label: '深度工作', startH: 9, durationH: 2.5, category: 'career' },
  })
  assert.equal(document.getElementById('tb-modal').open, true)
  assert.notEqual(document.activeElement, document.getElementById('tb-block-label'), '打开时间块弹窗不得自动聚焦输入框')
  assert.equal(document.getElementById('tb-block-start').value, '09:00')
  assert.equal(document.getElementById('tb-block-end').value, '11:30')
  assert.equal(document.getElementById('tb-block-delete').hidden, false, '编辑模式应显示删除按钮')
  const blockCategory = document.querySelector('#tb-block-colors .tb-selected-category')
  assert.equal(blockCategory.textContent, '事业类', '时间块弹窗应显示当前颜色对应的分类名称')
  click(document.querySelector('#tb-block-colors [data-category="learn"]'))
  assert.equal(blockCategory.textContent, '学习类', '切换时间块颜色后分类名称应同步更新')

  click(document.getElementById('tb-block-end'))
  const wheel = document.getElementById('qls-wheel-picker')
  assert.equal(wheel.open, true)
  assert.equal(document.getElementById('qls-wp-title').textContent, '结束时间')
  assert.equal(document.getElementById('qls-wp-h').getAttribute('aria-valuenow'), '11', '滚轮小时应为结束时间 11 而非开始时间 9')
  assert.equal(document.getElementById('qls-wp-m').getAttribute('aria-valuenow'), '30')

  click(wheel.querySelector('.wp-confirm'))
  assert.equal(wheel.open, false)
  assert.equal(document.getElementById('tb-block-end').value, '11:30')

  click(document.getElementById('tb-block-start'))
  click(wheel.querySelector('.wp-confirm'))
  assert.equal(document.getElementById('tb-block-end').value, '11:30', '结束时间已设定后修改开始时间不得重置结束时间')
})

test('时间块弹窗：新增块保存后持久化，结束早于开始视为跨午夜，非法颜色回退默认', () => {
  const { MS, document } = setup()
  MS.openBlockModal({ dateStr: '2026-10-15', startH: 22, durationH: 1 })
  type(document.getElementById('tb-block-label'), '夜间复盘')
  type(document.getElementById('tb-block-notes'), '整理本周输出与下周重点')
  document.getElementById('tb-block-end').value = '01:00'
  click(document.getElementById('tb-block-save'))

  assert.equal(document.getElementById('tb-modal').open, false)
  const [block] = MS.loadBlocks('2026-10-15')
  assert.equal(block.label, '夜间复盘')
  assert.equal(block.notes, '整理本周输出与下周重点')
  assert.equal(block.durationH, 3, '22:00 → 次日 01:00 应为 3 小时')

  MS.openBlockModal({ dateStr: '2026-10-15', block })
  assert.equal(document.getElementById('tb-block-notes').value, '整理本周输出与下周重点', '编辑时间块应回填备注')
  click(document.getElementById('tb-block-cancel'))

  const safe = MS.saveBlock('2026-10-15', {
    id: 'tb_" onmouseover="alert(1)', label: '注入测试', startH: 9, durationH: 1, category: 'red; background:url(javascript:1)', color: 'javascript:1',
  })
  assert.equal(safe.category, MS.CATEGORY_COLORS[0].key, '非法分类键必须回退')
  assert.equal('color' in safe, false, '旧 color 字段必须被剔除')
  assert.equal(safe.category, MS.CATEGORY_COLORS[0].key, '非法色彩字符串必须被重置')
})

test('时间块弹窗：日历支持跨日区间与多日点选批量创建时间块', () => {
  const { MS, document } = setup()

  // 1. 跨日模式：选择 2026-10-20 ~ 2026-10-22（共 3 天）
  MS.openBlockModal({ dateStr: '2026-10-20', startH: 9, durationH: 1 })
  const syncOption = document.getElementById('tb-series-sync-option')
  const syncFollowing = document.getElementById('tb-series-sync')
  assert.equal(syncOption.hidden, true, '添加时不显示同步选项')
  type(document.getElementById('tb-block-label'), '晨间阅读')
  click(document.getElementById('tb-block-date'))
  const cal = document.getElementById('qls-calendar')
  assert.equal(cal.open, true)
  const modes = document.getElementById('qls-cal-mode-switch')
  assert.equal(modes.hidden, false)
  assert.deepEqual([...modes.querySelectorAll('[data-cal-mode]')].map(btn => btn.textContent), ['单日', '多日', '跨日', '重复'])

  click(cal.querySelector('[data-cal-mode="range"]'))
  click(cal.querySelector('[data-date="2026-10-22"]'))
  assert.ok(cal.querySelector('[data-date="2026-10-21"]').classList.contains('in-range'), '跨日中间日期应带 in-range 高亮类')
  click(document.getElementById('qls-cal-confirm-btn'))
  assert.equal(cal.open, false)
  assert.equal(document.getElementById('tb-block-date').value, '10-20 ~ 10-22')

  click(document.getElementById('tb-block-save'))
  assert.equal(MS.loadBlocks('2026-10-20')[0]?.label, '晨间阅读')
  assert.equal(MS.loadBlocks('2026-10-21')[0]?.label, '晨间阅读')
  assert.equal(MS.loadBlocks('2026-10-22')[0]?.label, '晨间阅读')

  const dates = ['2026-10-20', '2026-10-21', '2026-10-22']
  const original = dates.map(date => MS.loadBlocks(date)[0])
  MS.saveBlock(dates[2], { ...original[2], notes: '馆内阅读', missed: true })
  const openBlockOn = dateStr => MS.openBlockModal({ dateStr, block: MS.loadBlocks(dateStr)[0] })
  openBlockOn(dates[0])
  assert.equal(syncOption.hidden, false)
  assert.equal(syncFollowing.checked, false)
  assert.equal(document.getElementById('tb-block-date').disabled, true)
  type(document.getElementById('tb-block-label'), '当天的晨间阅读')
  click(document.getElementById('tb-block-save'))
  assert.equal(MS.loadBlocks(dates[0])[0].label, '当天的晨间阅读')
  assert.equal(MS.loadBlocks(dates[1])[0].label, '晨间阅读')

  openBlockOn(dates[1])
  type(document.getElementById('tb-block-label'), '夜间阅读')
  document.getElementById('tb-block-start').value = '22:00'
  document.getElementById('tb-block-end').value = '01:00'
  click(document.querySelector('#tb-block-colors [data-category="learn"]'))
  click(syncFollowing)
  click(document.getElementById('tb-block-save'))
  const updated = dates.map(date => MS.loadBlocks(date)[0])
  updated.forEach((block, i) => {
    assert.equal(block.id, original[i].id)
    assert.equal(block.seriesId, original[i].seriesId)
  })
  assert.equal(updated[0].label, '当天的晨间阅读')
  assert.equal(updated[0].startH, 9)
  updated.slice(1).forEach(block => {
    assert.equal(block.label, '夜间阅读')
    assert.equal(block.startH, 22)
    assert.equal(block.durationH, 3)
    assert.equal(block.category, 'learn')
  })
  assert.equal(updated[2].notes, '馆内阅读', '本次未编辑的个别备注继续保留')
  assert.deepEqual(updated.map(block => block.missed), [false, false, true])

  // 跨日系列删除：显示「仅当天 / 当天及以后 / 全部」三个选项 + 底部「取消 / 删除」
  openBlockOn(dates[0])
  assert.equal(syncFollowing.checked, false, '每次编辑默认仅保存当前时间块')
  const delDlg = document.getElementById('tb-del-modal')
  click(document.getElementById('tb-block-delete'))
  assert.equal(delDlg.open, true, '删除跨日系列块时应弹出系列删除确认框')
  click(delDlg.querySelector('[data-del-scope="single"]'))
  click(document.getElementById('tb-del-confirm'))
  assert.equal(delDlg.open, false)
  assert.equal(MS.loadBlocks('2026-10-20').length, 0, '仅当天删除后 10-20 应被移除')
  assert.equal(MS.loadBlocks('2026-10-21').length, 1, '其余关联日期应保留')

  MS.openBlockModal({ dateStr: '2026-10-21', block: MS.loadBlocks('2026-10-21')[0] })
  click(document.getElementById('tb-block-delete'))
  assert.equal(delDlg.open, true)
  click(delDlg.querySelector('[data-del-scope="all"]'))
  click(document.getElementById('tb-del-confirm'))
  assert.equal(MS.loadBlocks('2026-10-21').length, 0, '全部删除后 10-21 应被移除')
  assert.equal(MS.loadBlocks('2026-10-22').length, 0, '全部删除后 10-22 应被移除')

  // 2. 多日模式：点选 2026-10-24 与 2026-10-26（共 2 天）
  MS.openBlockModal({ dateStr: '2026-10-24', startH: 14, durationH: 2 })
  type(document.getElementById('tb-block-label'), '专项训练')
  click(document.getElementById('tb-block-date'))
  click(cal.querySelector('[data-cal-mode="multi"]'))
  click(cal.querySelector('[data-date="2026-10-26"]'))
  click(document.getElementById('qls-cal-confirm-btn'))
  assert.equal(document.getElementById('tb-block-date').value, '10-24 等 2 日')

  click(document.getElementById('tb-block-save'))
  assert.equal(MS.loadBlocks('2026-10-24')[0]?.label, '专项训练')
  assert.equal(MS.loadBlocks('2026-10-25').length, 0)
  assert.equal(MS.loadBlocks('2026-10-26')[0]?.label, '专项训练')
  openBlockOn('2026-10-24')
  type(document.getElementById('tb-block-notes'), '带训练水壶')
  click(syncFollowing)
  click(document.getElementById('tb-block-save'))
  assert.equal(MS.loadBlocks('2026-10-26')[0]?.notes, '带训练水壶')
  assert.equal(MS.loadBlocks('2026-10-25').length, 0)

  // 3. 重复模式：每 2 天重复，并支持「当天及以后」截断删除
  MS.openBlockModal({ dateStr: '2026-11-01', startH: 8, durationH: 1 })
  type(document.getElementById('tb-block-label'), '隔日晨跑')
  click(document.getElementById('tb-block-date'))
  click(cal.querySelector('[data-cal-mode="repeat"]'))
  assert.equal(document.getElementById('qls-cal-repeat-view').hidden, false, '切换到重复模式应展示重复配置面板')
  click(document.querySelector('#qls-cal-freq-num .cal-freq-item.is-near[data-val="2"]'))
  assert.equal(document.getElementById('qls-cal-summary').textContent, '事项将会每2天重复')
  click(document.getElementById('qls-cal-confirm-btn'))
  assert.equal(document.getElementById('tb-block-date').value, '每2天重复')
  click(document.getElementById('tb-block-save'))

  assert.equal(MS.loadBlocks('2026-11-01')[0]?.label, '隔日晨跑')
  assert.equal(MS.loadBlocks('2026-11-02').length, 0)
  assert.equal(MS.loadBlocks('2026-11-03')[0]?.label, '隔日晨跑')
  assert.equal(MS.loadBlocks('2026-11-05')[0]?.label, '隔日晨跑')

  // 4. 重复模式周周期回填与高亮回归验证：选择每 1 周周二、周三重复
  MS.openBlockModal({ dateStr: '2026-11-10', startH: 10, durationH: 1 })
  type(document.getElementById('tb-block-label'), '团队例会')
  click(document.getElementById('tb-block-date'))
  click(cal.querySelector('[data-cal-mode="repeat"]'))
  click(document.querySelector('#qls-cal-freq-unit .cal-freq-item.is-near[data-val="week"]'))
  click(document.querySelector('#qls-cal-repeat-cycle [data-rep-weekday="2"]')) // 周二
  click(document.querySelector('#qls-cal-repeat-cycle [data-rep-weekday="3"]')) // 周三
  assert.equal(document.getElementById('qls-cal-summary').textContent, '事项将会每1周的周二、周三重复')
  click(document.getElementById('qls-cal-confirm-btn'))
  assert.equal(document.getElementById('tb-block-date').value, '每1周重复')

  // 再次点击进入日历选择器，验证重复规则正确回填且高亮正常（不是灰色，文案正确）
  click(document.getElementById('tb-block-date'))
  assert.equal(document.getElementById('qls-cal-repeat-view').hidden, false)
  assert.equal(document.getElementById('qls-cal-summary').textContent, '事项将会每1周的周二、周三重复')
  const centerNum = document.querySelector('#qls-cal-freq-num .cal-freq-item.is-center')
  const centerUnit = document.querySelector('#qls-cal-freq-unit .cal-freq-item.is-center')
  assert.equal(centerNum?.dataset.val, '1', '中间高亮数字应为 1')
  assert.equal(centerUnit?.dataset.val, 'week', '中间高亮单位应为周')
  click(document.getElementById('qls-cal-confirm-btn'))
  click(document.getElementById('tb-block-cancel'))
})

test('重复时间块编辑：从所选日期起同步，旧日期、重复周期与遗漏标记保留', async () => {
  const { MS, document } = setup()
  const first = '2026-11-01'
  const excluded = '2026-11-03'
  const edited = '2026-11-05'
  const last = '2026-11-07'
  const afterEnd = '2026-11-09'
  const repeated = MS.saveRepeatBlock({
    label: '隔日复盘', startH: 22, durationH: 3, category: 'learn',
    repeat: { unit: 'day', interval: 2, baseDate: first },
    untilDate: last, excludedDates: [excluded], missedDates: [first, edited],
  })
  const id = `${repeated.seriesId}_${edited}`
  const openBlockOn = dateStr => MS.openBlockModal({ dateStr, block: MS.loadBlocks(dateStr)[0] })
  openBlockOn(edited)
  assert.equal(document.getElementById('tb-block-date').value, edited)
  assert.equal(document.getElementById('tb-block-end').value, '01:00')
  type(document.getElementById('tb-block-notes'), '本次复盘备注')
  click(document.getElementById('tb-block-save'))
  assert.equal(MS.loadBlocks(edited).length, 1)
  assert.equal(MS.loadBlocks(edited)[0].id, id)
  assert.equal(MS.loadBlocks(edited)[0].seriesId, repeated.seriesId)
  assert.equal(MS.loadBlocks(first)[0].notes, '')
  assert.equal(MS.loadBlocks(last)[0].notes, '')

  openBlockOn(last)
  type(document.getElementById('tb-block-label'), '末次复盘')
  click(document.getElementById('tb-series-sync'))
  click(document.getElementById('tb-block-save'))

  openBlockOn(edited)
  type(document.getElementById('tb-block-label'), '隔日总结')
  click(document.getElementById('tb-series-sync'))
  click(document.getElementById('tb-block-save'))
  assert.equal(MS.loadBlocks(first)[0].label, '隔日复盘')
  assert.equal(MS.loadBlocks(last)[0].label, '隔日总结')
  assert.equal(MS.loadBlocks(edited)[0].label, '隔日总结')
  assert.equal(MS.loadBlocks(edited)[0].notes, '本次复盘备注')
  assert.equal(MS.loadBlocks(edited)[0].durationH, 3)
  assert.equal(MS.loadBlocks(first)[0].missed, true)
  assert.equal(MS.loadBlocks(edited)[0].missed, true)
  assert.equal(MS.loadBlocks(excluded).length, 0)
  assert.equal(MS.loadBlocks(afterEnd).length, 0)

  const restored = setup()
  assert.equal(await restored.MS.importBackup(plain(MS.exportBackup().data)), 1)
  assert.equal(restored.MS.loadBlocks(first)[0].label, '隔日复盘')
  assert.equal(restored.MS.loadBlocks(last)[0].label, '隔日总结')
  assert.equal(restored.MS.loadBlocks(edited)[0].notes, '本次复盘备注')

  openBlockOn(edited)
  click(document.getElementById('tb-block-missed'))
  assert.equal(MS.loadBlocks(edited)[0].missed, false)
  openBlockOn(edited)
  click(document.getElementById('tb-block-delete'))
  click(document.querySelector('#tb-del-modal [data-del-scope="all"]'))
  click(document.getElementById('tb-del-confirm'))
  assert.equal(MS.loadBlocks(first).length, 0)
  assert.equal(MS.loadBlocks(edited).length, 0)
})

test('重复时间块备份：导出后导入保留规则、单次遗漏和排除日期', async () => {
  const source = setup()
  const repeated = source.MS.saveRepeatBlock({
    label: '隔日晨跑',
    startH: 8,
    durationH: 1,
    category: 'health',
    notes: '公园路线',
    repeat: { unit: 'day', interval: 2, baseDate: '2026-11-01' },
  })
  assert.ok(repeated?.seriesId, '重复规则应成功保存')

  const missed = source.MS.loadBlocks('2026-11-05')[0]
  source.MS.saveBlock('2026-11-05', { ...missed, missed: true })
  source.MS.deleteBlock('2026-11-03', `${repeated.seriesId}_2026-11-03`)
  source.MS.saveBlock('2026-11-02', {
    id: 'tb_regular', label: '普通日程', startH: 10, durationH: 1, category: 'basic', notes: '',
  })

  const backup = source.MS.exportBackup()
  const restored = setup()
  const count = await restored.MS.importBackup(plain(backup.data))

  assert.equal(count, 1, '同一个 Schedule 时间块键应作为一个备份条目导入')
  assert.equal(restored.MS.loadBlocks('2026-11-01')[0]?.label, '隔日晨跑', '应恢复重复规则本身')
  assert.equal(restored.MS.loadBlocks('2026-11-03').length, 0, '应保留被排除的单次日期')
  assert.equal(restored.MS.loadBlocks('2026-11-05')[0]?.missed, true, '应保留单次遗漏状态')
  assert.equal(restored.MS.loadBlocks('2026-11-02')[0]?.label, '普通日程', '同一键里的普通日期块也应恢复')
})

test('任务弹窗：创建短期任务后时间轴渲染，空名称被拦截', () => {
  const { MS, document } = setup()
  MS.openModal(null, 'short')
  assert.equal(document.getElementById('task-modal').open, true)
  assert.notEqual(document.activeElement, document.getElementById('modal-task-title'), '打开任务弹窗不得自动聚焦输入框')

  click(document.getElementById('modal-save'))
  assert.equal(MS.loadTasks().length, 0, '任务名称为空不得保存')

  type(document.getElementById('modal-task-title'), '提交周报')
  type(document.getElementById('modal-notes'), '附上本周实验对比图表')
  click(document.querySelector('#modal-quadrant .q-option[data-q="plan"]'))
  click(document.getElementById('modal-save'))

  assert.equal(document.getElementById('task-modal').open, false)
  const [task] = MS.loadTasks()
  assert.equal(task.title, '提交周报')
  assert.equal(task.quadrant, 'plan')
  assert.match(document.getElementById('view-timeline').textContent, /提交周报/, '时间轴应渲染新任务')
  const taskCard = document.querySelector('#short-list .task-item')
  assert.equal(taskCard.getAttribute('title'), '附上本周实验对比图表')
  assert.equal(taskCard.dataset.notes, '附上本周实验对比图表')
})

test('时间轴排序：手动 / 开始 / 截止 / 象限 / 象限+截止', () => {
  const { MS } = setup()
  const tasks = [
    { id: 't_no_date',    title: '无日期事项',     tier: 'short', quadrant: 'plan',      startDate: '',           deadline: '' },
    { id: 't_only_start', title: '仅有开始时间',   tier: 'short', quadrant: 'do',        startDate: '2026-10-12', deadline: '' },
    { id: 't_late',       title: '较晚截止紧急',   tier: 'short', quadrant: 'delegate',  startDate: '2026-10-18', deadline: '2026-10-25' },
    { id: 't_early',      title: '较早截止重要',   tier: 'short', quadrant: 'do',        startDate: '2026-10-15', deadline: '2026-10-16' },
    { id: 't_elim',       title: '不重要不紧急项', tier: 'short', quadrant: 'eliminate', startDate: '2026-10-11', deadline: '2026-10-14' },
  ]
  const order = (cfg) => plain(MS.sortTimelineTasks(tasks, cfg).map(t => t.id))

  assert.deepEqual(order({ mode: 'manual', subTimeSort: 'none' }),
    ['t_no_date', 't_only_start', 't_late', 't_early', 't_elim'], '手动排序保持原顺序')
  assert.deepEqual(order({ mode: 'startDate', subTimeSort: 'none' }),
    ['t_elim', 't_only_start', 't_early', 't_late', 't_no_date'], '无开始日期排最后')
  assert.deepEqual(order({ mode: 'deadline', subTimeSort: 'none' }),
    ['t_elim', 't_early', 't_late', 't_no_date', 't_only_start'], '无截止日期排最后')
  assert.deepEqual(order({ mode: 'quadrant', subTimeSort: 'none' }),
    ['t_only_start', 't_early', 't_late', 't_no_date', 't_elim'], '象限顺序 do → delegate → plan → eliminate')
  assert.deepEqual(order({ mode: 'quadrant', subTimeSort: 'deadline' }),
    ['t_early', 't_only_start', 't_late', 't_no_date', 't_elim'], '同象限内有截止时间者优先')

  MS.saveTasks(tasks.map(t => ({ ...t, type: 'timeline', status: 'active' })))
  MS.saveTimelineSort({ mode: 'deadline' })
  assert.equal(MS.loadTimelineSort('short').mode, 'deadline')
  assert.equal(MS.loadTimelineSort('mid').mode, 'deadline')
  assert.equal(MS.loadTimelineSort('long').mode, 'manual')
  MS.saveTimelineSort({ mode: 'title' }, 'long')
  const visions = [{ id: 'b', title: 'B' }, { id: 'a', title: 'A' }]
  assert.deepEqual(plain(MS.sortTimelineTasks(visions, MS.loadTimelineSort('long')).map(v => v.id)), ['a', 'b'])
  MS.reorderTimelineTier('short', ['t_early', 't_late', 't_only_start', 't_elim', 't_no_date'])
  assert.deepEqual(plain(MS.loadTasks().map(t => t.id)), ['t_early', 't_late', 't_only_start', 't_elim', 't_no_date'], '拖拽重排必须持久化')
  assert.equal(MS.loadTimelineSort('short').mode, 'manual')
  assert.equal(MS.loadTimelineSort('mid').mode, 'deadline')
  const backup = MS.exportBackup().data
  const imported = MS.prepareImportEntries(backup).entries.find(entry => entry.key === MS.TIMELINE_SORT_KEY)
  assert.deepEqual(plain(imported.value), plain(backup.data[MS.TIMELINE_SORT_KEY]))
})

test('时间轴拖拽与键盘重排：鼠标拖拽生成浮动卡片并在落位后持久化顺序', () => {
  const { MS, document, window } = setup()
  MS.saveTasks([
    { id: 't1', title: '任务一', tier: 'short', type: 'timeline', status: 'active', quadrant: 'do' },
    { id: 't2', title: '任务二', tier: 'short', type: 'timeline', status: 'active', quadrant: 'do' },
  ])
  MS.render()

  const list = document.getElementById('short-list')
  const first = list.querySelector('[data-id="t1"]')
  first.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }))
  assert.deepEqual(plain(MS.loadTasks().map(t => t.id)), ['t2', 't1'], 'Alt+↓ 应将首项移至第二项之后并持久化')

  const topItem = list.querySelector('[data-id="t2"]')
  topItem.dispatchEvent(new window.MouseEvent('mousedown', { button: 0, clientX: 20, clientY: 10, bubbles: true }))
  window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 20, clientY: 80, bubbles: true }))
  const ghost = document.querySelector('.touch-drag-ghost')
  assert.ok(ghost, '拖拽移动超过阈值后应生成浮动卡片')
  assert.equal(ghost.classList.contains('dragging'), false, '浮动卡片不应携带透明占位类 dragging')
  assert.equal(ghost.classList.contains('is-touch-source'), false, '浮动卡片不应携带透明占位类 is-touch-source')
  window.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }))
  assert.equal(document.querySelector('.touch-drag-ghost'), null, '松开鼠标后应清理浮动卡片')
})

test('脏数据容错：null 与非法项过滤，正常任务保留', () => {
  const { MS, localStorage } = setup()
  localStorage.setItem('schedule_tasks', JSON.stringify([
    null,
    { id: 't_valid_short', title: '正常短期事项', tier: 'short' },
    { id: 't_empty_title', title: '   ' },
    'invalid_string_item',
  ]))
  const tasks = MS.loadTasks()
  assert.equal(tasks.length, 1, '含 null 等脏数据时不得崩溃或清空正常任务')
  assert.equal(tasks[0].id, 't_valid_short')
})

test('日期解析：按本地时区且拒绝自动进位', () => {
  const { MS } = setup()
  const d = MS.parseDateKey('2026-10-15')
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate()], [2026, 9, 15])
  assert.equal(MS.parseDateKey('2026-02-29'), null)
  assert.equal(MS.formatDate('2026-10-15'), '10月15日')
})

test('历史任务：名称复用任务表单，时长单独调整，心情独立设置，删除同步移除计时记录', async () => {
  const { MS, QL, document, window } = setup()
  const now = new window.Date()
  const t = (h, m) => new window.Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0).getTime()
  const task = MS.startInProgressTask({ title: '写作', category: 'career', tags: ['编程'], now: t(9, 0) })
  MS.finishInProgressTask(task.id, t(10, 0))

  // 已结束的任务归入历史，可以调整时间。
  MS.renderInProgress()
  assert.equal(document.querySelector('.ip-card'), null)
  click(document.getElementById('ip-history-toggle'))
  await waitFor(() => document.querySelector('#ip-history-modal [data-ip-action="edit"]'))
  const row = document.querySelector('#ip-history-modal .ip-card')
  assert.doesNotMatch(row.textContent, /调整时间|删除/)
  const detail = document.getElementById('ip-add-modal')
  const duration = document.getElementById('ip-settle-modal')
  click(row.querySelector('.ip-card-title'))
  assert.equal(detail.open, true)
  assert.equal(duration.open, false)
  assert.equal(row.querySelector('.ip-card-title').getAttribute('aria-controls'), detail.id)
  assert.equal(detail.querySelector('h2').textContent, '任务详情')
  assert.equal(detail.querySelector('#ip-settle-total, #ip-settle-segments'), null)
  assert.deepEqual([...detail.querySelectorAll('.modal-actions button:not([hidden])')].map(btn => btn.textContent), ['删除', '取消', '计入量化'])
  assert.equal(detail.querySelector('#ip-task-title').value, '写作')
  assert.deepEqual(linkedTimerTags(document), ['编程'])
  assert.equal(detail.querySelector('.tb-color-swatch.selected').dataset.category, 'career')

  MS.registerNewTag('健身', 'health')
  click(detail.querySelector('[data-category="health"]'))
  type(detail.querySelector('#ip-task-title'), '健身')
  click(detail.querySelector('[data-remove-tag="编程"]'))
  type(detail.querySelector('#ip-tag-search'), '健')
  click(detail.querySelector('.tb-tag-chip[data-tag="健身"]'))
  click(detail.querySelector('#ip-add-save'))
  assert.equal(detail.open, false)
  assert.equal(row.querySelector('.ip-card-title').textContent, '健身')
  assert.equal(MS.loadInProgressTasks()[0].finalHours, 1)
  assert.equal(QL.loadDayData(task.date).time.health, 1)

  click(row.querySelector('.ip-timer-digits'))
  assert.equal(duration.open, true)
  assert.equal(detail.open, false)
  assert.equal(duration.querySelector('#ip-task-title, #ip-task-tags, .tb-color-row, #ip-settle-delete'), null)
  assert.deepEqual([...duration.querySelectorAll('.modal-actions button')].map(btn => btn.textContent), ['取消', '计入量化'])
  const total = document.getElementById('ip-settle-total')
  assert.equal(total.textContent, '01:00')
  click(total)
  const picker = document.getElementById('qls-wheel-picker')
  assert.equal(picker.open, true)
  assert.equal(picker.querySelector('.wp-title').textContent, '总时长')
  click(picker.querySelector('#qls-wp-h [data-val="2"]'))
  click(picker.querySelector('#qls-wp-m [data-val="30"]'))
  click(picker.querySelector('.wp-confirm'))
  assert.equal(total.textContent, '02:30')
  click(document.getElementById('ip-settle-save'))
  assert.equal(duration.open, false)
  assert.equal(document.getElementById('ip-history-modal').open, true)
  assert.equal(MS.loadInProgressTasks()[0].finalHours, 2.5)
  assert.equal(MS.loadInProgressTasks()[0].category, 'health')
  assert.deepEqual(plain(MS.loadInProgressTasks()[0].tags), ['健身'])
  assert.equal(QL.loadDayData(task.date).time.health, 2.5)
  assert.equal(QL.loadDayData(task.date).time.career || 0, 0)
  assert.equal(row.querySelector('.ip-timer-digits').textContent, '2h30m')

  // 心情只影响这项任务，不改变当天的心情。
  const moodBtn = document.querySelector('#ip-history-modal [data-ip-action="mood-toggle"]')
  assert.ok(moodBtn, '已结束卡片应提供心情按钮')
  assert.equal(moodBtn.dataset.variant, 'outline')
  assert.equal(moodBtn.textContent, '心情')
  click(moodBtn)
  assert.equal(duration.open, false)
  assert.equal(detail.open, false)
  assert.equal(moodBtn.getAttribute('aria-expanded'), 'true')

  const moodIcons = [...document.querySelectorAll('#ip-mood-menu img')]
  click(document.querySelector('#ip-history-modal [data-ip-action="mood-pick"][data-mood="great"]'))
  assert.ok(moodIcons.every(img => img.isConnected))
  assert.equal(MS.loadInProgressTasks()[0].mood, 'great')
  assert.equal(document.querySelector('#ip-history-modal [data-ip-action="mood-toggle"] img')?.getAttribute('src'), 'MAERS-QuantiLife/ui/great.svg')
  assert.equal(QL.loadDayData(task.date).mood, null, '任务卡片心情仅作展示，不得篡改量化每日心情')

  click(row.querySelector('.ip-timer-digits'))
  click(total)
  click(picker.querySelector('#qls-wp-h [data-val="3"]'))
  click(picker.querySelector('.wp-confirm'))
  click(document.getElementById('ip-settle-cancel'))
  assert.equal(MS.loadInProgressTasks()[0].finalHours, 2.5)
  click(row.querySelector('.ip-card-title'))
  assert.equal(detail.querySelector('.tb-color-swatch.selected').dataset.category, 'health')
  click(detail.querySelector('[data-category="learn"]'))
  click(detail.querySelector('#ip-add-cancel'))
  assert.equal(MS.loadInProgressTasks()[0].category, 'health')
  click(row.querySelector('.ip-card-title'))
  click(document.getElementById('ip-settle-delete'))
  assert.equal(detail.open, false)
  assert.equal(document.getElementById('ip-history-modal').open, true)
  assert.equal(row.isConnected, false)
  assert.equal(MS.loadInProgressTasks().length, 0)
  assert.equal(QL.loadDayData(task.date)?.time?.health || 0, 0)

  click(document.getElementById('ip-history-close'))
  click(document.getElementById('home-start-timer'))
  assert.equal(detail.querySelector('h2').textContent, '添加进行中任务')
  assert.equal(detail.querySelector('#ip-add-source').hidden, false)
  assert.equal(detail.querySelector('#ip-settle-delete').hidden, true)
  assert.equal(detail.querySelector('#ip-add-save').textContent, '开始计时')
  assert.equal(detail.querySelector('#ip-task-title').value, '')
  assert.equal(detail.querySelector('#ip-tag-search').value, '')
  assert.deepEqual(linkedTimerTags(document), [])
  click(detail.querySelector('#ip-add-cancel'))
})

test('周清单按时间排序并完整展示重叠安排，点击内容可编辑，空白处只浏览', () => {
  const { MS, document } = setup()
  const today = MS.today()
  MS.saveBlock(today, { id: 'brief', label: '回复邮件', startH: 10 + 20 / 60, durationH: 5 / 60, category: 'career' })
  MS.saveBlock(today, { id: 'long', label: '上午研发', startH: 10, durationH: 3, category: 'career' })
  MS.saveBlock(today, { id: 'night', label: '夜读', startH: 23, durationH: 2, missed: true })
  MS.renderTimeblock(document.getElementById('view-timeblock'))
  const column = () => document.querySelector('.tb-day-col.today')
  const times = () => [...column().querySelectorAll('.tb-agenda-time')].map(el => el.textContent)
  assert.deepEqual(times(), ['10:00–13:00', '10:20–10:25', '23:00–次日 01:00'])
  assert.equal(column().querySelector('.tb-agenda-item.is-missed')?.dataset.agendaBlock, 'night')
  assert.doesNotMatch(column().textContent, /已遗漏/)
  assert.equal(column().querySelectorAll('.is-today').length, 3)
  click(column().querySelector('[data-agenda-block="brief"] .tb-agenda-label'))
  assert.equal(document.getElementById('tb-modal').open, true)
  assert.equal(document.getElementById('tb-block-label').value, '回复邮件')
  click(document.getElementById('tb-block-cancel'))
  click(column().querySelector('.tb-day-body'))
  assert.equal(document.getElementById('tb-modal').open, false)
  assert.equal(document.querySelector('#view-timeblock [data-seg]'), null)
  assert.equal(times().length, 3)
})

test('周、月、年直接编辑，添加安排使用选中日期并更新规划表', async () => {
  const { document, window, MS } = setup()
  const planner = document.querySelector('#view-timeblock')
  const editor = document.querySelector('#tb-modal')
  assert.deepEqual([...planner.querySelectorAll('.tb-mode-btn:not([hidden])')].map(el => el.textContent), ['周', '月', '年', '模板'])
  const other = planner.querySelector('.tb-day-col:not(.today)')
  const date = other.dataset.date
  MS.saveBlock(date, { id: 'existing', label: '阅读', startH: 10, durationH: 1 })
  MS.renderTimeblock(planner)
  const row = other.querySelector('[data-agenda-block="existing"]')
  assert.equal(row.classList.contains('is-today'), false)
  click(row)
  assert.equal(editor.open, true)
  assert.equal(document.querySelector('#tb-block-date').value, date)
  click(document.querySelector('#tb-block-cancel'))
  click(other.querySelector('.tb-grid-day'))
  for (const view of ['month', 'year']) {
    click(planner.querySelector(`[data-calendar-mode-button="${view}"]`))
    assert.ok(planner.querySelector(`[data-calendar-date="${date}"][aria-pressed="true"]`))
    click(planner.querySelector('#tb-day-agenda .tb-agenda-body'))
    assert.equal(editor.open, false)
    click(planner.querySelector('#tb-day-agenda [data-agenda-block="existing"]'))
    assert.equal(editor.open, true)
    if (view === 'month') click(document.querySelector('#tb-block-cancel'))
  }
  assert.equal(document.querySelector('#tb-block-date').value, date)
  assert.equal(document.querySelector('#tb-block-label').value, '阅读')
  type(document.querySelector('#tb-block-label'), '读书与笔记')
  click(document.querySelector('#tb-block-save'))
  assert.match(planner.querySelector('#tb-day-agenda').textContent, /读书与笔记/)
  click(document.querySelector('#tb-add'))
  assert.equal(editor.open, true)
  assert.equal(document.querySelector('#tb-block-date').value, date)
  assert.equal(document.querySelector('#tb-block-start').value, '09:00')
  type(document.querySelector('#tb-block-label'), '准备会议')
  click(document.querySelector('#tb-block-save'))
  assert.equal(window.location.hash, '#schedule')
  assert.match(planner.querySelector('#tb-day-agenda').textContent, /准备会议/)
  click(planner.querySelector('[data-calendar-mode-button="week"]'))
  assert.equal(planner.querySelector('.tb-grid-day[aria-pressed="true"]').dataset.gridDate, date)

  // 从编辑入口选择与当前日期无关的多日，保存后带到实际创建的日期。
  const targetDates = ['01', '02', '03'].map(day => date.slice(0, 8) + day)
    .filter(key => key !== date).slice(0, 2)
  click(document.querySelector('#tb-add'))
  type(document.querySelector('#tb-block-label'), '批量复习')
  click(document.querySelector('#tb-block-date'))
  const picker = document.querySelector('#qls-calendar')
  click(picker.querySelector('[data-cal-mode="multi"]'))
  targetDates.forEach(key => click(picker.querySelector(`[data-date="${key}"]`)))
  click(picker.querySelector(`[data-date="${date}"]`))
  click(document.querySelector('#qls-cal-confirm-btn'))
  click(document.querySelector('#tb-block-save'))
  assert.ok(targetDates.every(key => MS.loadBlocks(key).some(block => block.label === '批量复习')))
  assert.ok(MS.loadBlocks(date).every(block => block.label !== '批量复习'))
  const column = planner.querySelector(`.tb-day-col[data-date="${targetDates[0]}"]`)
  assert.match(column.textContent, /批量复习/)
  click(column.querySelector('button[data-agenda-block]'))
  assert.equal(document.querySelector('#tb-block-date').value, targetDates[0])
  assert.equal(document.querySelector('#tb-series-sync-option').hidden, false)
  click(document.querySelector('#tb-block-cancel'))
  assert.equal(planner.querySelector('.tb-grid-day[aria-pressed="true"]').dataset.gridDate, targetDates[0])
})

test('进行中卡片：点击打开计时详情，暂停后只可放弃、继续或结束', async () => {
  const { MS, document, window } = setup()
  const now = new window.Date()
  const t = (h, m) => new window.Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0).getTime()
  const task = MS.startInProgressTask({ title: '整理文档', category: 'basic', tags: [], now: t(15, 0) })
  MS.renderInProgress()
  await waitFor(() => document.querySelector('.ip-card-title'))

  const dlg = document.getElementById('ip-add-modal')
  const detailDlg = document.getElementById('ip-task-detail-modal')
  assert.equal(detailDlg.open, false)
  click(document.querySelector('.ip-task-chip'))
  assert.equal(dlg.open, false, '计时中状态点击卡片不得弹出编辑框')
  assert.equal(detailDlg.open, true, '点击胶囊应打开计时详情弹窗')
  assert.equal(document.querySelector('.ip-card .ip-task-detail'), null, '主卡片内不展开计时详情')
  assert.ok(detailDlg.querySelector('.ip-task-detail .ip-timer-digits'))
  assert.ok(detailDlg.querySelector('[data-ip-action="pause"]'))
  assert.ok(detailDlg.querySelector('[data-ip-action="finish"]'))
  assert.ok(detailDlg.querySelector('[data-ip-action="abandon"]'))

  const dot = detailDlg.querySelector('.ip-task-dot')
  const paused = MS.pauseInProgressTask(task.id, t(15, 30))
  MS.renderInProgress()
  assert.equal(detailDlg.querySelector('.ip-task-dot'), dot)
  assert.equal(detailDlg.open, true, '刷新后保持计时详情弹窗')
  assert.deepEqual([...detailDlg.querySelectorAll('.ip-actions button')].map(el => el.textContent), ['放弃', '继续', '结束'])
  assert.equal(dlg.open, false)
  assert.equal(MS.updateInProgressTask(task.id, { title: '整理架构文档', category: 'career', tags: ['架构设计'] }), null)
  assert.deepEqual(plain(MS.loadInProgressTasks()[0]), plain(paused))

  click(detailDlg.querySelector('[data-ip-action="finish"]'))
  assert.equal(detailDlg.open, false)
  assert.equal(MS.loadInProgressTasks()[0].status, 'completed')
  assert.equal(MS.loadInProgressTasks()[0].finalHours, 0.5)
})
