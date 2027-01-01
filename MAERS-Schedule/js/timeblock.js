import {
  bindAgendaDrawer, renderAgendaList, refreshCalendarMarks, renderCalendarDates,
  renderDayAgenda, selectCalendarDate, setCalendarTabStop,
} from './calendar-overview.js'
import { timeblocks as svcTimeblocks } from './timeblock-service.js'
import { calendarPicker as svcCalendarPicker } from '../../common/js/calendar-picker.js'
import { dates as svcDates } from '../../common/js/date-utils.js'
import { dom as svcDom } from '../../common/js/dom.js'

const svcTimeblockView = {}
export const timeblockView = svcTimeblockView

/**
 * MAERS Schedule — 周、月、年规划表与模板视图。
 */
const html = svcDom.html

const MODES = { week: '周', month: '月', year: '年', template: '模板' }

const templateColumn = html`
  <section class="tb-day-col tb-ideal-col" data-date="ideal" aria-label="模板安排">
    <div class="tb-header-cell">
      <button type="button" id="tb-manage-templates" class="btn tb-ideal-title" data-variant="ghost" aria-haspopup="dialog" aria-controls="tb-templates-modal"></button>
      <button type="button" id="tb-add-template-block" class="btn" data-variant="ghost" aria-label="添加模板安排" aria-haspopup="dialog" aria-controls="tb-modal" hidden>添加安排</button>
    </div>
    <div class="tb-day-body" data-date="ideal"></div>
  </section>`

let mode = 'week'
let selectedDate = null
let viewStartDate = null
let dateChanged = false

const slashDate = (d) => svcDates.dateKey(d).replace(/-/g, '/')
const showsCalendar = () => mode === 'month' || mode === 'year'

function includeSelectedDateInWeek() {
  if (!viewStartDate || selectedDate < viewStartDate || selectedDate > svcDates.addDays(viewStartDate, 6)) {
    viewStartDate = svcDates.addDays(selectedDate, -3)
  }
}

function renderColumn(body) {
  renderAgendaList(body, body.dataset.date, { emptyText: '没有安排' })
}

function refreshWeekMarks(container) {
  const buttons = [...container.querySelectorAll('[data-week-date]')]
  const marked = svcTimeblocks.loadBlockDates(buttons.map(button => button.dataset.weekDate))
  buttons.forEach(button => {
    const hasBlocks = marked.has(button.dataset.weekDate)
    button.classList.toggle('has-blocks', hasBlocks)
    if (hasBlocks) button.setAttribute('aria-description', '有安排')
    else button.removeAttribute('aria-description')
  })
}

/** 数据更新时保留当前浏览位置。 */
function refreshBlocks(container) {
  if (showsCalendar()) {
    refreshCalendarMarks(container.querySelector('#tb-calendar-dates'))
    renderDayAgenda(container.querySelector('#tb-day-agenda'), selectedDate)
    return
  }

  container.querySelectorAll('.tb-day-body[data-date]').forEach(renderColumn)
  if (mode === 'week') refreshWeekMarks(container)
  else syncTemplate(container)
}

function syncTemplate(container) {
  const active = svcTimeblocks.loadActiveTemplate()
  const title = container.querySelector('.tb-ideal-title')
  title.textContent = active?.name || '创建模板'
  title.title = active ? '管理模板，' + active.name : '创建模板'
  title.setAttribute('aria-label', title.title)
  container.querySelector('#tb-add-template-block').hidden = !active
}

function renderWeek(container, preserveHorizontal) {
  includeSelectedDateInWeek()
  const days = svcDates.getDaysInRange(viewStartDate, svcDates.addDays(viewStartDate, 6))
  const today = svcDates.today()
  const selected = svcDates.dateKey(selectedDate)
  const wrapper = container.querySelector('#tb-wrapper')
  const savedLeft = wrapper.scrollLeft

  // 窄屏以本周日期栏选择当天的安排，桌面仍保留完整的七列浏览。
  svcDom.setHTML(container.querySelector('#tb-week-strip'), html`${days.map(day => {
    const key = svcDates.dateKey(day)
    return html`<button type="button" class="btn tb-week-date" data-variant="ghost" data-week-date="${key}"
      aria-label="${svcDates.formatDateCN(day)}" aria-pressed="false" ${key === today ? html`aria-current="date"` : ''}>
      <span class="tb-week-weekday">${svcDates.WEEK_DAYS[day.getDay()]}</span>
      <span class="tb-week-number">${day.getDate()}</span>
      <span class="tb-calendar-dot" aria-hidden="true"></span>
    </button>`
  })}`)

  svcDom.setHTML(wrapper, html`
    ${days.map(day => {
      const key = svcDates.dateKey(day)
      const caption = svcDates.formatDateCN(day)
      return html`
        <section class="tb-day-col${key === today ? ' today' : ''}" data-date="${key}" aria-label="${caption}">
          <button type="button" class="tb-header-cell tb-grid-day" data-grid-date="${key}"
            aria-label="${caption}" aria-pressed="false" ${key === today ? html`aria-current="date"` : ''}>
            <span class="tb-day-name">周${svcDates.WEEK_DAYS[day.getDay()]}</span>
            <span class="tb-day-date">${day.getDate()}</span>
          </button>
          <div class="tb-day-body" data-date="${key}"></div>
        </section>`
    })}`)
  const col = selectColumn(container, selected)
  refreshBlocks(container)
  wrapper.scrollTop = 0
  wrapper.scrollLeft = preserveHorizontal ? savedLeft : col.offsetLeft - (wrapper.clientWidth - col.offsetWidth) / 2
}

function syncToolbarState(container) {
  container.querySelectorAll('[data-calendar-mode-button]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.calendarModeButton === mode))
  })
  const template = mode === 'template'
  container.querySelector('.tb-nav-top').hidden = template
  container.querySelector('#tb-add').hidden = template
  if (template) return

  const week = mode === 'week'
  const start = container.querySelector('#tb-start-date')
  const caption = `${selectedDate.getFullYear()}年${mode === 'month' ? `${selectedDate.getMonth() + 1}月` : ''}`
  const shortDate = date => `${date.getMonth() + 1}/${date.getDate()}`
  const startLabel = week ? slashDate(viewStartDate) : caption
  svcDom.setHTML(start, html`<span class="tb-date-full">${startLabel}</span><span class="tb-date-compact" aria-hidden="true">${week ? shortDate(viewStartDate) : caption}</span>`)
  start.setAttribute('aria-label', `${week ? '选择开始日期' : '选择日期'}，${startLabel}`)
  start.title = week ? '选择开始日期' : '选择日期'
  const end = container.querySelector('#tb-end-date')
  end.hidden = !week
  if (week) {
    const endDate = svcDates.addDays(viewStartDate, 6)
    const endLabel = slashDate(endDate)
    svcDom.setHTML(end, html`<span class="tb-date-full">${endLabel}</span><span class="tb-date-compact" aria-hidden="true">${shortDate(endDate)}</span>`)
    end.setAttribute('aria-label', `选择结束日期，${endLabel}`)
  }
  container.querySelector('.tb-date-sep').hidden = !week

  const unit = MODES[mode]
  container.querySelector('#tb-prev').setAttribute('aria-label', `上一${unit}`)
  container.querySelector('#tb-next').setAttribute('aria-label', `下一${unit}`)
}

function renderCalendar(container, { preserveHorizontal = false } = {}) {
  container.dataset.calendarMode = mode
  const wrapper = container.querySelector('#tb-wrapper')
  wrapper.hidden = showsCalendar()
  container.querySelector('#tb-week-strip').hidden = mode !== 'week'
  container.querySelector('.tb-calendar-overview').hidden = !wrapper.hidden

  if (mode === 'week') renderWeek(container, preserveHorizontal)
  else if (mode === 'template') {
    svcDom.setHTML(wrapper, templateColumn)
    refreshBlocks(container)
  } else {
    const calendar = container.querySelector('#tb-calendar-dates')
    renderCalendarDates(calendar, mode, selectedDate)
    renderDayAgenda(container.querySelector('#tb-day-agenda'), selectedDate)
    if (mode === 'year') {
      calendar.querySelector('[data-calendar-date][aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest' })
    }
  }
  syncToolbarState(container)
}

function shiftDate(date, months) {
  const shifted = new Date(date.getFullYear(), date.getMonth() + months, 1)
  const last = new Date(shifted.getFullYear(), shifted.getMonth() + 1, 0).getDate()
  shifted.setDate(Math.min(date.getDate(), last))
  return shifted
}

function shiftPeriod(container, direction) {
  if (mode === 'week') {
    selectedDate = svcDates.addDays(selectedDate, direction * 7)
    viewStartDate = svcDates.addDays(viewStartDate, direction * 7)
  } else selectedDate = shiftDate(selectedDate, (mode === 'month' ? 1 : 12) * direction)
  renderCalendar(container, { preserveHorizontal: true })
}

function goToToday(container) {
  selectedDate = svcDates.parseDateKey(svcDates.today())
  viewStartDate = svcDates.addDays(selectedDate, -3)
  if (showsCalendar()) container.querySelector('.tb-calendar-overview').setAttribute('data-agenda-open', '')
  renderCalendar(container)
}

function selectColumn(container, key) {
  const column = container.querySelector(`.tb-day-col[data-date="${CSS.escape(key)}"]`)
  selectedDate = svcDates.parseDateKey(key)
  container.querySelector('.tb-grid-day[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false')
  container.querySelector('.tb-day-col.is-selected')?.classList.remove('is-selected')
  column.classList.add('is-selected')
  column.querySelector('.tb-grid-day').setAttribute('aria-pressed', 'true')
  container.querySelector('.tb-week-date[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false')
  container.querySelector(`[data-week-date="${CSS.escape(key)}"]`)?.setAttribute('aria-pressed', 'true')
  return column
}

function bindOverview(container) {
  const overview = container.querySelector('.tb-calendar-overview')
  const calendar = container.querySelector('#tb-calendar-dates')
  const agenda = container.querySelector('#tb-day-agenda')
  const resetDrawer = bindAgendaDrawer(agenda)

  calendar.addEventListener('click', event => {
    const button = event.target.closest('[data-calendar-date]')
    if (!button) return
    selectedDate = svcDates.parseDateKey(button.dataset.calendarDate)
    selectCalendarDate(calendar, button)
    overview.setAttribute('data-agenda-open', '')
    renderDayAgenda(agenda, selectedDate)
    resetDrawer()
  })
  calendar.addEventListener('keydown', event => {
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key]
    const current = event.target.closest('[data-calendar-date]')
    if (!delta || !current) return
    const target = svcDates.addDays(svcDates.parseDateKey(current.dataset.calendarDate), delta)
    const button = calendar.querySelector(`[data-calendar-date="${CSS.escape(svcDates.dateKey(target))}"]`)
    if (!button) return
    event.preventDefault()
    setCalendarTabStop(calendar, button)
    button.focus()
  })

  const closeAgenda = () => {
    overview.removeAttribute('data-agenda-open')
    resetDrawer()
    const selected = calendar.querySelector('[data-calendar-date][aria-pressed="true"]')
    if (selected) {
      setCalendarTabStop(calendar, selected)
      selected.focus({ preventScroll: true })
    }
  }
  overview.querySelector('.tb-agenda-backdrop').addEventListener('click', closeAgenda)
  agenda.querySelector('#tb-close-agenda').addEventListener('click', closeAgenda)
  agenda.addEventListener('keydown', event => {
    if (event.key === 'Escape' && overview.hasAttribute('data-agenda-open')) closeAgenda()
  })
}

function bindDayColumns(container) {
  container.querySelector('#tb-wrapper').addEventListener('click', event => {
    const date = event.target.closest('[data-grid-date]')
    if (date) selectColumn(container, date.dataset.gridDate)
  })
  container.querySelector('#tb-week-strip').addEventListener('click', event => {
    const button = event.target.closest('[data-week-date]')
    if (button) selectColumn(container, button.dataset.weekDate)
  })
}

function bindToolbar(container) {
  container.querySelector('#tb-prev').addEventListener('click', () => shiftPeriod(container, -1))
  container.querySelector('#tb-next').addEventListener('click', () => shiftPeriod(container, 1))
  container.querySelector('#tb-goto-today').addEventListener('click', () => goToToday(container))
  container.querySelector('.tb-calendar-modes').addEventListener('click', event => {
    const next = event.target.closest('[data-calendar-mode-button]')?.dataset.calendarModeButton
    if (!next || next === mode) return
    mode = next
    container.querySelector('.tb-calendar-overview').removeAttribute('data-agenda-open')
    renderCalendar(container)
  })

  const pager = container.querySelector('#tb-date-pager')
  const bindPicker = (button, weekOffset) => {
    button.addEventListener('click', () => {
      svcCalendarPicker.openCalendarPicker({
        date: mode === 'week' ? svcDates.addDays(viewStartDate, weekOffset) : selectedDate,
        anchorEl: pager,
        onSelect: picked => {
          if (!picked) return
          selectedDate = picked
          if (mode === 'week') viewStartDate = svcDates.addDays(picked, -weekOffset)
          if (showsCalendar()) container.querySelector('.tb-calendar-overview').setAttribute('data-agenda-open', '')
          renderCalendar(container)
        },
      })
    })
  }
  bindPicker(container.querySelector('#tb-start-date'), 0)
  bindPicker(container.querySelector('#tb-end-date'), 6)
}

function ensureTimeblockShell(container) {
  if (container.querySelector('#tb-nav')) return false
  selectedDate ??= svcDates.parseDateKey(svcDates.today())
  svcDom.setHTML(container, html`
    <div class="tb-nav" id="tb-nav">
      <div class="view-switch tb-calendar-modes" role="group" aria-label="规划表视图">
        ${Object.entries(MODES).map(([key, label]) =>
          html`<button type="button" class="btn tb-mode-btn" data-variant="ghost" data-calendar-mode-button="${key}" aria-label="${label}视图" aria-pressed="false">${label}</button>`)}
      </div>
      <div class="tb-nav-top">
        <div class="tb-date-pager" id="tb-date-pager">
          <button type="button" class="btn tb-nav-btn tb-arrow-btn" data-variant="ghost" data-size="icon" id="tb-prev"><svg class="ui-icon" aria-hidden="true"><use href="#qls-icon-chevron-left" /></svg></button>
          <div class="tb-week-label">
            <button type="button" id="tb-start-date" class="btn tb-date-input" data-variant="ghost" aria-haspopup="dialog"></button>
            <span class="tb-date-sep" aria-hidden="true">—</span>
            <button type="button" id="tb-end-date" class="btn tb-date-input" data-variant="ghost" title="选择结束日期" aria-haspopup="dialog"></button>
          </div>
          <button type="button" class="btn tb-nav-btn tb-arrow-btn" data-variant="ghost" data-size="icon" id="tb-next"><svg class="ui-icon" aria-hidden="true"><use href="#qls-icon-chevron-right" /></svg></button>
        </div>
        <button type="button" class="btn tb-nav-btn" data-variant="outline" id="tb-goto-today" aria-label="回到今天">今天</button>
      </div>
      <button type="button" class="btn tb-nav-btn tb-add" id="tb-add" data-variant="outline" aria-haspopup="dialog" aria-controls="tb-modal">添加安排</button>
    </div>
    <div class="tb-week-strip" id="tb-week-strip" role="group" aria-label="本周日期" hidden></div>
    <div class="tb-wrapper" id="tb-wrapper"></div>
    <div class="tb-calendar-overview" hidden>
      <div class="tb-calendar-dates" id="tb-calendar-dates"></div>
      <button type="button" class="tb-agenda-backdrop" tabindex="-1" aria-label="关闭当天安排"></button>
      <aside class="tb-day-agenda" id="tb-day-agenda" aria-labelledby="tb-agenda-title">
        <button type="button" class="tb-agenda-grip" aria-label="展开或缩小当天安排" aria-expanded="false" aria-controls="tb-agenda-body"></button>
        <div class="tb-agenda-heading">
          <h2 id="tb-agenda-title" tabindex="-1"></h2>
          <button type="button" class="btn tb-nav-btn" data-variant="ghost" data-size="icon" id="tb-close-agenda" aria-label="收起当天安排"><svg class="ui-icon" aria-hidden="true"><use href="#qls-icon-close" /></svg></button>
        </div>
        <div class="tb-agenda-body" id="tb-agenda-body"></div>
      </aside>
    </div>`)

  bindToolbar(container)
  bindDayColumns(container)
  bindOverview(container)
  return true
}

function renderTimeblock(container, options = {}) {
  if (!container) return
  const mounted = ensureTimeblockShell(container)
  if (options.scrollToToday) goToToday(container)
  else if (dateChanged) {
    if (showsCalendar()) container.querySelector('.tb-calendar-overview').setAttribute('data-agenda-open', '')
    renderCalendar(container)
  } else if (mounted) renderCalendar(container)
  else refreshBlocks(container)
  dateChanged = false
}

svcTimeblockView.renderTimeblock = renderTimeblock
svcTimeblockView.getSelectedDate = () => selectedDate ? svcDates.dateKey(selectedDate) : svcDates.today()
svcTimeblockView.setSelectedDate = dateKey => {
  const date = svcDates.parseDateKey(dateKey)
  if (!date || svcDates.dateKey(date) === svcTimeblockView.getSelectedDate()) return
  selectedDate = date
  dateChanged = true
}
