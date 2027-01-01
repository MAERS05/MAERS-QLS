/**
 * 报告页集成测试 (tests/integration/report.test.js)
 * 以真实报告页验证：聚合口径（旧版分类键 + 新版多标签）、分区渲染、排行下钻与模式切换。
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createPage, click, plain } = require('../helpers/dom')

/** 生成相对今天偏移 offset 天的日期键（YYYY-MM-DD，本地时区） */
function dayKey(offset = 0) {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 预置两天数据：昨天含旧版分类键与并行事项，今天为纯基础指标 */
function seededStorage() {
  const yesterday = dayKey(-1)
  const today = dayKey(0)
  return {
    quantilife_tags: { 编程: 'career', 阅读: 'learn' },
    [`quantilife_${yesterday}`]: {
      date: yesterday,
      basics: { steps: 6000, sleep: 7, water: 1500 },
      diet: [{ name: '午餐', carb: 100, protein: 30, fat: 20, cal: 700 }],
      timeEvents: [
        { name: '写代码', h: 3, tags: ['编程'] },
        { name: '睡眠', h: 7, tags: ['basic'] },
        { name: '边听边写', h: 1, tags: ['编程', '阅读'] },
      ],
      mood: 'great',
    },
    [`quantilife_${today}`]: {
      date: today,
      basics: { steps: 8000, sleep: 8, water: 2000 },
      diet: [{ name: '晚餐', carb: 60, protein: 10, fat: 5 }],
      timeEvents: [],
    },
  }
}

const setup = (storage = seededStorage()) => createPage('index.html#report', { storage })

test('聚合引擎：日均指标按有记录天数平均，标签与大类分别统计单一/并行时长', () => {
  const { QL, window } = setup()
  const end = new window.Date()
  const start = new window.Date(end.getFullYear(), end.getMonth(), end.getDate() - 6)
  const agg = QL.reportAggregator.totalAgg(start, end)

  assert.equal(agg.totalDays, 7)
  assert.equal(agg.recordDays, 2, '仅统计有记录的天数')
  assert.equal(agg.avgSteps, 7000)
  assert.equal(agg.avgCarb, 80)

  assert.equal(agg.tagStats['编程'].pureH, 3, '单一事项计入 pure')
  assert.equal(agg.tagStats['编程'].fusedH, 1, '多标签事项计入 fused')
  assert.equal(agg.tagStats['阅读'].fusedH, 1)
  assert.equal(agg.catStats.basic.pureH, 7, '旧版分类键标签应解析为大类并计入单一时长')
  assert.equal(agg.moods.great, 1)
})

test('分桶：精度合并相邻天，无记录分桶标记为 0 天', () => {
  const { QL, window } = setup()
  const end = new window.Date()
  const start = new window.Date(end.getFullYear(), end.getMonth(), end.getDate() - 3)

  const daily = QL.reportAggregator.buildBuckets(start, end, 1).buckets
  assert.equal(daily.length, 4)
  assert.equal(daily.filter(b => b.recordDays > 0).length, 2)

  const merged = QL.reportAggregator.buildBuckets(start, end, 2).buckets
  assert.equal(merged.length, 2)
  assert.equal(merged[1].recordDays, 2, '后两天合并为一个分桶')
  assert.equal(merged[1].steps, 7000)
  assert.equal(merged[1].time.career, 4, '只有昨天有事业类记录，单一和并行时长先按日合计')
  assert.equal(daily[3].time.career, null)
})

test('趋势按各项实际记录计算，空指标没有零值点，心情零分仍有效', () => {
  const { document } = setup({
    [`quantilife_${dayKey(-2)}`]: { basics: { steps: 0, sleep: 0, water: 0 } },
    [`quantilife_${dayKey(-1)}`]: { basics: { steps: 6200 }, diet: [{ name: '午餐', cal: 500 }] },
    [`quantilife_${dayKey()}`]: { basics: { sleep: 9 }, mood: 'okay' },
  })
  click(document.querySelector('.preset-btn[data-preset="7"]'))
  assert.equal(document.querySelector('#report-record-days').textContent, '记录天数 2/7')
  const steps = document.querySelector('[data-metric="steps"]')
  const sleep = document.querySelector('[data-metric="sleep"]')
  const water = document.querySelector('[data-metric="water"]')
  assert.equal(steps.querySelectorAll('.chart-dot').length, 1)
  assert.equal(sleep.querySelectorAll('.chart-dot').length, 1)
  assert.equal(steps.querySelector('.chart-avg-label').textContent, '均 6200步')
  assert.equal(sleep.querySelector('.chart-avg-label').textContent, '均 9.0h')
  assert.equal(water.querySelector('.chart-svg').textContent, '暂无数据')
  assert.match(document.querySelector('.report-diet .section-label').textContent, /500 kcal/)
  assert.match(document.querySelector('.report-mood .chart-dot').dataset.tip, /0\.0$/)
})

test('趋势提示按所选区间显示日、月日或年月日，合并日期时两端格式一致', () => {
  const { QL, QLS } = setup({})
  const tips = (start, end, precision = 1) => {
    const { buckets } = QL.reportAggregator.buildBuckets(QLS.parseDateKey(start), QLS.parseDateKey(end), precision)
    return Array.from(buckets, bucket => bucket.tipDate)
  }
  assert.deepEqual(tips('2026-10-11', '2026-10-12'), ['11', '12'])
  assert.deepEqual(tips('2026-10-11', '2026-10-12', 2), ['11~12'])
  assert.deepEqual(tips('2026-10-31', '2026-11-01', 2), ['10/31~11/1'])
  assert.deepEqual(tips('2026-12-31', '2027-01-01', 2), ['2026/12/31~2027/1/1'])
})

test('缺失日期断开折线，合并日期后均线仍按实际天数计算', () => {
  const { document } = setup({
    [`quantilife_${dayKey(-5)}`]: { basics: { steps: 1000 } },
    [`quantilife_${dayKey(-2)}`]: { basics: { steps: 4000 } },
    [`quantilife_${dayKey(-1)}`]: { basics: { steps: 7000 } },
  })
  click(document.querySelector('.preset-btn[data-preset="7"]'))
  const steps = document.querySelector('[data-metric="steps"]')
  assert.equal(steps.querySelector('.chart-line').getAttribute('d').split('M').length - 1, 2)
  click(document.querySelector('#precision-inc'))
  assert.equal(steps.querySelectorAll('.chart-dot').length, 2)
  assert.equal(steps.querySelector('.chart-avg-label').textContent, '均 4000步')
})

test('报告渲染：筛选栏显示记录天数，切换日期更新计数和四个图表分区', () => {
  const { document } = setup()
  const sections = document.querySelectorAll('#report-content > section.section')
  assert.equal(sections.length, 4)
  assert.equal(document.querySelector('.report-overview, .kpi-grid'), null)
  assert.equal(document.querySelector('.preset-btn[data-preset="1"]').getAttribute('aria-pressed'), 'true')
  assert.equal(document.querySelector('.range-picker #report-record-days').textContent, '记录天数 1/1')

  const icons = [...document.querySelectorAll('#report-content svg, #report-content img')]
  click(document.querySelector('.preset-btn[data-preset="7"]'))
  assert.equal(document.querySelector('.preset-btn[data-preset="7"]').getAttribute('aria-pressed'), 'true')
  assert.equal(document.querySelector('.range-picker #report-record-days').textContent, '记录天数 2/7')
  assert.ok(document.querySelectorAll('#report-content svg').length > 0, '应渲染 SVG 图表')
  const date = document.querySelector('[data-metric="steps"] .chart-dot').dataset.tip.split('：')[0]
  const energy = document.querySelector('.report-diet [data-metric="cal"]')
  const nutrients = document.querySelector('.report-diet [data-metric="macros"]')
  assert.equal(energy.querySelectorAll('.chart-series').length, 1)
  assert.equal(nutrients.querySelectorAll('.chart-series').length, 3)
  assert.equal(energy.querySelector('.chart-dot').dataset.tip, `${date}：700kcal`)
  assert.equal(nutrients.querySelector('.chart-dot').dataset.tip, `${date}：100g`)
  assert.equal(document.querySelector('.report-time .chart-dot').dataset.tip, `${date}：7.0h`)
  assert.equal(document.querySelector('.report-mood .chart-dot').dataset.tip, `${date}：2.0`)
  const rankIcon = document.querySelector('.td-bar-item[data-cat="career"] svg')
  click(document.querySelector('#density-inc'))
  click(document.querySelector('#precision-inc'))
  assert.ok(icons.every(icon => icon.isConnected))
  assert.equal(document.querySelector('.td-bar-item[data-cat="career"] svg'), rankIcon)
  assert.equal(document.querySelector('.mood-dist-item[data-mood="great"] .md-count').textContent, '1')
})

test('空区间：没有记录时展示空状态', () => {
  const { document } = setup({})
  assert.equal(document.querySelector('#report-record-days').textContent, '记录天数 0/1')
  assert.equal(document.querySelector('#report-content .empty-state') !== null, true)
  assert.equal(document.querySelectorAll('#report-content section.section').length, 0)
})

test('排行：大类点击下钻到标签排行，返回恢复大类视图', () => {
  const { QL, document } = setup()
  click(document.querySelector('.preset-btn[data-preset="7"]'))
  const cat = QL.resolveTagCategory('编程')
  const row = document.querySelector(`.td-bar-clickable[data-cat="${cat}"]`)
  assert.ok(row, '大类排行应可点击')
  const trend = document.querySelector('.report-time .chart-svg')
  const icons = [...document.querySelectorAll('#report-content svg.ui-icon')]

  click(row)
  assert.equal(document.querySelector('.report-time .chart-svg'), trend)
  assert.ok(icons.length && icons.every(icon => icon.isConnected))
  assert.ok(document.querySelector('.rank-back-btn'), '下钻后应出现返回按钮')
  assert.equal(document.querySelector('.td-bar-clickable'), null, '标签排行不再下钻')
  assert.ok(document.querySelector('.report-rank-bars').textContent.includes('编程'))

  click(document.querySelector('.rank-back-btn'))
  assert.equal(document.querySelector('.report-time .chart-svg'), trend)
  assert.equal(document.querySelector('.rank-back-btn'), null)
  assert.ok(document.querySelector('.td-bar-clickable'))
})

test('并行事项模式：切换后重绘并保留选中状态', () => {
  const { document, window } = setup()
  const legend = document.querySelector('.report-time .chart-legend')
  const radio = document.querySelector('input[name="reportTimeMode"][value="pure"]')
  radio.checked = true
  radio.dispatchEvent(new window.Event('change', { bubbles: true }))

  const checked = document.querySelector('input[name="reportTimeMode"]:checked')
  assert.equal(checked.value, 'pure')
  assert.equal(document.querySelector('.report-time .chart-legend'), legend)
  assert.equal(plain([...document.querySelectorAll('input[name="reportTimeMode"]')].map(el => el.value)).length, 3)
})

test('包含并行以单条连续呈现单一与并行，仅并行按分类或标签组合排行', () => {
  const { document, window } = setup()
  click(document.querySelector('.preset-btn[data-preset="7"]'))
  const careerRow = document.querySelector('.td-bar-item[data-cat="career"]')
  assert.ok(careerRow, '包含并行时大类仍可点击查看详情')
  assert.equal(careerRow.querySelectorAll('.td-bar-track').length, 1, '每个大类只显示一条连续时间条')
  assert.equal(careerRow.querySelectorAll('.td-bar-fill, .td-bar-fill-fused').length, 2, '单一与并行在同一条内连续显示')
  assert.equal(careerRow.querySelectorAll('.td-dual-kind, .bar-text-inner, [data-tooltip]').length, 0,
    '时间条内部不显示单一/并行文字、时长或悬浮提示')
  assert.match(
    careerRow.querySelector('.td-bar-fill-fused').getAttribute('style'),
    /linear-gradient/,
    '跨大类并行应保留混合色，而不是统一套用当前大类的浅色',
  )

  const only = document.querySelector('input[name="reportTimeMode"][value="only"]')
  only.checked = true
  only.dispatchEvent(new window.Event('change', { bubbles: true }))
  const categoryCombination = document.querySelector('.td-combo-item')
  assert.match(categoryCombination.textContent, /学习类.*事业类/, '仅并行顶层按大类组合命名')

  const include = document.querySelector('input[name="reportTimeMode"][value="include"]')
  include.checked = true
  include.dispatchEvent(new window.Event('change', { bubbles: true }))
  click(document.querySelector('.td-bar-item[data-cat="career"]'))
  const detailOnly = document.querySelector('input[name="reportTimeMode"][value="only"]')
  detailOnly.checked = true
  detailOnly.dispatchEvent(new window.Event('change', { bubbles: true }))
  const tagCombination = document.querySelector('.td-combo-item')
  assert.match(tagCombination.textContent, /编程/)
  assert.match(tagCombination.textContent, /阅读/, '大类详情的仅并行按标签组合命名')
})

test('排行条：单一事项模式同样采用无内嵌文字与无悬浮提示的纯净时间条', () => {
  const { document, window } = setup()
  click(document.querySelector('.preset-btn[data-preset="7"]'))
  const pure = document.querySelector('input[name="reportTimeMode"][value="pure"]')
  pure.checked = true
  pure.dispatchEvent(new window.Event('change', { bubbles: true }))

  const careerRow = document.querySelector('.td-bar-item[data-cat="career"]')
  assert.ok(careerRow)
  assert.equal(careerRow.querySelectorAll('.td-bar-fill').length, 1)
  assert.equal(careerRow.querySelectorAll('.td-bar-fill-fused, .bar-text-inner, [data-tooltip]').length, 0,
    '单一事项模式不显示并行段、条内数值或悬浮提示')
  assert.equal(careerRow.querySelector('.td-bar-value').textContent.trim(), '3h')
})
