import { scheduleMetadata } from './shared.js'
import { timeblocks } from './timeblock-service.js'
import { widgets } from './widgets.js'
import { dates } from '../../common/js/date-utils.js'
import { dom } from '../../common/js/dom.js'

const { html } = dom
const weekdays = [...dates.WEEK_DAYS.slice(1), dates.WEEK_DAYS[0]]

function monthMarkup(year, month, selected, today, yearly) {
  const start = new Date(year, month, 1)
  const end = new Date(year, month + 1, 0)
  const leading = (start.getDay() + 6) % 7
  const trailing = (7 - (leading + end.getDate()) % 7) % 7
  const blank = html`<span class="tb-month-blank" aria-hidden="true"></span>`
  return html`<section class="tb-month" aria-label="${year}年${month + 1}月">
    ${yearly ? html`<h2 class="tb-month-title">${month + 1}月</h2>` : ''}
    <div class="tb-month-grid">
      ${weekdays.map(day => html`<span class="tb-month-weekday" aria-hidden="true">${day}</span>`)}
      ${Array(leading).fill(blank)}
      ${dates.getDaysInRange(start, end).map(day => {
        const key = dates.dateKey(day)
        return html`<button type="button" class="btn tb-calendar-date" data-variant="ghost" data-calendar-date="${key}"
          aria-label="${dates.formatDateCN(day)}" aria-pressed="${String(key === selected)}" aria-controls="tb-day-agenda"
          tabindex="${key === selected ? 0 : -1}" ${key === today ? html`aria-current="date"` : ''}>
          <span>${day.getDate()}</span>
          <span class="tb-calendar-dot" aria-hidden="true"></span>
        </button>`
      })}
      ${Array(trailing).fill(blank)}
    </div>
  </section>`
}

export function refreshCalendarMarks(calendar, changedDates) {
  const buttons = [...calendar.querySelectorAll('[data-calendar-date]')]
    .filter(button => !changedDates || changedDates.has(button.dataset.calendarDate))
  if (buttons.length === 0) return
  const marked = timeblocks.loadBlockDates(buttons.map(button => button.dataset.calendarDate))
  for (const button of buttons) {
    const hasBlocks = marked.has(button.dataset.calendarDate)
    button.classList.toggle('has-blocks', hasBlocks)
    if (hasBlocks) button.setAttribute('aria-description', '有安排')
    else button.removeAttribute('aria-description')
  }
}

export function renderCalendarDates(calendar, mode, selectedDate) {
  const selected = dates.dateKey(selectedDate)
  const today = dates.today()
  const year = selectedDate.getFullYear()
  const yearly = mode === 'year'
  const months = yearly ? Array.from({ length: 12 }, (_, month) => month) : [selectedDate.getMonth()]
  dom.setHTML(calendar, html`${months.map(month => monthMarkup(year, month, selected, today, yearly))}`)
  refreshCalendarMarks(calendar)
}

export function selectCalendarDate(calendar, button) {
  const previous = calendar.querySelector('[aria-pressed="true"]')
  previous?.setAttribute('aria-pressed', 'false')
  button.setAttribute('aria-pressed', 'true')
  setCalendarTabStop(calendar, button)
}

export function setCalendarTabStop(calendar, button) {
  const stop = calendar.querySelector('[data-calendar-date][tabindex="0"]')
  if (stop) stop.tabIndex = -1
  button.tabIndex = 0
}

/** 窄屏清单先随手指抬高，抵达工作区顶部后才滚动剩余安排。 */
export function bindAgendaDrawer(agenda) {
  const grip = agenda.querySelector('.tb-agenda-grip')
  const body = agenda.querySelector('.tb-agenda-body')
  const workspace = agenda.closest('.workspace-main')
  let previewHeight = 0
  let drag = null
  const expanded = () => grip.getAttribute('aria-expanded') === 'true'

  function reset() {
    previewHeight = 0
    body.scrollTop = 0
    agenda.style.removeProperty('--agenda-height')
    grip.setAttribute('aria-expanded', 'false')
  }

  function resize(height) {
    if (!previewHeight) previewHeight = agenda.offsetHeight
    if (height <= previewHeight) return reset()
    const limit = workspace.clientHeight
    if (height < limit && expanded()) body.scrollTop = 0
    agenda.style.setProperty('--agenda-height', `${Math.min(height, limit)}px`)
    grip.setAttribute('aria-expanded', String(height >= limit))
  }

  grip.addEventListener('click', () => {
    if (expanded()) reset()
    else resize(workspace.clientHeight)
  })
  agenda.addEventListener('pointerdown', e => {
    if (!grip.offsetHeight || !e.isPrimary || e.button !== 0 || e.target.closest('#tb-close-agenda')) return
    const fromBody = body.contains(e.target)
    if (fromBody && expanded()) return
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, height: agenda.offsetHeight, fromBody, active: false }
  })
  // 在首次触摸移动时阻止浏览器接管手势，展开后的列表仍使用原生滚动。
  agenda.addEventListener('touchmove', e => {
    if (drag && e.cancelable && e.touches.length === 1 && Math.abs(e.touches[0].clientY - drag.y) >= 8) e.preventDefault()
  }, { passive: false })
  window.addEventListener('pointermove', e => {
    if (drag?.id !== e.pointerId) return
    const distance = drag.y - e.clientY
    if (!drag.active) {
      const dx = Math.abs(e.clientX - drag.x)
      if (Math.max(dx, Math.abs(distance)) < 8) return
      if (dx > Math.abs(distance)) { drag = null; return }
      // 将松手事件交给抽屉，避免拖动结束时触发原来的安排按钮。
      agenda.setPointerCapture(e.pointerId)
      drag.active = true
    }
    const height = drag.height + distance
    resize(height)
    if (drag.fromBody && expanded()) body.scrollTop = height - workspace.clientHeight
  })
  const stop = e => { if (drag?.id === e.pointerId) drag = null }
  window.addEventListener('pointerup', stop)
  window.addEventListener('pointercancel', stop)
  window.addEventListener('resize', () => {
    drag = null
    if (previewHeight) reset()
  })

  // 窄窗口用滚轮时也先展开清单，之后交给浏览器原生滚动。
  body.addEventListener('wheel', e => {
    if (!grip.offsetHeight || expanded() || e.ctrlKey || e.deltaY <= 0 || body.scrollHeight <= body.clientHeight) return
    e.preventDefault()
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? body.clientHeight : 1
    const height = agenda.offsetHeight + e.deltaY * unit
    resize(height)
    if (expanded()) body.scrollTop = height - workspace.clientHeight
  }, { passive: false })
  body.addEventListener('focusin', e => {
    if (!grip.offsetHeight || expanded() || e.target.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom) return
    resize(workspace.clientHeight)
    e.target.scrollIntoView({ block: 'nearest' })
  })
  return reset
}

export function bindAgendaNotes(container, tipEl) {
  return widgets.bindLongPressTip(container, {
    tipEl,
    itemSelector: '[data-agenda-block]',
    preventContextOnItem: true,
    getText: row => {
      const label = row.querySelector('.tb-agenda-label').textContent
      const notes = row.dataset.blockNotes
      return notes ? `${label}\n${notes}` : label
    },
  })
}

export function renderAgendaList(body, dateKey, { fallback, emptyText = '这一天还没有安排' } = {}) {
  const focusId = body.contains(document.activeElement) ? document.activeElement.dataset.agendaBlock : null
  const today = dateKey === dates.today()
  const blocks = timeblocks.loadBlocks(dateKey)
    .sort((a, b) => a.startH - b.startH || b.durationH - a.durationH)
  dom.setHTML(body, blocks.length ? html`<ul class="tb-agenda-list">
    ${blocks.map(block => {
      const end = Math.round((block.startH + block.durationH) * 60) / 60
      const endTime = end > 24 ? `次日 ${dates.fmtClock(end - 24)}` : dates.fmtClock(end)
      const description = [block.missed ? '遗漏' : '', block.notes].filter(Boolean).join('，')
      const content = html`
        <span class="tb-agenda-dot" aria-hidden="true" style="--agenda-color:${scheduleMetadata.categoryMeta(block.category).color}"></span>
        <span class="tb-agenda-entry">
          <span class="tb-agenda-time">${dates.fmtClock(block.startH)}–${endTime}</span>
          <span class="tb-agenda-label">${block.label}</span>
        </span>`
      return html`<li>
        <button type="button" class="tb-agenda-item btn${today ? ' is-today' : ''}${block.missed ? ' is-missed' : ''}" data-variant="ghost"
          ${description ? html`aria-description="${description}"` : ''}
          data-agenda-block="${block.id}" data-agenda-date="${dateKey}" data-block-notes="${block.notes}"
          aria-haspopup="dialog" aria-controls="tb-modal">${content}</button>
      </li>`
    })}
  </ul>` : emptyText ? html`<p class="tb-agenda-empty">${emptyText}</p>` : html``)
  if (focusId) {
    const target = body.querySelector(`[data-agenda-block="${CSS.escape(focusId)}"]`) || fallback
    target?.focus({ preventScroll: true })
  }
  return blocks.length
}

export function renderDayAgenda(agenda, date) {
  const title = agenda.querySelector('h2')
  title.textContent = dates.formatDateCN(date)
  renderAgendaList(agenda.querySelector('.tb-agenda-body'), dates.dateKey(date))
}
