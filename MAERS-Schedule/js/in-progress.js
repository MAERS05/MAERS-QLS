import { search as svcSearch } from './search.js'
import { scheduleMetadata as svcScheduleMetadata } from './shared.js'
import { scheduleTags as svcScheduleTags } from './tags.js'
import { timers as svcTimers } from './timer-service.js'
import { widgets as svcWidgets } from './widgets.js'
import { calendarPicker as svcCalendarPicker } from '../../common/js/calendar-picker.js'
import { metadata as svcMetadata } from '../../common/js/core.js'
import { dates as svcDates } from '../../common/js/date-utils.js'
import { dom as svcDom } from '../../common/js/dom.js'
import { storageState as svcStorageState } from '../../common/js/idb-store.js'
import { storage as svcStorage } from '../../common/js/store.js'
import { tagRepository as svcTagRepository } from '../../common/js/tag-store.js'
import { ui as svcUi } from '../../common/js/ui.js'
import { wheelPicker as svcWheelPicker } from '../../common/js/wheel-picker.js'

const svcTimerView = {}
export const timerView = svcTimerView

/**
 * MAERS Schedule — 「进行中」视图渲染与交互控制器 (in-progress.js)
 * 职责：
 * 1. 在今日页面渲染进行中任务、计时源与历史任务，按秒更新累计时长；
 * 2. 采用事件委托处理进行中操作、历史任务详情与心情选择；
 * 3. 状态流转与跨端同步全部委托给 MS.* 领域服务层 (shared.js)。
 */

const $ = svcDom.$
const html = svcDom.html
const fmtH = svcDates.fmtH
const nowHm = svcDates.nowHm
const fmtDuration = svcDates.fmtDuration
const fmtDurationSec = svcTimers.fmtDurationSec
const calcSegmentHours = svcTimers.calcSegmentHours
const calcSegmentsTotalHours = svcTimers.calcSegmentsTotalHours
const getPinyinInitials = svcSearch.getPinyinInitials

// 小时数还原为整毫秒后再截取秒数，避免多段相加时浮点误差少算一秒。
const timerText = hours => fmtDurationSec(Math.round(hours * 3600000))

let tickTimer = null
const timerSection = $('#view-inprogress')
const timerHeading = $('.workspace-card-heading', timerSection)
const timerBody = $('#home-timers')
const sourcePanel = $('#ip-sources-panel')
const sourceClip = sourcePanel.parentElement
const sourceList = $('#ip-sources-list')
const historyDlg = $('#ip-history-modal')
const historyDateBtn = $('#ip-history-date')
const historyList = $('#ip-history-list')
const historyItems = $('#ip-history-items')
const moodMenu = $('#ip-mood-menu')
let historyDate = null
let moodAnchor = null
const detailDlg = $('#ip-task-detail-modal')
const detailBody = $('#ip-task-detail-body')
let detailTaskId = null

// ── 实时走字定时器（每秒仅增量更新 DOM 文本，不重绘列表） ──────────
function syncTickTimer(hasRunning) {
  if (!hasRunning) {
    clearInterval(tickTimer)
    tickTimer = null
    return
  }
  if (tickTimer) return
  tickTimer = setInterval(() => {
    const view = $('#view-inprogress')
    if (document.visibilityState === 'hidden') return
    const now = Date.now()
    const roots = []
    if (!view.closest('[hidden]')) roots.push(view)
    if (detailDlg.open && detailTaskId) roots.push(detailBody)
    for (const task of svcTimers.loadRunningTasks()) {
      const id = CSS.escape(task.id)
      for (const root of roots) {
        for (const display of root.querySelectorAll(`[data-ip-timer="${id}"]`)) {
          display.textContent = timerText(calcSegmentsTotalHours(task.segments, now))
          const current = display.closest('.ip-task-detail')?.querySelector('.ip-segments li:last-child .ip-segment-duration')
          if (current) current.textContent = timerText(calcSegmentHours(task.segments.at(-1), now))
        }
      }
    }
  }, 1000)
}

// ── 卡片操作表（action → 处理函数） ───────────────────
const CARD_ACTIONS = {
  'start-source'(id) {
    if (!svcTimers.startFromSource(id)) return
    showSources(false)
    refresh('已开始计时')
  },
  'edit-source'(id) {
    openTimerEditor(addDlg, id, 'source')
  },
  'open-task-detail'(id) {
    openTaskDetail(id)
  },
  pause(id) {
    if (svcTimers.pauseInProgressTask(id)) refresh()
  },
  resume(id) {
    if (svcTimers.resumeInProgressTask(id)) refresh()
  },
  finish(id) {
    const done = svcTimers.finishInProgressTask(id)
    if (!done) return
    refresh(done.tags.length > 0 ? `已计入量化 · ${fmtH(done.finalHours)}` : `计时已结束 · ${fmtH(done.finalHours)}`)
  },
  abandon(id) {
    if (!confirm('确定要放弃此进行中任务吗？放弃后不会计入量化记录。')) return
    svcTimers.abandonInProgressTask(id)
    refresh()
  },
  'edit-history'(id) {
    openTimerEditor(addDlg, id, 'completed')
  },
  edit(id) {
    openTimerEditor(settleDlg, id, 'completed')
  },
}

function refresh(toast) {
  renderInProgress()
  if (toast) {
    svcStorage.showSavedToast(toast).then(saved => {
      if (saved) svcStorage.emit(svcMetadata.BRIDGE_CHANGED_EVENT, { dateStr: svcDates.today() })
    })
  }
}

// ── 历史任务 ────────────────────────────────────────────
function completedDates(tasks) {
  return tasks.filter(task => task.status === 'completed' && task.date).map(task => task.date)
}

function renderHistory(tasks) {
  const completed = tasks.filter(task => task.status === 'completed' && task.date === historyDate)
  $('.workspace-caption', historyList).hidden = completed.length > 0
  svcDom.syncRows(historyItems, completed, {
    key: 'ipCardId', render: renderHistoryRow, update: updateHistoryRow,
  })
  if (moodAnchor && !moodAnchor.isConnected) closeMoodMenu()
  positionMoodMenu()
}

function selectHistoryDate(date) {
  if (!svcDates.isDateKey(date)) return
  closeMoodMenu()
  historyDate = date
  const year = date.slice(0, 4)
  const otherYear = year !== svcDates.today().slice(0, 4)
  const day = svcDates.formatDate(date)
  $('.ip-date-full', historyDateBtn).textContent = otherYear ? year + '年' + day : day
  $('.ip-date-compact', historyDateBtn).textContent = otherYear ? date.replaceAll('-', '/') : ''
  historyDateBtn.toggleAttribute('data-other-year', otherYear)
  historyDateBtn.setAttribute('aria-label', '选择历史日期，' + svcDates.formatDateCN(svcDates.parseDateKey(date)))
  renderHistory(svcTimers.loadInProgressTasks())
  historyList.scrollTop = 0
}

function openHistory() {
  selectHistoryDate(svcDates.today())
  svcUi.openDialog(historyDlg, { focus: historyDateBtn })
}

function stepHistoryDate(days) {
  const date = svcDates.addDays(svcDates.parseDateKey(historyDate), days)
  selectHistoryDate(svcDates.dateKey(date))
}

svcUi.bindDialog(historyDlg, { onClose: closeMoodMenu })
historyDlg.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !moodAnchor) return
  event.preventDefault()
  closeMoodMenu()
})
historyList.addEventListener('scroll', closeMoodMenu)
window.addEventListener('resize', positionMoodMenu)
$('#ip-history-close').addEventListener('click', () => svcUi.closeDialog(historyDlg))
svcUi.bindDialog(detailDlg, { onClose: () => { detailTaskId = null } })
$('#ip-task-detail-close').addEventListener('click', () => svcUi.closeDialog(detailDlg))
$('#ip-history-prev').addEventListener('click', () => stepHistoryDate(-1))
$('#ip-history-next').addEventListener('click', () => stepHistoryDate(1))
historyDateBtn.addEventListener('click', () => {
  const dates = new Set(completedDates(svcTimers.loadInProgressTasks()))
  svcCalendarPicker.openCalendarPicker({
    date: historyDate,
    anchorEl: historyDateBtn,
    hasDataFn: date => dates.has(date),
    onSelect: (_, dateStr) => {
      if (historyDlg.open) selectHistoryDate(dateStr)
    },
  })
})

// ── 进行中和历史任务共用的操作 ──────────────────────────
function bindViewDelegation(target) {
  target.addEventListener('click', e => {
    const btn = e.target.closest('[data-ip-action]')
    const action = btn?.dataset.ipAction
    if (action === 'mood-toggle') return toggleMoodMenu(btn)
    if (action === 'mood-pick') return pickMood(btn.dataset.mood)
    closeMoodMenu()
    if (btn) CARD_ACTIONS[action]?.(btn.dataset.id)
  })
}

svcStorageState.onStorageReady(() => {
  $('#home-start-timer').addEventListener('click', () => openTimerEditor(addDlg))
  $('#ip-history-toggle').addEventListener('click', openHistory)
  bindSourceSwipe()
  bindViewDelegation(timerSection)
  bindViewDelegation(historyDlg)
  bindViewDelegation(detailDlg)
})

function showSources(open) {
  sourceClip.classList.remove('is-dragging')
  sourceClip.style.removeProperty('--ip-source-offset')
  if (open === !sourcePanel.hasAttribute('inert')) return
  const hadFocus = timerSection.contains(document.activeElement)
  sourcePanel.toggleAttribute('inert', !open)
  timerHeading.toggleAttribute('inert', open)
  timerBody.toggleAttribute('inert', open)
  if (open) sourceList.scrollTop = 0
  if (hadFocus) timerSection.focus({ preventScroll: true })
}

// 进行中保持原位，手指或鼠标只拖动上层的计时源表。
function bindSourceSwipe() {
  const reversalThreshold = 10
  let pointer = null
  let wheelDistance = 0
  let wheelTimer
  let suppressClick = false
  let movingLeft = false
  let furthest = 0

  // 从当前方向的最远位置累计回拉距离，避免松手时的轻微抖动改变结果。
  function trackDirection(distance) {
    if (Math.abs(distance - furthest) >= reversalThreshold) {
      movingLeft = distance < furthest
    }
    furthest = movingLeft ? Math.min(furthest, distance) : Math.max(furthest, distance)
  }

  function drag(distance) {
    trackDirection(distance)
    const width = timerSection.clientWidth
    const start = sourcePanel.hasAttribute('inert') ? width : 0
    const offset = Math.max(0, Math.min(width, start + distance))
    sourceClip.classList.add('is-dragging')
    sourceClip.style.setProperty('--ip-source-offset', `${offset}px`)
  }

  function settle(distance) {
    trackDirection(distance)
    const open = !sourcePanel.hasAttribute('inert')
    showSources(Math.abs(distance) < 40 ? open : movingLeft)
    movingLeft = false
    furthest = 0
  }

  timerSection.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return
    suppressClick = false
    pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, dragging: false }
  })
  window.addEventListener('pointermove', e => {
    if (pointer?.id !== e.pointerId) return
    const dx = e.clientX - pointer.x
    const dy = e.clientY - pointer.y
    if (!pointer.dragging) {
      if (Math.hypot(dx, dy) < 8) return
      if (Math.abs(dx) <= Math.abs(dy) * 1.4) { pointer = null; return }
      timerSection.setPointerCapture(e.pointerId)
      pointer.dragging = true
      suppressClick = true
    }
    drag(dx)
  })
  window.addEventListener('pointerup', e => {
    if (pointer?.id !== e.pointerId) return
    if (pointer.dragging) settle(e.clientX - pointer.x)
    pointer = null
  })
  window.addEventListener('pointercancel', e => {
    if (pointer?.id !== e.pointerId) return
    if (pointer.dragging) settle(0)
    pointer = null
  })
  timerSection.addEventListener('click', e => {
    if (!suppressClick || !e.detail) return
    e.preventDefault()
    e.stopImmediatePropagation()
    suppressClick = false
  }, true)

  timerSection.addEventListener('wheel', e => {
    if (e.ctrlKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.4) return
    e.preventDefault()
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? timerSection.clientWidth : 1
    wheelDistance -= e.deltaX * unit
    drag(wheelDistance)
    clearTimeout(wheelTimer)
    wheelTimer = setTimeout(() => { settle(wheelDistance); wheelDistance = 0 }, 120)
  }, { passive: false })
  timerSection.addEventListener('keydown', e => {
    if (e.key === 'ArrowRight') showSources(true)
    else if (e.key === 'ArrowLeft' || e.key === 'Escape') showSources(false)
    else return
    e.preventDefault()
  })
}

function renderSource(source) {
  const category = svcScheduleMetadata.categoryMeta(source.category)
  return html`<li class="ip-source" style="--ip-color:${category.color}"
    data-ip-action="start-source" data-id="${source.id}">
    <button type="button" class="btn ip-source-start" data-variant="ghost"
      data-ip-action="start-source" data-id="${source.id}">
      <span class="ip-source-dot" aria-hidden="true"></span>
      <span class="ip-source-name">${source.title}</span>
    </button>
    <button type="button" class="btn ip-source-edit" data-variant="ghost" data-size="icon"
      data-ip-action="edit-source" data-id="${source.id}" aria-label="编辑计时源：${source.title}，${category.label}" title="编辑计时源"
      aria-haspopup="dialog" aria-controls="ip-add-modal">
      <svg class="ui-icon" aria-hidden="true"><use href="#qls-icon-pencil" /></svg>
    </button>
  </li>`
}

function updateSource(row, source) {
  const category = svcScheduleMetadata.categoryMeta(source.category)
  const description = [source.title, category.label, source.tags.map(svcMetadata.tagName).join('、')].filter(Boolean).join('，')
  const button = $('.ip-source-start', row)
  if (button.title === description) return
  button.title = description
  button.setAttribute('aria-label', '开始计时：' + description)
}

// ── 主视图渲染 ────────────────────────────────────────
function renderInProgress() {
  const allTasks = svcTimers.loadInProgressTasks()
  const tasks = allTasks.filter(task => task.status === 'running' || task.status === 'paused')
  syncTickTimer(tasks.some(task => task.status === 'running'))
  if (historyDlg.open) renderHistory(allTasks)

  $('.workspace-caption', timerBody).hidden = tasks.length > 0
  svcDom.syncRows($('.ip-active-list', timerBody), tasks, {
    key: 'ipCardId', render: renderActiveTask, update: updateActiveTask,
  })
  const sources = svcTimers.loadTimerSources()
  $('.workspace-caption', sourceList).hidden = sources.length > 0
  svcDom.syncRows($('.ip-source-list', sourceList), sources, { render: renderSource, update: updateSource })
  if (detailDlg.open) renderTaskDetailModal()
}

// 心情选项悬浮在任务列表上方，定位只依赖被点击的按钮和屏幕边界。
svcDom.setHTML(moodMenu, html`${svcMetadata.MOOD_KEYS.map(key => {
  const { label } = svcMetadata.MOOD_META[key]
  return html`<button type="button" class="ip-mood-opt" data-ip-action="mood-pick" data-mood="${key}"
    title="${label}" aria-label="${label} 分" aria-pressed="false">
    <span class="ip-mood-opt-emoji">${svcDom.moodIcon(key, 20)}</span>
    <span class="ip-mood-opt-label">${label}</span>
  </button>`
})}`)

function positionMoodMenu() {
  if (!moodAnchor) return
  const button = moodAnchor.getBoundingClientRect()
  const { offsetWidth: width, offsetHeight: height } = moodMenu
  const gap = 6
  const margin = 8
  const maxLeft = window.innerWidth - width - margin
  const maxTop = window.innerHeight - height - margin
  const below = button.bottom + gap
  const top = below <= maxTop ? below : button.top - height - gap
  moodMenu.style.left = `${svcMetadata.clamp(button.right - width, margin, maxLeft)}px`
  moodMenu.style.top = `${svcMetadata.clamp(top, margin, maxTop)}px`
}

function syncMoodOptions() {
  for (const option of moodMenu.children) {
    const selected = option.dataset.mood === moodAnchor.dataset.mood
    option.classList.toggle('active', selected)
    option.setAttribute('aria-pressed', String(selected))
  }
}

function toggleMoodMenu(button) {
  const shouldOpen = button !== moodAnchor
  closeMoodMenu()
  if (!shouldOpen) return
  moodAnchor = button
  button.setAttribute('aria-expanded', 'true')
  syncMoodOptions()
  moodMenu.hidden = false
  moodMenu.showPopover?.()
  positionMoodMenu()
  if (button.matches(':focus-visible')) {
    const selected = $('.active', moodMenu) || moodMenu.firstElementChild
    selected.focus({ preventScroll: true })
  }
}

function closeMoodMenu() {
  if (!moodAnchor) return
  moodAnchor.setAttribute('aria-expanded', 'false')
  if (moodMenu.contains(document.activeElement)) moodAnchor.focus({ preventScroll: true })
  moodMenu.hidePopover?.()
  moodMenu.hidden = true
  moodAnchor = null
}

function pickMood(key) {
  const button = moodAnchor
  if (!button) return
  closeMoodMenu()
  const taskId = button.dataset.id
  const current = svcTimers.loadInProgressTasks().find(t => t.id === taskId)?.mood
  const updated = svcTimers.setInProgressTaskMood(taskId, current === key ? null : key)
  if (updated) updateMoodButton(button, updated.mood)
}

function updateMoodButton(button, mood) {
  if (button.dataset.mood === (mood || '')) return
  const meta = svcMetadata.MOOD_META[mood]
  const title = meta ? `心情：${meta.label}（点击更换或取消）` : '选择心情'
  button.dataset.mood = mood || ''
  button.title = title
  button.setAttribute('aria-label', title)
  button.classList.toggle('has-mood', !!meta)
  svcDom.setHTML(button, meta ? svcDom.moodIcon(mood, 20) : html`心情`)
  if (button === moodAnchor) syncMoodOptions()
}

function renderSegments(segments, now) {
  const list = $('.ip-segments', detailBody)
  list.hidden = !segments.length
  svcDom.setHTML(list, html`${segments.map((segment, index) => {
    const start = segment.startHm || nowHm(new Date(segment.startAt))
    const end = segment.endHm || (segment.endAt ? nowHm(new Date(segment.endAt)) : '进行中')
    return html`
      <li>
        <span class="ip-segment-number">${svcDates.pad2(index + 1)}</span>
        <span class="ip-segment-period">${start} – ${end}</span>
        <span class="ip-segment-duration">${timerText(calcSegmentHours(segment, now))}</span>
      </li>`
  })}`)
}

function renderActiveTask(task) {
  return html`
    <article class="ip-card ip-active-card" data-ip-card-id="${task.id}">
      <button type="button" class="ip-task-chip" data-ip-action="open-task-detail" data-id="${task.id}"
        aria-haspopup="dialog" aria-controls="ip-task-detail-modal">
        <span class="ip-task-dot" aria-hidden="true"></span>
        <span class="ip-card-title"></span>
      </button>
    </article>`
}

function activeCategory(task) {
  const category = task.tags.map(tag => svcTagRepository.tagStore.resolve(tag)).find(Boolean) || task.category
  return svcScheduleMetadata.categoryMeta(category)
}

function updateActiveTask(row, task) {
  const running = task.status === 'running'
  row.classList.toggle('is-paused', !running)
  row.style.setProperty('--ip-color', activeCategory(task).color)
  $('.ip-task-dot', row).classList.toggle('is-running', running)
  const button = $('.ip-task-chip', row)
  if (button.title === task.title) return
  button.title = task.title
  button.setAttribute('aria-label', '查看计时详情：' + task.title)
  $('.ip-card-title', row).textContent = task.title
}

function renderHistoryRow(task) {
  return html`
    <article class="ip-card is-completed" data-ip-card-id="${task.id}">
      <span class="ip-task-dot" aria-hidden="true"></span>
      <button type="button" class="ip-card-title" data-ip-action="edit-history" data-id="${task.id}"
        title="任务详情" aria-haspopup="dialog" aria-controls="ip-add-modal"></button>
      <button type="button" class="ip-timer-digits" data-ip-action="edit" data-id="${task.id}"
        title="调整时长" aria-haspopup="dialog" aria-controls="ip-settle-modal"></button>
      <button type="button" class="btn ip-btn ip-btn-mood" data-variant="outline"
        data-ip-action="mood-toggle" data-id="${task.id}" aria-controls="ip-mood-menu" aria-expanded="false"></button>
    </article>`
}

function updateHistoryRow(row, task) {
  const duration = fmtH(task.finalHours ?? calcSegmentsTotalHours(task.segments))
  row.style.setProperty('--ip-color', svcScheduleMetadata.categoryMeta(task.category).color)
  const button = $('.ip-timer-digits', row)
  const label = `调整时长：${task.title}，${duration}`
  if (button.getAttribute('aria-label') !== label) {
    button.setAttribute('aria-label', label)
    $('.ip-card-title', row).textContent = task.title
    button.textContent = duration
  }
  updateMoodButton($('.ip-btn-mood', row), task.mood)
}

function openTaskDetail(id) {
  const task = svcTimers.loadInProgressTasks().find(t => t.id === id && (t.status === 'running' || t.status === 'paused'))
  if (!task) return
  detailTaskId = id
  renderTaskDetailModal()
  svcUi.openDialog(detailDlg, { focus: $('#ip-task-detail-close') })
}

function renderTaskDetailModal() {
  const task = detailTaskId
    ? svcTimers.loadInProgressTasks().find(t => t.id === detailTaskId && (t.status === 'running' || t.status === 'paused'))
    : null
  if (!task) {
    detailTaskId = null
    if (detailDlg.open) svcUi.closeDialog(detailDlg)
    return
  }

  const isRunning = task.status === 'running'
  const now = Date.now()
  const totalH = calcSegmentsTotalHours(task.segments, now)
  const toggle = isRunning ? 'pause' : 'resume'
  const abandonLabel = `放弃「${task.title}」`

  $('.ip-task-detail', detailBody).style.setProperty('--ip-color', activeCategory(task).color)
  $('.ip-task-dot', detailBody).classList.toggle('is-running', isRunning)
  $('.ip-card-title', detailBody).textContent = task.title
  const timer = $('.ip-timer-digits', detailBody)
  timer.dataset.ipTimer = task.id
  timer.textContent = timerText(totalH)
  svcDom.setHTML($('.ip-actions', detailBody), html`
    <button type="button" class="modal-btn btn ip-btn-abandon" data-variant="destructive" data-ip-action="abandon"
      data-id="${task.id}" title="${abandonLabel}" aria-label="${abandonLabel}">放弃</button>
    <button type="button" class="modal-btn modal-btn-cancel btn ip-btn-${toggle}" data-variant="outline"
      data-ip-action="${toggle}" data-id="${task.id}">${isRunning ? '暂停' : '继续'}</button>
    <button type="button" class="modal-btn modal-btn-save btn ip-btn-finish" data-variant="primary"
      data-ip-action="finish" data-id="${task.id}">结束</button>`)
  renderSegments(task.segments, now)
}

// ── 计时任务表单与时长调整 ──────────────────────────
const addDlg = $('#ip-add-modal')
const addFields = {
  modalTitle: $('#ip-add-modal-title'),
  title:      $('#ip-task-title'),
  tags:       $('#ip-task-tags'),
  search:     $('#ip-tag-search'),
  swatches:   $('#ip-color-swatches'),
  sugs:       $('#ip-tag-suggestions'),
  error:      $('#ip-tag-error'),
  saveBtn:    $('#ip-add-save'),
  sourceBtn:  $('#ip-add-source'),
  deleteBtn:  $('#ip-settle-delete'),
}
const settleDlg = $('#ip-settle-modal')
const settleFields = {
  total:    $('#ip-settle-total'),
  segments: $('#ip-settle-segments'),
}
let currentTagsForCat = []
let editor = null

const selectedCategory = () => svcScheduleMetadata.categoryMeta(svcWidgets.getSwatchCategory(addFields.swatches))

function updateCategoryTags() {
  const category = selectedCategory()
  currentTagsForCat = svcScheduleTags.getCategoryTags(category.key)
  renderTagSuggestions()
}

function renderTagSuggestions() {
  const query = addFields.search.value.trim().toLowerCase()
  const filtered = currentTagsForCat.filter(tag =>
    !query || tag.toLowerCase().includes(query) || getPinyinInitials(tag).includes(query))

  if (filtered.length === 0) {
    svcDom.setHTML(addFields.sugs, query ? html`<span class="tb-tag-empty">没有匹配的标签，点「+」添加</span>` : html``)
    return
  }
  const category = selectedCategory()
  svcDom.setHTML(addFields.sugs, html`${filtered.map(name => {
    const ref = svcTagRepository.tagStore.reference(name, category.key)
    return html`<button type="button" class="tb-tag-chip" data-tag="${ref}" aria-pressed="${String(editor.tags.has(ref))}">${name}</button>`
  })}`)
  addFields.sugs.style.setProperty('--chip-color', category.color)
}

function renderLinkedTags() {
  for (const chip of addFields.sugs.querySelectorAll('[data-tag]')) {
    chip.setAttribute('aria-pressed', String(editor.tags.has(chip.dataset.tag)))
  }
  svcDom.setHTML(addFields.tags, editor.tags.size ? html`${[...editor.tags].map(tag => {
    const key = svcTagRepository.tagStore.resolve(tag) || editor.task?.category
    const category = svcScheduleMetadata.categoryMeta(key)
    const name = svcMetadata.tagName(tag)
    return html`<button type="button" class="tb-tag-chip" data-remove-tag="${tag}"
      style="--chip-color:${category.color}" title="${category.label}" aria-label="取消关联 ${category.label} ${name}">${name}</button>`
  })}` : html`<span class="tb-tag-empty">无</span>`)
}

function showTagError() {
  addFields.error.classList.add('is-visible')
  setTimeout(() => addFields.error.classList.remove('is-visible'), 1500)
}

function openTimerEditor(dialog, taskId, type) {
  const isSource = type === 'source'
  const { base, items } = svcTimers.loadTimerEditor(type)
  const task = type ? items.find(t => t.id === taskId && (isSource || t.status === 'completed')) : null
  if (type && !task) return

  editor = { base, task, dialog, isSource, tags: new Set(task?.tags) }
  if (dialog === settleDlg) prepareDuration(task)
  else prepareTaskForm(task)
  dialog.firstElementChild.scrollTop = 0
  svcUi.openDialog(dialog)
}

function prepareTaskForm(task) {
  addFields.sourceBtn.hidden = !!task
  addFields.deleteBtn.hidden = !task
  addFields.deleteBtn.setAttribute('aria-label', editor.isSource ? '删除计时源' : '删除历史任务')
  if (editor.isSource) {
    addFields.modalTitle.textContent = '编辑计时源'
    addFields.saveBtn.textContent = '保存'
  } else if (task) {
    addFields.modalTitle.textContent = '任务详情'
    addFields.saveBtn.textContent = '计入量化'
  } else {
    addFields.modalTitle.textContent = '添加进行中任务'
    addFields.saveBtn.textContent = '开始计时'
  }
  addFields.title.value = task?.title ?? ''
  addFields.search.value = ''
  addFields.error.classList.remove('is-visible')
  svcWidgets.renderCategorySwatches(addFields.swatches, task?.category)
  updateCategoryTags()
  renderLinkedTags()
}

function readTaskFields() {
  const title = addFields.title.value.trim()
  if (!title) { svcUi.showToast('请输入任务名称'); return null }
  return {
    title,
    category: selectedCategory().key,
    tags: [...editor.tags],
  }
}

async function addSourceFromModal() {
  const session = editor
  if (session?.dialog !== addDlg || session.task || addFields.sourceBtn.disabled) return
  const payload = readTaskFields()
  if (!payload) return
  addFields.sourceBtn.disabled = true
  const accepted = svcTimers.addTimerSource(payload)
  const saved = await svcStorage.showSavedToast('已添加为源')
  addFields.sourceBtn.disabled = false
  if (!accepted || !saved) return
  if (editor === session && addDlg.open && payload.title === addFields.title.value.trim() &&
      payload.category === selectedCategory().key && payload.tags.length === session.tags.size &&
      payload.tags.every(tag => session.tags.has(tag))) {
    svcUi.closeDialog(addDlg)
  }
  renderInProgress()
}

function saveTaskFromModal() {
  if (editor?.dialog !== addDlg) return
  const payload = readTaskFields()
  if (!payload) return
  const { task, base } = editor
  if (editor.isSource) {
    if (svcTimers.updateTimerSource(task.id, payload, { base })) finishTimerEdit('已更新计时源')
    else svcUi.showToast('无法保存计时源，请检查同分类是否已有同名计时源')
    return
  }
  if (task) {
    const updated = svcTimers.updateInProgressTask(task.id, payload, { base })
    if (updated) finishTimerEdit('已更新任务信息')
    return
  }
  svcTimers.startInProgressTask(payload)
  svcUi.closeDialog(addDlg)
  refresh('已开始计时')
}

svcWidgets.bindCategorySwatches(addFields.swatches, updateCategoryTags)
addFields.sugs.addEventListener('click', e => {
  const chip = e.target.closest('.tb-tag-chip')
  if (!chip || editor?.dialog !== addDlg) return
  const tag = chip.dataset.tag
  if (editor.tags.has(tag)) editor.tags.delete(tag)
  else editor.tags.add(tag)
  renderLinkedTags()
})
addFields.tags.addEventListener('click', e => {
  const chip = e.target.closest('[data-remove-tag]')
  if (!chip || editor?.dialog !== addDlg) return
  editor.tags.delete(chip.dataset.removeTag)
  renderLinkedTags()
})
addFields.search.addEventListener('input', () => {
  addFields.error.classList.remove('is-visible')
  renderTagSuggestions()
})
$('#ip-tag-add-btn').addEventListener('click', () => {
  if (editor?.dialog !== addDlg) return
  const val = addFields.search.value.trim()
  if (!val) { showTagError(); return }
  const category = selectedCategory().key
  if (!svcScheduleTags.registerNewTag(val, category)) return
  editor.tags.add(svcTagRepository.tagStore.reference(val, category))
  addFields.search.value = ''
  updateCategoryTags()
  renderLinkedTags()
})
$('#ip-add-cancel').addEventListener('click', () => svcUi.closeDialog(addDlg))
addFields.sourceBtn.addEventListener('click', addSourceFromModal)
addFields.saveBtn.addEventListener('click', saveTaskFromModal)
addFields.deleteBtn.addEventListener('click', deleteFromEditor)

function deleteFromEditor() {
  if (editor?.dialog !== addDlg) return
  const { task, base } = editor
  if (editor.isSource) {
    if (!confirm(`确定删除计时源「${task.title}」？已有计时任务和量化记录会保留。`)) return
    if (svcTimers.deleteTimerSource(task.id, { base })) finishTimerEdit('已删除计时源')
    return
  }
  if (task?.status !== 'completed') return
  if (!confirm(`确定删除「${task.title}」及其关联的量化记录？`)) return
  if (svcTimers.deleteInProgressTask(task.id, { base })) {
    finishTimerEdit('已删除记录')
  }
}

// ── 历史任务时长调整 ───────────────────────────────────
function prepareDuration(task) {
  const now = Date.now()
  const curHm = nowHm(new Date(now))
  const segments = task.segments.map(s => {
    const segment = { ...s, startHm: s.startHm || curHm, endHm: s.endHm || curHm }
    const bounds = svcDates.timerSegmentBounds(segment, task.date)
    return {
      ...segment,
      date: bounds ? svcDates.dateKey(new Date(bounds.startAt)) : task.date,
      endDate: bounds ? svcDates.dateKey(svcDates.addDays(new Date(bounds.endAt), segment.endHm === '24:00' ? -1 : 0)) : task.date,
    }
  })
  if (segments.length === 0) segments.push({ date: task.date, endDate: task.date,
    startHm: curHm, endHm: curHm, manualEdited: true })

  editor.segments = segments
  setTotalHours(task.finalHours ?? calcSegmentsTotalHours(segments, now))
  renderSettleSegments()
  settleFields.segments.scrollTop = 0
}

function setTotalHours(hours) {
  editor.totalHours = Number(hours)
  // 仅显示时将不足 1 分钟的有效计时按 1 分钟处理。
  settleFields.total.textContent = fmtDuration(hours > 0 && hours < 1 / 60 ? 1 / 60 : hours)
}

settleFields.total.addEventListener('click', () => {
  const session = editor
  if (session?.dialog !== settleDlg) return
  // 旧记录可能超过一天，只有确认滚轮选择才会替换原时长。
  const initial = session.totalHours >= 23 + 59 / 60 ? '23:59' : settleFields.total.textContent
  svcWheelPicker.pickClock(initial, {
    title: '总时长',
    onPick: clock => {
      if (editor === session) setTotalHours(svcDates.clockToHours(clock))
    },
  })
})

function renderSettleSegments() {
  const segs = editor.segments
  svcDom.setHTML(settleFields.segments, html`${segs.map((seg, idx) => html`
    <div class="ip-settle-seg-row">
      <span class="ip-settle-seg-label" title="${seg.date} 至 ${seg.endDate}">第 ${idx + 1} 段</span>
      <input type="text" class="ip-settle-time-input" data-seg-field="startHm" data-seg-idx="${idx}" value="${seg.startHm}"
        readonly aria-label="第 ${idx + 1} 段开始时间" title="点击修改开始时间" />
      <span class="ip-settle-seg-sep" aria-hidden="true">—</span>
      <input type="text" class="ip-settle-time-input" data-seg-field="endHm" data-seg-idx="${idx}" value="${seg.endHm}"
        readonly aria-label="第 ${idx + 1} 段结束时间" title="点击修改结束时间" />
      <span class="ip-settle-seg-dur">${fmtH(calcSegmentHours(seg))}</span>
      ${segs.length > 1 ? html`<button type="button" class="ip-settle-seg-del" data-seg-del="${idx}"
        title="删除此时间段" aria-label="删除第 ${idx + 1} 段">×</button>` : ''}
    </div>`)}`)
}

function updateSegments() {
  renderSettleSegments()
  setTotalHours(calcSegmentsTotalHours(editor.segments))
}

async function finishTimerEdit(message) {
  const session = editor
  if (svcStorage.store.mode === 'indexeddb') {
    const controls = [...session.dialog.querySelectorAll('button:enabled, input:enabled')]
    controls.forEach(control => { control.disabled = true })
    try {
      await svcStorage.store.flush()
    } catch {
      return
    } finally {
      controls.forEach(control => { control.disabled = false })
    }
  }
  if (editor === session) svcUi.closeDialog(session.dialog)
  refresh(message)
}

function saveSettleModal() {
  if (editor?.dialog !== settleDlg) return
  const finalHours = editor.totalHours
  if (!Number.isFinite(finalHours) || finalHours > svcMetadata.MAX_TIMER_HOURS) { svcUi.showToast('请输入有效累计时长，单项最多 366 天'); return }
  const updated = svcTimers.settleInProgressTask(editor.task.id, {
    segments: editor.segments,
    finalHours,
  }, { base: editor.base })
  if (!updated) return
  finishTimerEdit(updated.tags.length > 0
    ? `已更新量化时间 (${fmtH(updated.finalHours)})`
    : `已更新本地计时 (${fmtH(updated.finalHours)})`)
}

for (const dialog of [addDlg, settleDlg]) {
  svcUi.bindDialog(dialog, { onClose: () => {
    if (!dialog.open && editor?.dialog === dialog) editor = null
  } })
}

settleFields.segments.addEventListener('click', e => {
  if (editor?.dialog !== settleDlg) return
  const delBtn = e.target.closest('[data-seg-del]')
  if (delBtn) {
    if (editor.segments.length > 1) {
      editor.segments.splice(Number(delBtn.dataset.segDel), 1)
      updateSegments()
    }
    return
  }
  const timeInp = e.target.closest('.ip-settle-time-input')
  if (!timeInp) return
  const idx = Number(timeInp.dataset.segIdx)
  const field = timeInp.dataset.segField
  const session = editor
  const seg = session.segments[idx]
  if (!seg) return
  svcWheelPicker.pickClock(seg[field], {
    title: `第 ${idx + 1} 段 · ${field === 'startHm' ? '开始时间' : '结束时间'}`,
    onPick: (clock) => {
      if (editor !== session) return
      seg[field] = clock
      seg.manualEdited = true
      updateSegments()
    },
  })
})

$('#ip-settle-add-seg').addEventListener('click', () => {
  if (editor?.dialog !== settleDlg) return
  const now = Date.now()
  const curHm = nowHm(new Date(now))
  const date = svcDates.dateKey(new Date(now))
  editor.segments.push({ date, endDate: date, startHm: curHm, endHm: curHm, manualEdited: true })
  updateSegments()
  settleFields.segments.scrollTop = settleFields.segments.scrollHeight
})

$('#ip-settle-cancel').addEventListener('click', () => svcUi.closeDialog(settleDlg))
$('#ip-settle-save').addEventListener('click', saveSettleModal)

// ── 暴露接口 ──────────────────────────────────────────
svcTimerView.renderInProgress  = renderInProgress
svcTimerView.resetHistory = () => {
  showSources(false)
  svcUi.closeDialog(editor?.dialog)
  svcUi.closeDialog(historyDlg)
  syncTickTimer(false)
}
