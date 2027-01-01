import { chart as svcChart } from './chart.js'
import { expectations as svcExpectations } from './expectation-store.js'
import { rankView as svcRankView } from './rank-view.js'
import { records as svcRecords } from './records.js'
import { reportAggregator as svcReportAggregator } from './report-aggregator.js'
import { timeStats as svcTimeStats } from './time-stats.js'
import { calendarPicker as svcCalendarPicker } from '../../common/js/calendar-picker.js'
import { metadata as svcMetadata } from '../../common/js/core.js'
import { dates as svcDates } from '../../common/js/date-utils.js'
import { dom as svcDom } from '../../common/js/dom.js'
import { storageState as svcStorageState } from '../../common/js/idb-store.js'
import { storage as svcStorage } from '../../common/js/store.js'

const svcReport = {}
export const report = svcReport

/** MAERS QuantiLife — 报告页视图与交互逻辑 (report.js)。 */

const $ = svcDom.$
const $$ = svcDom.$$
const html = svcDom.html
const num = svcMetadata.num
const pct = svcMetadata.pct
const clamp = svcMetadata.clamp
const TIME_META = svcMetadata.TIME_META
const TIME_KEYS = svcMetadata.TIME_KEYS
const TIME_MODES = svcTimeStats.TIME_MODES
const MOOD_META = svcMetadata.MOOD_META
const MOOD_KEYS = svcMetadata.MOOD_KEYS
const moodIcon = svcDom.moodIcon
const findEarliestRecord = svcRecords.findEarliestRecord
const addDays = svcDates.addDays
const dateKey = svcDates.dateKey
const parseDateKey = svcDates.parseDateKey
const applyRankAction = svcRankView.applyRankAction
const chartLegend = svcChart.chartLegend
const { buildBuckets, totalAgg } = svcReportAggregator.reportAggregator

// ── 模块级状态 ───────────────────────────────────────
let reportData = null
const rankState = {
  timeMode: 'include',
  categoryContext: 'all',
  parallelCombo: null,
  categoryReturnMode: null,
}

// ── DOM 引用 ─────────────────────────────────────────
const rangeStartEl = $('#range-start')
const rangeEndEl   = $('#range-end')
const recordDaysEl = $('#report-record-days')
const precisionEl  = $('#ctrl-precision')
const densityEl    = $('#ctrl-density')
const container    = $('#report-content')
const reportPage   = $('.workspace-report')

const getPrecision = () => clamp(parseInt(precisionEl.value, 10) || 1, 1, 30)
const getDensity   = () => Math.max(7, parseInt(densityEl.value, 10) || 7)

// ── 分区标题和图例只在首次打开报告时创建 ─────────────────
const sectionTitle = (icon, text, extra = '') => html`
  <h2 class="section-title"><span class="icon" aria-hidden="true">${icon}</span><span class="section-label">${text}</span>${extra}</h2>`
const reportIcons = { walk: 'steps', sleep: 'moon', water: 'water', trend: 'trend', time: 'clock', diet: 'diet', emotion: 'mood' }
const imgIcon = name => html`<svg width="16" height="16" class="chart-title-icon ui-icon" aria-hidden="true"><use href="#qls-icon-${reportIcons[name]}" /></svg>`
const basicMetrics = [
  { key: 'steps', avgKey: 'avgSteps', icon: 'walk',  title: '步数',      unit: '步' },
  { key: 'sleep', avgKey: 'avgSleep', icon: 'sleep', title: '睡眠 (h)',  unit: 'h' },
  { key: 'water', avgKey: 'avgWater', icon: 'water', title: '饮水 (ml)', unit: 'ml' },
]
const C = svcMetadata.CHART_COLORS
const macros = [
  { key: 'carb',    name: '碳水',   color: C.carb },
  { key: 'protein', name: '蛋白质', color: C.protein },
  { key: 'fat',     name: '脂肪',   color: C.fat },
]

function renderBasics() {
  return html`<section class="card section report-basics">
    ${sectionTitle(imgIcon('trend'), '基础指标趋势', html`<span class="section-hint">可横向滚动</span>`)}
    <div class="report-basic-charts">${basicMetrics.map(it => html`
      <div class="chart-container" data-metric="${it.key}">
        <h3 class="chart-title">${imgIcon(it.icon)} ${it.title}</h3>
      </div>`)}</div>
  </section>`
}

function renderTime() {
  return html`<section class="card section report-time">
    ${sectionTitle(imgIcon('time'), '时间分配')}
    <div class="segmented-control report-mode-switch" role="radiogroup" aria-label="并行事项展示方式">
      ${TIME_MODES.map(m => html`
        <label class="segment-label">
          <input type="radio" name="reportTimeMode" value="${m.value}" class="visually-hidden-input" ${rankState.timeMode === m.value ? html`checked` : ''}>
          <span>${m.label}</span>
        </label>`)}
    </div>
    <div class="report-rank"></div>
    <div class="chart-container is-spaced">
      <h3 class="chart-title">时间趋势 ${chartLegend(TIME_KEYS.map(k => ({ name: TIME_META[k].label, category: k, color: TIME_META[k].color })))}</h3>
    </div>
  </section>`
}

function renderDiet() {
  return html`<section class="card section report-diet">
    ${sectionTitle(imgIcon('diet'), '饮食记录')}
    <div class="report-diet-pie"></div>
    <div class="chart-container is-spaced" data-metric="cal">
      <h3 class="chart-title">热量趋势 (kcal)</h3>
    </div>
    <div class="chart-container" data-metric="macros">
      <h3 class="chart-title">营养趋势 ${chartLegend(macros)}</h3>
    </div>
  </section>`
}

function renderMood() {
  const scale = MOOD_KEYS.map((k, i) => html`${i > 0 ? '  ' : ''}${moodIcon(k, 14)} ${MOOD_META[k].score}`)
  return html`<section class="card section report-mood">
    ${sectionTitle(imgIcon('emotion'), '心情分布')}
    <div class="mood-dist">
      ${MOOD_KEYS.map(k => html`<div class="mood-dist-item" data-mood="${k}">
          <div class="md-emoji" aria-hidden="true">${moodIcon(k, 26)}</div>
          <div class="md-count"></div>
          <div class="md-pct"></div>
        </div>`)}
    </div>
    <div class="chart-container is-spaced">
      <h3 class="chart-title">心情趋势 <span class="section-hint">${scale}</span></h3>
    </div>
  </section>`
}

function updateBasics(agg, { chart, series, exp, basicChartWidth }) {
  for (const it of basicMetrics) {
    chart(`[data-metric="${it.key}"]`, {
      title: it.title, baseWidth: basicChartWidth, unit: it.unit, goalValue: exp[it.key] || null,
      showAvg: true, avgValue: agg[it.avgKey],
      datasets: [{ values: series(it.key), color: C[it.key] }],
    })
  }
}

function updateTimeTrend(ctx) {
  const field = { include: 'time', pure: 'timePure', only: 'timeFused' }[rankState.timeMode]
  const datasets = TIME_KEYS.map(k => ({
    values: ctx.series(b => b[field][k]), color: TIME_META[k].color,
  }))
  ctx.chart('.report-time .chart-container', { title: '时间趋势', datasets, height: 180, unit: 'h' })
}

function updateDiet(agg, ctx) {
  $('.report-diet .section-label', container).textContent = agg.avgCal === null
    ? '饮食记录'
    : `饮食记录 (日均 热量 ${num(agg.avgCal, 0)} kcal)`
  const avgOf = { carb: agg.avgCarb, protein: agg.avgProtein, fat: agg.avgFat }
  const pieSegs = macros.filter(m => avgOf[m.key] > 0)
    .map(m => ({ label: m.name, value: avgOf[m.key], color: m.color }))
  svcDom.setHTML($('.report-diet-pie', container), pieSegs.length ? svcChart.pieChart(pieSegs, { unit: 'g' }) : html``)
  ctx.chart('[data-metric="cal"]', {
    title: '热量趋势', baseWidth: ctx.halfChartWidth, unit: 'kcal',
    datasets: [{ values: ctx.series('cal'), color: C.cal }],
  })
  ctx.chart('[data-metric="macros"]', {
    title: '营养趋势', baseWidth: ctx.halfChartWidth, unit: 'g',
    datasets: macros.map(m => ({ values: ctx.series(m.key), color: m.color })),
  })
}

function updateMood(agg, ctx) {
  const moodTotal = Object.values(agg.moods).reduce((a, b) => a + b, 0)
  for (const item of $$('.mood-dist-item', container)) {
    const k = item.dataset.mood
    const count = agg.moods[k] || 0
    item.setAttribute('aria-label', `心情 ${MOOD_META[k].label} ${count} 天`)
    $('.md-count', item).textContent = count
    $('.md-pct', item).textContent = `${moodTotal > 0 ? pct(count, moodTotal) : 0}%`
  }
  ctx.chart('.report-mood .chart-container', {
    title: '心情趋势', baseWidth: ctx.halfChartWidth,
    datasets: [{ values: ctx.series('moodScore'), color: C.mood }],
    height: 120, yMin: -2, yMax: 2,
  })
}

// ── 报告渲染 ─────────────────────────────────────────
function renderReport() {
  if (reportPage.hidden) return
  const start = parseDateKey(rangeStartEl.value)
  const end   = parseDateKey(rangeEndEl.value)
  if (!start || !end || start > end) return

  const precision = getPrecision()
  const density = getDensity()
  const agg = totalAgg(start, end)
  recordDaysEl.textContent = `记录天数 ${agg.recordDays}/${agg.totalDays}`
  saveState()

  const empty = $('.empty-state', container)
  for (const section of $$('section', container)) section.hidden = agg.recordDays === 0
  if (agg.recordDays === 0) {
    reportData = null
    if (empty) return
    svcDom.insertHTML(container, 'afterbegin', html`
      <div class="card empty-state">
        <svg class="ui-icon" aria-hidden="true"><use href="#qls-icon-report" /></svg>
        <span>该时段暂无记录数据</span>
        <a href="#records" class="btn" data-variant="outline">打开记录</a>
      </div>`)
    return
  }
  empty?.remove()
  if (!container.firstElementChild) {
    svcDom.setHTML(container, html`${renderBasics()}${renderTime()}${renderDiet()}${renderMood()}`)
  }

  const { buckets, yearMarkers } = buildBuckets(start, end, precision)
  const labels = buckets.map(b => b.label)
  const tipDates = buckets.map(b => b.tipDate)
  // 使用图表实际布局的逻辑宽度，避免三栏桌面或手机上整体缩放文字。
  const reportStyle = getComputedStyle(reportPage)
  const pagePadding = (parseFloat(reportStyle.paddingLeft) || 0) + (parseFloat(reportStyle.paddingRight) || 0)
  const wide = window.innerWidth >= 1050
  const contentWidth = Math.max(260, (reportPage.clientWidth || 600) - pagePadding - (window.innerWidth <= 768 ? 34 : 42))
  const basicChartWidth = wide ? Math.max(260, (contentWidth - 36) / 3) : contentWidth
  const halfChartWidth = wide ? Math.max(260, (contentWidth - 56) / 2) : contentWidth
  const ctx = {
    exp: svcExpectations.loadExpectations(),
    basicChartWidth,
    halfChartWidth,
    chart: (selector, opts) => svcChart.updateLineChart($(selector, container), {
      baseWidth: contentWidth, ...opts, labels, tipDates, density, yearMarkers,
    }),
    /** 取每个分桶的指标序列，无记录的指标为 null（折线断开） */
    series: (pick) => buckets.map(b => (b.recordDays > 0 ? (typeof pick === 'function' ? pick(b) : b[pick]) : null)),
  }

  reportData = { agg, ctx }
  const timeTotal = Object.values(agg.timeSums).reduce((a, b) => a + b, 0)
  $('.report-time .section-label', container).textContent = `时间分配 · 总计 ${num(timeTotal)}h`
  updateBasics(agg, ctx)
  updateTimeRank(true)
  updateDiet(agg, ctx)
  updateMood(agg, ctx)
  svcChart.attachChartDrag()
}
svcReport.renderReport = renderReport

let resizeTimer
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer)
  if (!reportPage.hidden) resizeTimer = setTimeout(renderReport, 120)
})

// 报告内容事件委托（只绑定一次）
// 下钻只更新排行，展示方式改变时才更新趋势图。
function updateTimeRank(updateTrend) {
  const rank = $('.report-rank', container)
  svcRankView.updateRankBars(rank, reportData.agg, rankState)
  if (updateTrend) updateTimeTrend(reportData.ctx)
  return rank
}

container.addEventListener('change', e => {
  if (e.target.name !== 'reportTimeMode') return
  rankState.timeMode = e.target.value
  updateTimeRank(true)
})
container.addEventListener('click', e => {
  const action = e.target.closest('.report-rank [data-action]')
  const previousMode = rankState.timeMode
  if (!applyRankAction(rankState, action)) return
  const modeChanged = previousMode !== rankState.timeMode
  if (modeChanged) $(`input[name="reportTimeMode"][value="${rankState.timeMode}"]`, container).checked = true
  const rank = updateTimeRank(modeChanged)
  rank.querySelector('.rank-back-btn, .td-bar-clickable')?.focus({ preventScroll: true })
})

// ── 控件与时段预设绑定 ───────────────────────────────
function makeStep(el, delta, min, max) {
  el.value = clamp((parseInt(el.value, 10) || 0) + delta, min, max)
  renderReport()
}
$('#precision-dec').addEventListener('click', () => makeStep(precisionEl, -1, 1, 30))
$('#precision-inc').addEventListener('click', () => makeStep(precisionEl, +1, 1, 30))
$('#density-dec').addEventListener('click', () => makeStep(densityEl, -1, 7, Infinity))
$('#density-inc').addEventListener('click', () => makeStep(densityEl, +1, 7, Infinity))
precisionEl.addEventListener('change', renderReport)
densityEl.addEventListener('change', renderReport)
$('#ctrl-reset').addEventListener('click', () => { precisionEl.value = 1; densityEl.value = 7; renderReport() })

function setActivePreset(btn) {
  $$('.preset-btn').forEach(b => {
    b.classList.toggle('active', b === btn)
    b.setAttribute('aria-pressed', String(b === btn))
  })
}

function applyPreset(preset) {
  const today = parseDateKey(svcDates.today())
  const start = preset === 'all'
    ? (findEarliestRecord() || addDays(today, -30))
    : addDays(today, -(parseInt(preset, 10) - 1))
  rangeStartEl.value = dateKey(start)
  rangeEndEl.value = dateKey(today)
  renderReport()
}

const rangeInputsWrap = $('#range-inputs')
;[rangeStartEl, rangeEndEl].forEach(el => svcCalendarPicker.bindDateInput(el, {
  anchorEl: rangeInputsWrap,
  onChange: () => { setActivePreset(null); renderReport() },
}))
$('.range-presets').addEventListener('click', e => {
  const btn = e.target.closest('.preset-btn')
  if (!btn) return
  setActivePreset(btn)
  applyPreset(btn.dataset.preset)
})

// ── 状态持久化与启动（仅记忆精度与密度；时段每次默认近 7 天） ──
function saveState() {
  svcStorage.store.set(svcMetadata.REPORT_STATE_KEY, { precision: getPrecision(), density: getDensity() })
}

// 其他标签页写入了量化记录（如 Schedule 结束计时）时重绘报告；报告自身的状态键不在该前缀下，不会形成刷新回路
svcStorage.onStoreChange(keys => { if (keys.some(key => key.startsWith(svcMetadata.QL_PREFIX))) renderReport() })

svcStorageState.onStorageReady(() => {
  const saved = svcStorage.store.get(svcMetadata.REPORT_STATE_KEY, null)
  if (saved) {
    precisionEl.value = clamp(Number(saved.precision) || 1, 1, 30)
    densityEl.value = Math.max(7, Number(saved.density) || 7)
  }

  svcChart.attachChartTooltip()
  svcChart.attachChartHover()
  const defaultPreset = $('.preset-btn[data-preset="1"]')
  setActivePreset(defaultPreset)
  applyPreset(defaultPreset.dataset.preset)
})
