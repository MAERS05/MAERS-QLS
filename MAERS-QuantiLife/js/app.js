import { dietView as svcDietView } from './diet.js'
import { records as svcRecords } from './records.js'
import { timeDetail as svcTimeDetail } from './time-detail.js'
import { timeStats as svcTimeStats } from './time-stats.js'
import { calendarPicker as svcCalendarPicker } from '../../common/js/calendar-picker.js'
import { metadata as svcMetadata } from '../../common/js/core.js'
import { dates as svcDates } from '../../common/js/date-utils.js'
import { dayRecords as svcDayRecords } from '../../common/js/day-record.js'
import { dom as svcDom } from '../../common/js/dom.js'
import { storageState as svcStorageState } from '../../common/js/idb-store.js'
import { storage as svcStorage } from '../../common/js/store.js'
import { ui as svcUi } from '../../common/js/ui.js'

const svcQuantiApp = {}
export const quantiApp = svcQuantiApp

/**
 * MAERS QuantiLife — 记录页主协调器 (app.js)
 * 负责：日期切换、日历选择、记录表单与手动保存、心情选择
 */

const $ = svcDom.$
const $$ = svcDom.$$
const dateKey = svcDates.dateKey
const addDays = svcDates.addDays
const formatDateCN = svcDates.formatDateCN
const showToast = svcUi.showToast

// ── 页面状态 ─────────────────────────────────────────
let currentDate = svcDates.parseDateKey(svcDates.today())
let selectedMood = null
const unsavedDays = new Map()
let dirty = false
let editVersion = 0
let editorBase = null
let savePromise = null
let requestedSave = null

const inputs = {
  steps: $('#input-steps'),
  sleep: $('#input-sleep'),
  water: $('#input-water'),
  note:  $('#mood-note'),
}
const saveIndicator = $('#record-save-status')
const saveLabels = { idle: '', pending: '待保存', saving: '保存中…', saved: '已保存', error: '保存失败' }
const SAVED_NOTICE_MS = 1600
let savedNoticeTimer = null

function showSaveState(state) {
  clearTimeout(savedNoticeTimer)
  savedNoticeTimer = null
  if (saveIndicator.dataset.state !== state) {
    saveIndicator.dataset.state = state
    saveIndicator.textContent = saveLabels[state]
  }
  // 「已保存」只作为一次保存成功的短暂反馈，之后回到空闲状态并隐藏。
  if (state === 'saved') {
    savedNoticeTimer = setTimeout(() => {
      savedNoticeTimer = null
      showSaveState('idle')
    }, SAVED_NOTICE_MS)
  }
}

function updateDateDisplay() {
  const full = formatDateCN(currentDate)
  $('#record-date-full').textContent = full
  const monthDay = `${currentDate.getMonth() + 1}/${currentDate.getDate()}`
  $('#record-date-short').textContent = currentDate.getFullYear() === new Date().getFullYear()
    ? `${monthDay} 周${svcDates.WEEK_DAYS[currentDate.getDay()]}`
    : `${currentDate.getFullYear()}/${monthDay}`
  $('#date-display').setAttribute('aria-label', `选择日期，${full}`)
}

/** 时间事件在记录页只读，标签编辑也会更新历史手动事件。保留表单输入，取最新时间记录。 */
function latestTimeEvents(events) {
  const latest = svcRecords.loadDayData(currentDate)
  return latest?.timeEvents ?? events.filter(ev => !ev._isSync)
}

// ── 页面数据收集与持久化 ─────────────────────────────
function gatherData() {
  const timeEvents = latestTimeEvents(svcTimeDetail.timeDetail.getEvents())
  return {
    ...editorBase,
    date: dateKey(currentDate),
    basics: {
      steps: parseFloat(inputs.steps.value) || 0,
      sleep: parseFloat(inputs.sleep.value) || 0,
      water: parseFloat(inputs.water.value) || 0,
    },
    diet: svcDietView.diet.getItems(),
    time: svcTimeStats.computeTimeCategorySumMap(timeEvents),
    timeEvents,
    mood: selectedMood,
    moodNote: inputs.note.value,
  }
}

function persistCurrentData() {
  const data = gatherData()
  showSaveState('saving')
  if (svcStorage.store.mode !== 'indexeddb') {
    const saved = svcRecords.saveDayData(data, { base: editorBase })
    if (saved) {
      dirty = false
      editorBase = svcStorage.store.getCommitted(svcMetadata.QL_PREFIX + data.date, null)
      svcStorage.showSavedToast('已保存 ' + data.date)
    }
    showSaveState(saved ? 'saved' : 'error')
    return Promise.resolve(saved)
  }
  // 每次点保存时截取表单，排队期间继续输入的内容留待下次手动保存。
  requestedSave = { data, version: editVersion }
  if (savePromise) return savePromise
  let finish
  savePromise = new Promise(resolve => { finish = resolve })
  const completion = savePromise
  void drainSaves().then(finish)
  return completion
}

// 将本次提交之后的输入叠加到已确认的记录上，同时保留其他页面写入的字段。
function applyLaterEdits(latest, submitted, editing) {
  const result = { ...latest, basics: { ...latest.basics } }
  for (const key of ['steps', 'sleep', 'water']) {
    if (editing.basics[key] !== submitted.basics[key]) result.basics[key] = editing.basics[key]
  }
  for (const key of ['diet', 'mood', 'moodNote']) {
    if (JSON.stringify(editing[key]) !== JSON.stringify(submitted[key])) result[key] = editing[key]
  }
  return result
}

async function drainSaves() {
  let succeeded = false
  let key
  try {
    while (requestedSave) {
      const { data: submitted, version } = requestedSave
      requestedSave = null
      key = svcMetadata.QL_PREFIX + submitted.date
      // 只有明确提交过的内容才有离页恢复副本。
      const normalized = svcRecords.normalizeDayData(submitted)
      svcStorage.store.stage(key, svcRecords.isDataEmpty(normalized) ? null : normalized, {
        base: editorBase, submitted: true,
      })
      if (!svcRecords.saveDayData(submitted, { base: editorBase })) return false
      await svcStorage.store.flush()
      const confirmed = svcStorage.store.getCommitted(key, null)
      const latest = svcRecords.normalizeDayData(confirmed, submitted.date) || svcDayRecords.createEmptyDay(submitted.date)
      dirty = version !== editVersion
      if (requestedSave) requestedSave.data = applyLaterEdits(latest, submitted, requestedSave.data)
      displayData(dirty ? applyLaterEdits(latest, submitted, gatherData()) : latest)
      editorBase = confirmed
    }
    if (!dirty) showToast('已保存 ' + dateKey(currentDate))
    succeeded = true
    return true
  } catch { return false /* 保留最新输入与原来的已提交基线，允许原样重试。 */ }
  finally {
    if (key) svcStorage.store.discardDraft(key)
    requestedSave = null
    savePromise = null
    showSaveState(succeeded ? (dirty ? 'pending' : 'saved') : 'error')
  }
}
svcQuantiApp.flushEditor = persistCurrentData
svcQuantiApp.pendingSave = () => savePromise

function markDirty() {
  dirty = true
  showSaveState('pending')
  editVersion++
}

function setMood(mood) {
  selectedMood = mood
  $$('.mood-btn').forEach(b => {
    const on = b.dataset.mood === mood
    b.classList.toggle('active', on)
    b.setAttribute('aria-checked', String(on))
  })
}

function displayData(data) {
  inputs.steps.value = data?.basics.steps || ''
  inputs.sleep.value = data?.basics.sleep || ''
  inputs.water.value = data?.basics.water || ''
  inputs.note.value  = data?.moodNote || ''
  setMood(data?.mood || null)
  if (data) {
    svcDietView.diet.setItems(data.diet)
    svcTimeDetail.timeDetail.setEventsFromDayData(data)
  } else {
    svcDietView.diet.clear()
    svcTimeDetail.timeDetail.clear()
  }
}

function loadData() {
  const date = dateKey(currentDate)
  const draft = unsavedDays.get(date)
  if (draft) {
    unsavedDays.delete(date)
    editorBase = draft.base
    dirty = true
    displayData({ ...draft.data, timeEvents: latestTimeEvents(draft.data.timeEvents) })
    showSaveState('pending')
    return
  }
  dirty = false
  editorBase = svcStorage.store.getCommitted(svcMetadata.QL_PREFIX + date, null)
  displayData(svcRecords.normalizeDayData(editorBase, date))
  showSaveState('idle')
}

// ── 心情选择（单选组） ───────────────────────────────
$('#mood-selector').addEventListener('click', e => {
  const btn = e.target.closest('.mood-btn')
  if (!btn) return
  setMood(btn.dataset.mood)
  markDirty()
})

// ── 日期导航与统一日历弹窗 ───────────────────────────
async function changeDate(newDate) {
  if (dateKey(newDate) === dateKey(currentDate)) return
  if (savePromise && !await savePromise) return
  if (dirty) unsavedDays.set(dateKey(currentDate), { base: editorBase, data: gatherData() })
  currentDate = newDate
  updateDateDisplay()
  loadData()
}

$('#prev-day').addEventListener('click', () => changeDate(addDays(currentDate, -1)))
$('#next-day').addEventListener('click', () => changeDate(addDays(currentDate, +1)))

const dateDisplayEl = $('#date-display')
dateDisplayEl.addEventListener('click', () => {
  svcCalendarPicker.openCalendarPicker({
    date: currentDate,
    anchorEl: dateDisplayEl,
    hasDataFn: (ds) => svcStorage.store.has(svcMetadata.QL_PREFIX + ds),
    onSelect: (picked) => { if (picked) changeDate(picked) },
  })
})

// ── 编辑状态与手动保存 ───────────────────────────────
Object.values(inputs).forEach(el => el.addEventListener('input', markDirty))
svcDietView.diet.onChange = markDirty

$('#save-btn').addEventListener('click', persistCurrentData)

// ── 跨标签页同步 ─────────────────────────────────────
// 其他标签页（如 Schedule 结束计时）修改了当日记录：用户没有未保存的编辑时整页重载；
// 有未保存的编辑时只更新时间事件，保留用户正在输入的内容。
svcStorage.onStoreChange(keys => {
  if (!keys.includes(svcMetadata.QL_PREFIX + dateKey(currentDate))) return
  if (!dirty && !savePromise) loadData()
  else svcTimeDetail.timeDetail.setEventsFromDayData({ timeEvents: latestTimeEvents(svcTimeDetail.timeDetail.getEvents()) })
})

svcQuantiApp.refreshRecords = () => {
  if (dirty || savePromise) return
  loadData()
}

// ── 启动初始化 ───────────────────────────────────────
svcStorageState.onStorageReady(() => {
  updateDateDisplay()
  if (!$('.workspace-records').hidden) svcQuantiApp.refreshRecords()
})
