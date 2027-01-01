import { metadata as svcMetadata } from '../../common/js/core.js'
import { dom as svcDom } from '../../common/js/dom.js'

const svcChart = {}
export const chart = svcChart

/**
 * MAERS QuantiLife — 图表渲染引擎 (chart.js)
 * 导出：QL.svgLineChart, QL.pieChart, QL.chartLegend, QL.attachChartHover, QL.attachChartDrag, QL.attachChartTooltip
 * 所有渲染函数均返回 QLS.html 生成的 SafeHtml 片段。
 */

const html = svcDom.html
const num = svcMetadata.num
const fmtVal = (v) => num(v, v >= 100 ? 0 : 1)

// ─────────────────────────────────────────────────────────
// SVG 折线图（横向可滚动）
// labels:      X 轴标签数组
// tipDates:    按报告区间跨度显示的数据点日期
// datasets:    [{values, color}]
// height:      SVG 高度（默认 160）
// unit:        Y 轴单位
// density:     可视点数（决定宽度缩放）
// yearMarkers: [{index, year}] 年份分界线
// ─────────────────────────────────────────────────────────
function linePlot({ labels, tipDates = labels, datasets, height = 160, baseWidth = 600, unit = '', density = 20, yearMarkers = [],
  yMin = null, yMax = null, goalValue = null, showAvg = false, avgValue = null, title = '' }) {
  const N = labels.length
  const BASE_W = Math.max(260, baseWidth)
  const W = Math.max(BASE_W, BASE_W * (N / density))
  const H = height

  const allVals = datasets.flatMap(ds => ds.values.filter(v => v !== null))
  if (allVals.length === 0) {
    return {
      width: '100%',
      viewBox: `0 0 ${BASE_W} ${H}`,
      label: title || '趋势图',
      content: html`<text class="chart-axis-label" x="50%" y="50%" text-anchor="middle">暂无数据</text>`,
    }
  }
  const dataMax = Math.max(...allVals)
  const dataMin = Math.min(...allVals)
  const range = dataMax - dataMin
  const padding = range > 0 ? range * 0.1 : Math.max(0.4, Math.abs(dataMax) * 0.08)
  const yMaxFinal = yMax !== null ? yMax : dataMax + padding
  const yMinFinal = yMin !== null ? yMin : Math.max(0, dataMin - padding)
  const yRange    = yMaxFinal - yMinFinal || 1

  // 动态左边距（~7px/char，最小 46）
  const yLabelLen = Math.max(fmtVal(yMaxFinal).length, fmtVal(yMinFinal).length) + unit.length
  const xLabelWidth = labels.reduce((max, label) => Math.max(max, String(label).length * 7), 0)
  const PAD = {
    top: yearMarkers.length ? 22 : 16, bottom: 28,
    left: Math.max(46, yLabelLen * 7 + 10),
    right: Math.max(20, Math.ceil(xLabelWidth / 2) + 2),
  }
  const plotW = W - PAD.left - PAD.right
  const plotH = H - PAD.top  - PAD.bottom
  const step  = N > 1 ? plotW / (N - 1) : plotW / 2
  const xAt = (i) => (N > 1 ? PAD.left + step * i : PAD.left + plotW / 2)
  const yAt = (v) => PAD.top + plotH - ((v - yMinFinal) / yRange) * plotH

  // Y 网格 + 标签
  const grid = Array.from({ length: 5 }, (_, i) => {
    const y   = PAD.top + (plotH * i) / 4
    const val = yMaxFinal - (yRange * i) / 4
    return html`<line x1="${PAD.left}" y1="${y}" x2="${W - PAD.right}" y2="${y}" class="chart-grid-line"/>
      <text x="${PAD.left - 6}" y="${y + 3}" class="chart-axis-label" text-anchor="end">${fmtVal(val)}${unit}</text>`
  })

  // 起始年份放在轴线左侧，后续年份标在分界线右侧，统一留在绘图区上方。
  const years = yearMarkers.filter(({ index }) => index < N).map(({ index, year }) => {
    const x = xAt(index)
    const atStart = index === 0
    const labelX = atStart ? x - 6 : Math.min(x + 6, W - 30)
    return html`<line x1="${x}" y1="${PAD.top}" x2="${x}" y2="${PAD.top + plotH}" class="chart-year-line"/>
      <text x="${labelX}" y="${PAD.top - 7}" text-anchor="${atStart ? 'end' : 'start'}" class="chart-year-label">${year}</text>`
  })

  // 在首尾之间均匀取刻度，给相邻日期留出间距。
  const minInterval = Math.max(1, Math.ceil((xLabelWidth + 8) / step))
  const intervals = Math.min(11, Math.floor((N - 1) / minInterval))
  const xLabels = Array.from({ length: intervals + 1 }, (_, tick) => {
    const i = intervals ? Math.round(tick * (N - 1) / intervals) : 0
    return html`<text x="${xAt(i)}" y="${H - 4}" class="chart-x-label">${labels[i]}</text>`
  })

  // 折线 + 面积 + 圆点（每条线包在 <g data-series="i"> 中，供点击高亮用）
  const lines = datasets.map((ds, dsIdx) => {
    const segments = []
    ds.values.forEach((v, i) => {
      if (v === null) return
      if (i === 0 || ds.values[i - 1] === null) segments.push([])
      segments.at(-1).push({ x: xAt(i), y: yAt(v), v, i })
    })
    if (segments.length === 0) return ''

    const paths = segments.map(points => points.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' '))
    const pathD = paths.join(' ')
    const areaD = segments.map((points, i) =>
      `${paths[i]} L${points.at(-1).x},${PAD.top + plotH} L${points[0].x},${PAD.top + plotH} Z`).join(' ')
    return html`<g class="chart-series" data-series="${dsIdx}" style="--series-color:${ds.color}">
      <path d="${areaD}" class="chart-area"/>
      <path d="${pathD}" class="chart-line"/>
      <path d="${pathD}" class="chart-line-hit"/>
      ${segments.flat().map(p => {
        const tip = `${tipDates[p.i]}：${fmtVal(p.v)}${unit}`
        return html`<circle cx="${p.x}" cy="${p.y}" r="6" class="chart-dot" data-tip="${tip}"/>`
      })}
    </g>`
  })

  // 期望线（主题强调色虚线）
  const goal = goalValue !== null && goalValue >= yMinFinal && goalValue <= yMaxFinal
    ? html`<line x1="${PAD.left}" y1="${yAt(goalValue)}" x2="${W - PAD.right}" y2="${yAt(goalValue)}" class="chart-goal-line"/>
        <text x="${W - PAD.right - 4}" y="${yAt(goalValue) - 4}" class="chart-goal-label" text-anchor="end">期望 ${fmtVal(goalValue)}${unit}</text>`
    : ''

  // 平均线（次要文字色虚线，自适应明暗背景）
  let avgLine = ''
  const firstVals = showAvg ? (datasets[0]?.values || []).filter(v => v !== null) : []
  if (firstVals.length > 0) {
    const avg = avgValue ?? firstVals.reduce((a, b) => a + b, 0) / firstVals.length
    if (avg >= yMinFinal && avg <= yMaxFinal) {
      avgLine = html`<line x1="${PAD.left}" y1="${yAt(avg)}" x2="${W - PAD.right}" y2="${yAt(avg)}" class="chart-avg-line"/>
        <text x="${PAD.left + 4}" y="${yAt(avg) - 4}" class="chart-avg-label">均 ${fmtVal(avg)}${unit}</text>`
    }
  }

  const cssWidthPct = N <= density ? 100 : Math.round(N / density * 100)
  return {
    width: `${cssWidthPct}%`,
    viewBox: `0 0 ${W} ${H}`,
    label: title || '趋势图',
    content: html`${grid}${years}${xLabels}${lines}${goal}${avgLine}`,
  }
}

svcChart.svgLineChart = function (options) {
  const { width, viewBox, label, content } = linePlot(options)
  return html`<div class="chart-scroll-wrap">
    <svg class="chart-svg" style="width:${width}" viewBox="${viewBox}" preserveAspectRatio="none"
      role="img" aria-label="${label}">${content}</svg>
  </div>`
}

/** 保留标题、图例、滚动容器和 SVG 根节点，只更新图表数据。 */
svcChart.updateLineChart = function (host, options) {
  const svg = host.querySelector('.chart-svg')
  if (!svg) {
    svcDom.insertHTML(host, 'beforeend', svcChart.svgLineChart(options))
    return
  }
  const { width, viewBox, label, content } = linePlot(options)
  svg.style.width = width
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('aria-label', label)
  svcDom.setHTML(svg, content)
  if (lockedSvg === svg) {
    lockedKey = null
    lockedSvg = null
  }
}

// ─────────────────────────────────────────────────────────
// 图例
// items: [{name, color, category?, icon?, emoji?}]
// ─────────────────────────────────────────────────────────
function legendIcon(item) {
  if (item.category) return svcDom.catIcon(item.category, 13)
  if (item.icon) return html`<img src="${item.icon}" width="13" height="13" class="cat-icon" alt="" />`
  return item.emoji || ''
}

svcChart.chartLegend = (items) => html`<span class="chart-legend">${items.map(m => html`
  <span class="chart-legend-item"><span class="chart-legend-dot" style="--dot-color:${m.color}" aria-hidden="true"></span>${legendIcon(m)}${m.name}</span>`)}</span>`

// ─────────────────────────────────────────────────────────
// 多折线点击高亮（只注册一次）
// 点击某条线 → 高亮该线、其余变暗；再次点击同一条 → 取消
// 鼠标移动、拖拽均不影响高亮状态
// ─────────────────────────────────────────────────────────
let chartClickInit = false
let lockedKey = null   // 当前锁定的 data-series 值
let lockedSvg = null   // 当前锁定所在的 SVG 元素

svcChart.attachChartHover = function () {
  if (chartClickInit) return
  chartClickInit = true

  const applyHighlight = (svg, target) => {
    svg.querySelectorAll('.chart-series').forEach(g => {
      g.classList.toggle('series-highlighted', g === target)
      g.classList.toggle('series-dimmed', g !== target)
    })
  }
  const clearHighlight = (svg) => {
    svg.querySelectorAll('.chart-series').forEach(g => g.classList.remove('series-highlighted', 'series-dimmed'))
  }

  // 用 mousedown + mouseup 判断点击（位移 > 5px 视为拖拽，忽略）
  let downX = 0, downY = 0, downTarget = null

  document.addEventListener('mousedown', e => {
    downX = e.clientX
    downY = e.clientY
    downTarget = e.target
  }, true)

  document.addEventListener('mouseup', e => {
    if (Math.abs(e.clientX - downX) > 5 || Math.abs(e.clientY - downY) > 5) return

    const target = downTarget || e.target
    const series = target.closest?.('.chart-series')
    const svg    = target.closest?.('.chart-svg')

    if (!svg) {
      // 点击图表外部 → 解锁
      if (lockedSvg) { clearHighlight(lockedSvg); lockedKey = null; lockedSvg = null }
      return
    }
    if (svg.querySelectorAll('.chart-series').length < 2 || !series) return  // 单线图无需高亮

    const key = series.dataset.series
    if (lockedKey === key && lockedSvg === svg) {
      // 再次点击同一条线 → 解锁
      clearHighlight(svg)
      lockedKey = null
      lockedSvg = null
    } else {
      if (lockedSvg && lockedSvg !== svg) clearHighlight(lockedSvg)
      applyHighlight(svg, series)
      lockedKey = key
      lockedSvg = svg
    }
  }, true)
}

// ─────────────────────────────────────────────────────────
// 甜甜圈饼图
// segments: [{label, value, color}]
// unit:     图例数值单位（默认 h）
// ─────────────────────────────────────────────────────────
svcChart.pieChart = function (segments, { unit = 'h' } = {}) {
  const total = segments.reduce((s, seg) => s + seg.value, 0)
  if (total === 0) return html`<div class="pie-empty">无数据</div>`
  let angle = 0
  const gradParts = segments.map(seg => {
    const deg = (seg.value / total) * 360
    const part = `${seg.color} ${angle}deg ${angle + deg}deg`
    angle += deg
    return part
  })
  return html`<div class="pie-wrapper">
    <div class="pie-chart" style="background:conic-gradient(${gradParts.join(',')})" role="img"
      aria-label="${segments.map(s => `${s.label} ${svcMetadata.pct(s.value, total)}%`).join('，')}"></div>
    <div class="pie-legend">${segments.map(seg => html`
      <div class="legend-row">
        <div class="legend-dot" style="--dot-color:${seg.color}" aria-hidden="true"></div>
        <span class="legend-name">${seg.label}</span>
        <span class="legend-val">${num(seg.value)}${unit}</span>
        <span class="legend-pct">${svcMetadata.pct(seg.value, total)}%</span>
      </div>`)}
    </div>
  </div>`
}

// ─────────────────────────────────────────────────────────
// 图表横向拖拽滚动（全局单例事件监听，杜绝内存与事件泄漏）
// ─────────────────────────────────────────────────────────
let activeDragWrap = null
let dragStartX = 0
let dragStartScroll = 0
let dragDocBound = false

function initGlobalDragEvents() {
  if (dragDocBound) return
  dragDocBound = true

  document.addEventListener('mousemove', e => {
    if (!activeDragWrap) return
    activeDragWrap.scrollLeft = Math.max(0, dragStartScroll - (e.clientX - dragStartX))
  })

  document.addEventListener('mouseup', () => {
    activeDragWrap = null
  })
}

svcChart.attachChartDrag = function () {
  initGlobalDragEvents()
  document.querySelectorAll('.chart-scroll-wrap').forEach(wrap => {
    if (wrap.dataset.dragInit) return
    wrap.dataset.dragInit = '1'

    wrap.addEventListener('mousedown', e => {
      activeDragWrap = wrap
      dragStartX = e.clientX
      dragStartScroll = wrap.scrollLeft
      e.preventDefault()
    })
    wrap.addEventListener('touchstart', e => {
      dragStartX = e.touches[0].clientX
      dragStartScroll = wrap.scrollLeft
    }, { passive: true })
    wrap.addEventListener('touchmove', e => {
      wrap.scrollLeft = Math.max(0, dragStartScroll - (e.touches[0].clientX - dragStartX))
    }, { passive: true })
  })
}

// ─────────────────────────────────────────────────────────
// [data-tip] 浮动提示（只注册一次）
// ─────────────────────────────────────────────────────────
let tooltipInit = false
svcChart.attachChartTooltip = function () {
  const tip = document.getElementById('chart-tip')
  if (!tip || tooltipInit) return
  tooltipInit = true
  const main = document.getElementById('workspace-main')
  const hide = () => { if (!tip.hidden) tip.hidden = true }

  function show(e) {
    const el = e.target.closest?.('[data-tip]')
    if (!el || el.closest('.series-dimmed')) return hide()
    tip.textContent = el.dataset.tip
    tip.hidden = false

    const gap = 12, margin = 8
    const { width, height } = tip.getBoundingClientRect()
    const bounds = main.getBoundingClientRect()
    const minY = Math.max(0, bounds.top) + margin
    const maxY = Math.min(window.innerHeight, bounds.bottom) - height - margin
    const maxX = window.innerWidth - width - margin
    const x = e.clientX + gap <= maxX ? e.clientX + gap : e.clientX - width - gap
    const y = e.clientY - height - gap >= minY ? e.clientY - height - gap : e.clientY + gap
    tip.style.left = `${svcMetadata.clamp(x, margin, maxX)}px`
    tip.style.top = `${svcMetadata.clamp(y, minY, maxY)}px`
  }

  document.addEventListener('mouseover', show)
  document.addEventListener('click', show)
  document.addEventListener('mouseout', e => {
    if (e.target.closest?.('[data-tip]')) hide()
  })
  document.addEventListener('scroll', hide, true)
  window.addEventListener('resize', hide)
}
