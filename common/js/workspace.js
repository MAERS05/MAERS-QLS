import { records } from '../../MAERS-QuantiLife/js/records.js'
import { quantiApp } from '../../MAERS-QuantiLife/js/app.js'
import { report } from '../../MAERS-QuantiLife/js/report.js'
import { scheduleApp } from '../../MAERS-Schedule/js/app.js'
import { bindAgendaNotes, renderAgendaList } from '../../MAERS-Schedule/js/calendar-overview.js'
import { timerView } from '../../MAERS-Schedule/js/in-progress.js'
import { bridgeUI } from './bridge-ui.js'
import { dates } from './date-utils.js'
import { dom } from './dom.js'
import { metadata } from './core.js'
import { storageState } from './idb-store.js'
import { storage } from './store.js'
import { ui } from './ui.js'

const { $, $$ } = dom
const main = $('#workspace-main')
const { hideTip: hideAgendaTip } = bindAgendaNotes(main, $('#tb-detail-tip'))
const pages = new Map([...$$('[data-app-view]')].map(page => [page.dataset.appView, page]))
const nav = $$('[data-app-link]')
const workspaceOrder = [...nav].map(link => link.dataset.appLink)
const startupSelect = $('#startup-page')
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
const foodEditor = $('#food-editor-dialog')
const overviewDate = $('#home-date')
const agenda = $('#home-agenda')
const emptyAgenda = $('#home-agenda-empty')
const agendaCount = $('#home-agenda-count')
const metricFields = [
  ['steps', $('#home-steps'), ' 步'],
  ['sleep', $('#home-sleep'), ' 小时'],
  ['water', $('#home-water'), ' mL'],
]
const numberFormat = new Intl.NumberFormat('zh-CN')
const scrollPositions = new Map()
let currentPage
let startupPage = 'home'
let pageAnimation

function renderOverview() {
  const today = dates.today()
  overviewDate.dateTime = today
  overviewDate.textContent = dates.formatDateCN(dates.parseDateKey(today))

  const count = renderAgendaList(agenda, today, { emptyText: '', fallback: $('#home-add-plan') })
  emptyAgenda.hidden = count > 0
  agenda.hidden = !count
  agendaCount.hidden = !count
  agendaCount.textContent = `${count} 项安排`
  bridgeUI.render()
  const day = records.loadDayData(today)
  for (const [key, target, unit] of metricFields) {
    const value = day?.basics[key]
    target.textContent = value > 0 ? numberFormat.format(value) + unit : '—'
  }
  timerView.renderInProgress()
}

function refreshCurrentPage() {
  if (!storageState.storageReady()) return
  if (currentPage === 'home') renderOverview()
  else if (currentPage === 'report') report.renderReport()
  else if (scheduleApp.hasView(currentPage)) scheduleApp.renderActiveView()
}

function isPage(name) {
  return workspaceOrder.includes(name)
}

function savedStartupPage() {
  const saved = storage.store.get(metadata.STARTUP_PAGE_KEY)
  return isPage(saved) ? saved : 'home'
}

for (const link of nav) {
  const option = document.createElement('option')
  option.value = link.dataset.appLink
  option.textContent = link.textContent.trim()
  startupSelect.append(option)
}
startupSelect.addEventListener('change', () => {
  const page = startupSelect.value
  if (!isPage(page) || !storage.store.set(metadata.STARTUP_PAGE_KEY, page)) {
    startupSelect.value = savedStartupPage()
  }
})

function showPage(next, focusHeading) {
  if (next === currentPage) return false
  hideAgendaTip()

  const isSchedule = scheduleApp.hasView(next)
  const pageKey = isSchedule ? 'schedule' : next

  if (currentPage === 'records') ui.closeDialog(foodEditor)
  if (currentPage === 'home') timerView.resetHistory()
  const pendingSave = currentPage === 'records' ? quantiApp.pendingSave() : null
  const previous = currentPage
  if (previous) scrollPositions.set(previous, main.scrollTop)
  currentPage = next
  for (const [key, page] of pages) page.hidden = key !== pageKey
  if (isSchedule) scheduleApp.showView(next)
  for (const link of nav) {
    if (link.dataset.appLink === next) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  const heading = $('h1', pages.get(pageKey))
  document.title = next === 'home' ? 'MAERS QLS' : heading.textContent + ' · MAERS QLS'

  if (next === 'records' && storageState.storageReady()) quantiApp.refreshRecords()
  refreshCurrentPage()
  main.scrollTop = scrollPositions.get(next) ?? 0
  pageAnimation?.cancel()
  const direction = Math.sign(workspaceOrder.indexOf(next) - workspaceOrder.indexOf(previous))
  if (previous && direction && !reducedMotion.matches) {
    pageAnimation = pages.get(pageKey).animate?.([
      { transform: `translateX(${direction * 36}px)`, opacity: .72 },
      { transform: 'none', opacity: 1 },
    ], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' })
  }
  if (focusHeading) heading.focus({ preventScroll: true })
  if (pendingSave) void pendingSave.then(refreshCurrentPage)
  return true
}

// Touch swipes and desktop horizontal gestures use the same navigation path as the toolbar.
function canSwipe(target, allowButtons = false) {
  if ($('dialog[open]') || !(target instanceof Element)) return false
  if (target.closest('input, textarea, select, label, [contenteditable], [role="slider"], .row-control-group, .chart-scroll-wrap, .timeline-swipe-row, [data-reorder], .drag-handle, #view-inprogress')) return false
  if (!allowButtons && target.closest('button, a')) return false
  for (let element = target; element && element !== main; element = element.parentElement) {
    if (element.scrollWidth > element.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(element).overflowX)) return false
  }
  return true
}

function moveWorkspace(direction) {
  if ($('dialog[open]')) return
  const next = workspaceOrder[workspaceOrder.indexOf(currentPage) + direction]
  if (next) window.location.hash = next
}

function startSwipe(point, id) {
  return { id, x: point.clientX, y: point.clientY, page: currentPage, axis: null }
}

function swipeDistance(gesture, point) {
  const x = point.clientX - gesture.x
  const y = point.clientY - gesture.y
  if (!gesture.axis && Math.hypot(x, y) > 12) gesture.axis = Math.abs(x) > Math.abs(y) * 1.4 ? 'x' : 'y'
  return gesture.axis === 'x' ? x : 0
}

let touchSwipe = null
main.addEventListener('touchstart', event => {
  touchSwipe = event.touches.length === 1 && canSwipe(event.target, true)
    ? startSwipe(event.touches[0], event.touches[0].identifier) : null
}, { passive: true })
main.addEventListener('touchmove', event => {
  if (!touchSwipe) return
  if (event.touches.length !== 1) { touchSwipe = null; return }
  const touch = event.touches[0]
  if (touch.identifier !== touchSwipe.id) return
  swipeDistance(touchSwipe, touch)
  if (touchSwipe.axis === 'x' && event.cancelable) event.preventDefault()
}, { passive: false })
main.addEventListener('touchend', event => {
  if (!touchSwipe) return
  const gesture = touchSwipe
  touchSwipe = null
  const touch = [...event.changedTouches].find(point => point.identifier === gesture.id)
  if (!touch || gesture.page !== currentPage) return
  const distance = swipeDistance(gesture, touch)
  if (gesture.axis === 'x' && event.cancelable) event.preventDefault()
  if (Math.abs(distance) < 40) return
  moveWorkspace(distance < 0 ? 1 : -1)
}, { passive: false })
main.addEventListener('touchcancel', () => { touchSwipe = null })

let mouseSwipe = null
main.addEventListener('pointerdown', event => {
  if (event.pointerType !== 'mouse' || event.button !== 0 || !canSwipe(event.target)) return
  mouseSwipe = startSwipe(event, event.pointerId)
})
window.addEventListener('pointermove', event => {
  if (mouseSwipe?.id === event.pointerId) swipeDistance(mouseSwipe, event)
})
window.addEventListener('pointerup', event => {
  if (mouseSwipe?.id !== event.pointerId) return
  const gesture = mouseSwipe
  mouseSwipe = null
  if (gesture.page !== currentPage || window.getSelection()?.toString()) return
  const distance = swipeDistance(gesture, event)
  if (Math.abs(distance) >= 60) moveWorkspace(distance < 0 ? 1 : -1)
})
window.addEventListener('pointercancel', () => { mouseSwipe = null })
window.addEventListener('blur', () => { mouseSwipe = null; touchSwipe = null })

// A trackpad sends a burst of wheel events; switch only once until that gesture ends.
let wheelDistance = 0
let wheelHandled = false
let wheelTimer
main.addEventListener('wheel', event => {
  if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 1.4 || !canSwipe(event.target, true)) return
  event.preventDefault()
  clearTimeout(wheelTimer)
  wheelTimer = setTimeout(() => { wheelDistance = 0; wheelHandled = false }, 180)
  if (wheelHandled) return
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? main.clientWidth : 1
  wheelDistance += event.deltaX * unit
  if (Math.abs(wheelDistance) >= 50) {
    wheelHandled = true
    moveWorkspace(wheelDistance > 0 ? 1 : -1)
  }
}, { passive: false })

function showRoute(focusHeading) {
  const requested = window.location.hash.slice(1) || startupPage
  const destination = requested === 'schedule' ? scheduleApp.defaultView() : requested
  const changed = showPage(isPage(destination) ? destination : 'home', focusHeading)
  if (destination === 'inprogress') {
    $('#view-inprogress').scrollIntoView?.({ block: 'nearest' })
  }
  return changed
}

if (window.location.hash) showRoute(false)
window.addEventListener('hashchange', () => showRoute(true))
window.addEventListener('popstate', () => showRoute(true))
storageState.onStorageReady(() => {
  startupPage = savedStartupPage()
  startupSelect.value = startupPage
  if (!showRoute(false)) {
    if (currentPage === 'records') quantiApp.refreshRecords()
    refreshCurrentPage()
  }
})
storage.onStoreChange(keys => {
  if (keys.includes(metadata.STARTUP_PAGE_KEY)) startupSelect.value = savedStartupPage()
  if (window.location.hash === '#schedule' && keys.includes(metadata.SCH_ENTRY_KEY)) showRoute(false)
  if (currentPage !== 'home') return
  if (keys.includes(metadata.TIMEBLOCK_KEY) || keys.includes(metadata.QL_PREFIX + dates.today())) {
    renderOverview()
  } else if (keys.some(key => [metadata.INPROGRESS_KEY, metadata.TIMER_SOURCES_KEY, metadata.TAGS_KEY].includes(key))) {
    timerView.renderInProgress()
  }
})
storage.on(metadata.TIMEBLOCK_CHANGED_EVENT, () => {
  if (currentPage === 'home') renderOverview()
})
$('#home-add-plan').addEventListener('click', () => {
  if (storageState.storageReady()) scheduleApp.openBlockModal({ dateStr: dates.today(), fixedDate: true })
})

const dataDialog = $('#workspace-data-dialog')
ui.bindDialog(dataDialog)
$('#workspace-data-open').addEventListener('click', async () => {
  if (currentPage === 'records' && await quantiApp.pendingSave() === false) return
  ui.openDialog(dataDialog, { focus: '#workspace-data-close' })
})
$('#workspace-data-close').addEventListener('click', () => ui.closeDialog(dataDialog))
dataDialog.addEventListener('click', event => {
  if (event.target.closest('#qls-transfer-btn, #project-guide-btn')) ui.closeDialog(dataDialog)
}, true)
$('#project-guide-dialog').addEventListener('close', () => {
  ui.openDialog(dataDialog, { focus: '#project-guide-btn' })
})
