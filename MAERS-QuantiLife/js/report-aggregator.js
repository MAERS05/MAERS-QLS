import { records as svcRecords } from './records.js'
import { timeStats as svcTimeStats } from './time-stats.js'
import { metadata as svcMetadata } from '../../common/js/core.js'
import { dates as svcDates } from '../../common/js/date-utils.js'

const svcReportAggregator = {}
export const reportAggregator = svcReportAggregator

/**
 * MAERS QuantiLife — 报告纯数据聚合引擎 (report-aggregator.js)
 * 负责：单日饮食汇总、时间段分桶聚合 (buildBuckets)、全量统计与单一/并行事项拆解 (totalAgg)
 */

const TIME_KEYS = svcMetadata.TIME_KEYS
const MOOD_META = svcMetadata.MOOD_META
const MOOD_KEYS = svcMetadata.MOOD_KEYS
const getDaysInRange = svcDates.getDaysInRange
const loadDayData = svcRecords.loadDayData

const sum = (arr) => arr.reduce((a, b) => a + b, 0)
const avg = (arr) => (arr.length ? sum(arr) / arr.length : null)
// 数值输入留空时存为 0。心情的 0 分是有效记录，单独计算。
const avgRecorded = (values) => avg(values.filter(value => value > 0))
const emptyMoods = () => Object.fromEntries(MOOD_KEYS.map(k => [k, 0]))
const loadRecords = days => days.map(loadDayData).filter(data => data && !svcRecords.isDataEmpty(data))

/** 计算单条记录的饮食汇总（loadDayData 已完成条目规范化） */
function dietTotals(data) {
  const items = data?.diet || []
  return {
    cal:     sum(items.map(f => f.cal)),
    carb:    sum(items.map(f => f.carb)),
    protein: sum(items.map(f => f.protein)),
    fat:     sum(items.map(f => f.fat)),
  }
}

/** 每项指标只使用该项有值的日期，分桶和区间汇总共用同一口径。 */
function averageMetrics(records) {
  const diets = records.map(dietTotals)
  return {
    steps:   avgRecorded(records.map(r => r.basics.steps)),
    sleep:   avgRecorded(records.map(r => r.basics.sleep)),
    water:   avgRecorded(records.map(r => r.basics.water)),
    cal:     avgRecorded(diets.map(d => d.cal)),
    carb:    avgRecorded(diets.map(d => d.carb)),
    protein: avgRecorded(diets.map(d => d.protein)),
    fat:     avgRecorded(diets.map(d => d.fat)),
  }
}

/** 按指定精度构建分桶趋势序列与跨年标记 */
function buildBuckets(start, end, precision = 1) {
  const days = getDaysInRange(start, end)
  const buckets = []
  const spanYears = end.getFullYear() !== start.getFullYear()
  const spanMonths = spanYears || end.getMonth() !== start.getMonth()
  const axisDate = d => spanMonths ? `${d.getMonth() + 1}/${d.getDate()}` : String(d.getDate())
  const pointDate = d => spanYears ? `${d.getFullYear()}/${axisDate(d)}` : axisDate(d)

  const yearMarkers = []
  let lastYearSeen = null

  for (let i = 0; i < days.length; i += precision) {
    const slice = days.slice(i, i + precision)
    const first = slice[0], last = slice[slice.length - 1]
    const yr = first.getFullYear()
    if (spanYears && yr !== lastYearSeen) {
      yearMarkers.push({ index: buckets.length, year: yr })
      lastYearSeen = yr
    }
    let label = axisDate(first)
    let tipDate = pointDate(first)
    if (slice.length > 1) {
      label += `~${last.getDate()}`
      tipDate += `~${pointDate(last)}`
    }

    const records = loadRecords(slice)
    if (records.length === 0) {
      buckets.push({ label, tipDate, recordDays: 0, time: {}, timePure: {}, timeFused: {}, moods: {} })
      continue
    }

    const moods = emptyMoods()
    records.forEach(r => { if (r.mood) moods[r.mood]++ })
    const moodScores = records.filter(r => r.mood).map(r => MOOD_META[r.mood].score)

    // 包含并行时，先合计当天时长，再按有记录的天数取均值。
    const byDay = records.map(r => svcTimeStats.computeTimeCategoryTotals(r.timeEvents))
    const time = {}, timePure = {}, timeFused = {}
    for (const k of TIME_KEYS) {
      time[k] = avgRecorded(byDay.map((day, i) => day[k].pure + day[k].fused || records[i].time[k]))
      timePure[k] = avgRecorded(byDay.map(day => day[k].pure))
      timeFused[k] = avgRecorded(byDay.map(day => day[k].fused))
    }

    buckets.push({
      label, tipDate,
      recordDays: records.length,
      moodScore: avg(moodScores),
      ...averageMetrics(records),
      time, timePure, timeFused,
      moods,
    })
  }
  return { buckets, yearMarkers }
}

/** 计算日期区间内的全量统计、大类与标签排行数据 */
function totalAgg(start, end) {
  const days = getDaysInRange(start, end)
  const records = loadRecords(days)
  const metrics = averageMetrics(records)
  const timeSums = Object.fromEntries(TIME_KEYS.map(k => [k, 0]))
  const timeAgg = svcTimeStats.aggregateTimeEvents()
  const moods = emptyMoods()
  records.forEach(data => {
    TIME_KEYS.forEach(k => { timeSums[k] += data.time[k] || 0 })
    if (data.mood) moods[data.mood]++

    svcTimeStats.aggregateTimeEvents(data.timeEvents, timeAgg, { date: data.date })
  })

  return {
    totalDays: days.length, recordDays: records.length, timeSums, moods,
    tagStats: timeAgg.tagStats,
    catStats: timeAgg.catStats,
    fusedEvents: timeAgg.fusedEvents,
    avgSteps:   metrics.steps,
    avgSleep:   metrics.sleep,
    avgWater:   metrics.water,
    avgCal:     metrics.cal,
    avgCarb:    metrics.carb,
    avgProtein: metrics.protein,
    avgFat:     metrics.fat,
  }
}

svcReportAggregator.reportAggregator = { dietTotals, buildBuckets, totalAgg }
