import { expectations as svcExpectations } from './expectation-store.js'
import { reportAggregator as svcReportAggregator } from './report-aggregator.js'
import { bridge as svcBridge } from '../../common/js/bridge.js'
import { metadata as svcMetadata } from '../../common/js/core.js'
import { dom as svcDom } from '../../common/js/dom.js'
import { storageState as svcStorageState } from '../../common/js/idb-store.js'
import { planningTemplates as svcPlanningTemplates } from '../../common/js/planning-templates.js'
import { storage as svcStorage } from '../../common/js/store.js'
import { ui as svcUi } from '../../common/js/ui.js'

const svcExpectationView = {}
export const expectationView = svcExpectationView

/**
 * MAERS QuantiLife — 期望设定面板 (expectations.js)
 * 交互约定：打开面板时载入草稿，增删行仅修改草稿；只有「保存期望」才持久化，「取消」/Esc 放弃修改。
 */

const $ = svcDom.$
const html = svcDom.html
const TIME_META = svcMetadata.TIME_META
const TIME_KEYS = svcMetadata.TIME_KEYS
const MOOD_META = svcMetadata.MOOD_META
const MOOD_KEYS = svcMetadata.MOOD_KEYS
const normalizeDietItem = svcMetadata.normalizeDietItem

const dlg = $('#exp-overlay')
const body = $('#exp-body')
const openBtn = $('#exp-open-btn')
let draft = null
let editorBase = null
let syncTarget = null

const round2 = (v) => Math.round(v * 100) / 100
const numOrEmpty = (v) => (v ? round2(v) : '')

const BASIC_FIELDS = [
  { key: 'steps', label: '步数', unit: '步',   step: 500 },
  { key: 'sleep', label: '睡眠', unit: 'h',    step: 0.5 },
  { key: 'water', label: '饮水', unit: 'ml',   step: 100 },
]
const DIET_FIELDS = [
  { key: 'carb',    label: '碳水', unit: 'g' },
  { key: 'protein', label: '蛋白', unit: 'g' },
  { key: 'fat',     label: '脂肪', unit: 'g' },
  { key: 'cal',     label: '热量', unit: 'kcal' },
]

// ── 渲染 ──────────────────────────────────────────────
function buildBasics(exp) {
  return html`
    <section class="exp-section" aria-labelledby="exp-sec-basics">
      <h3 class="exp-sec-title" id="exp-sec-basics">基础指标期望</h3>
      <div class="exp-basic-list">
        ${BASIC_FIELDS.map(({ key, label, unit, step }) => html`
          <div class="exp-basic-row">
            <label for="exp-${key}">${label}</label>
            <input id="exp-${key}" data-target="${key}" type="number" value="${exp[key] || ''}" min="0" step="${step}">
            <span class="exp-u">${unit}</span>
          </div>`)}
      </div>
    </section>`
}

function buildDiet(exp) {
  return html`
    <section class="exp-section" aria-labelledby="exp-sec-diet">
      <h3 class="exp-sec-title" id="exp-sec-diet">饮食期望</h3>
      <div class="exp-diet-targets" role="group" aria-label="饮食合计">
        ${DIET_FIELDS.map(({ key, label, unit }) => html`
          <div class="exp-basic-row">
            <label for="exp-${key}">${label}</label>
            <output id="exp-${key}" data-total="${key}"></output>
            <span class="exp-u">${unit}</span>
          </div>`)}
      </div>
      <div class="exp-food-header" aria-hidden="true">
        <span>食物名称</span>${DIET_FIELDS.map(f => html`<span>${f.label}</span>`)}
      </div>
      <div id="exp-diet-list">
        ${exp.diet.map((item, i) => html`
          <div class="exp-food-row" data-di="${i}">
            <input class="exp-fi exp-fi-name" data-field="name" value="${item.name}"
              aria-label="第 ${i + 1} 项食物名称" autocomplete="off">
            ${DIET_FIELDS.map(f => html`
              <input class="exp-fi exp-fi-num" data-field="${f.key}" type="number" value="${item[f.key] || ''}" min="0"
                aria-label="第 ${i + 1} 项${f.label}">`)}
            <button type="button" class="exp-food-del" data-action="del-food" aria-label="删除第 ${i + 1} 项食物">×</button>
          </div>`)}
      </div>
      <button type="button" class="exp-add-btn" data-action="add-food">+ 添加食物</button>
    </section>`
}

function buildTime(exp) {
  return html`
    <section class="exp-section" aria-labelledby="exp-sec-time">
      <div class="exp-sec-title exp-sec-title-row">
        <h3 class="exp-sec-heading" id="exp-sec-time">时间分配期望</h3>
        <button type="button" class="exp-sync-btn" data-action="sync"></button>
      </div>
      <div id="exp-time-cats">
        ${TIME_KEYS.map(k => {
          const meta = TIME_META[k]
          const tdata = exp.time[k]
          return html`
            <div class="exp-time-cat collapsed" data-tk="${k}">
              <div class="exp-time-cat-header" data-action="toggle-cat">
                <span class="exp-time-dot" style="--dot-color:${meta.color}" aria-hidden="true"></span>
                <span class="exp-time-cat-label" id="exp-cat-label-${k}">${meta.label}</span>
                <input class="exp-time-total" data-cat-total type="number" value="${numOrEmpty(tdata.hours)}"
                  min="0" max="24" step="0.5" aria-labelledby="exp-cat-label-${k}">
                <span class="exp-ti-unit">h</span>
                <button type="button" class="exp-cat-toggle" data-action="toggle-cat" aria-expanded="false"
                  aria-controls="exp-ti-wrap-${k}" aria-label="展开${meta.label}事项">▼</button>
              </div>
              <div class="exp-time-items-wrap" id="exp-ti-wrap-${k}">
                <div class="exp-time-items">
                  ${tdata.items.map((it, i) => html`
                    <div class="exp-time-item" data-ii="${i}">
                      <input class="exp-ti-name" data-field="label" value="${it.label}"
                        aria-label="${meta.label}第 ${i + 1} 项名称" autocomplete="off">
                      <input class="exp-ti-h" data-field="hours" type="number" value="${numOrEmpty(it.hours)}"
                        min="0" max="24" step="0.5" aria-label="${meta.label}第 ${i + 1} 项时长">
                      <span class="exp-ti-unit">h</span>
                      <button type="button" class="exp-ti-del" data-action="del-item" aria-label="删除${meta.label}第 ${i + 1} 项">×</button>
                    </div>`)}
                </div>
                <button type="button" class="exp-add-ti" data-action="add-item">+ 添加事项</button>
              </div>
            </div>`
        })}
      </div>
    </section>`
}

function buildMood(exp) {
  return html`
    <section class="exp-section" aria-labelledby="exp-sec-mood">
      <h3 class="exp-sec-title" id="exp-sec-mood">心情期望</h3>
      <div class="exp-mood-row" role="radiogroup" aria-labelledby="exp-sec-mood">
        ${MOOD_KEYS.map(k => html`
          <button type="button" class="exp-mood-btn${exp.mood === k ? ' selected' : ''}" data-action="mood" data-mood="${k}"
            role="radio" aria-checked="${String(exp.mood === k)}">
            <span class="exp-mood-label">${MOOD_META[k].label}</span>
          </button>`)}
      </div>
    </section>`
}

/** 重绘面板并保留各分类展开状态 */
function render() {
  const expanded = new Set([...body.querySelectorAll('.exp-time-cat:not(.collapsed)')].map(el => el.dataset.tk))
  svcDom.setHTML(body, html`${buildBasics(draft)}${buildDiet(draft)}${buildTime(draft)}${buildMood(draft)}`)
  updateDietTotals(draft.diet)
  updateSyncLabel()
  expanded.forEach(k => setCatExpanded(body.querySelector(`.exp-time-cat[data-tk="${k}"]`), true))
}

function updateSyncLabel() {
  const button = $('[data-action="sync"]', body)
  const synced = syncTarget && JSON.stringify(draft) === JSON.stringify(syncTarget.expected)
  const text = `同步模板·${synced ? syncTarget.name : '未同步'}`
  button.disabled = !syncTarget
  if (button.textContent !== text) {
    button.textContent = text
    button.title = text
  }
}

function setCatExpanded(catEl, open) {
  if (!catEl) return
  catEl.classList.toggle('collapsed', !open)
  catEl.querySelector('.exp-cat-toggle').setAttribute('aria-expanded', String(open))
}

function readDiet() {
  return [...body.querySelectorAll('.exp-food-row')].map(row => normalizeDietItem({
    name: row.querySelector('[data-field="name"]').value,
    ...Object.fromEntries(DIET_FIELDS.map(({ key }) =>
      [key, parseFloat(row.querySelector(`[data-field="${key}"]`).value) || 0])),
  }))
}

function dietTotals(diet) {
  const totals = svcReportAggregator.reportAggregator.dietTotals({ diet })
  return Object.fromEntries(DIET_FIELDS.map(({ key }) => [key, round2(totals[key])]))
}

function updateDietTotals(diet) {
  for (const [key, value] of Object.entries(dietTotals(diet))) {
    body.querySelector(`[data-total="${key}"]`).textContent = value
  }
}

// ── 草稿同步：将表单当前值写回 draft ─────────────────
function collect() {
  for (const input of body.querySelectorAll('[data-target]')) {
    draft[input.dataset.target] = parseFloat(input.value) || 0
  }
  draft.diet = readDiet()
  TIME_KEYS.forEach(k => {
    const cat = body.querySelector(`.exp-time-cat[data-tk="${k}"]`)
    draft.time[k] = {
      hours: parseFloat(cat.querySelector('[data-cat-total]').value) || 0,
      items: [...cat.querySelectorAll('.exp-time-item')].map(row => ({
        label: row.querySelector('[data-field="label"]').value,
        hours: parseFloat(row.querySelector('[data-field="hours"]').value) || 0,
      })),
    }
  })
  return draft
}

// ── 操作表 ────────────────────────────────────────────
const ACTIONS = {
  'toggle-cat': (el) => {
    const cat = el.closest('.exp-time-cat')
    setCatExpanded(cat, cat.classList.contains('collapsed'))
  },
  'mood': (el) => {
    body.querySelectorAll('.exp-mood-btn').forEach(b => {
      const on = b === el
      b.classList.toggle('selected', on)
      b.setAttribute('aria-checked', String(on))
    })
    draft.mood = el.dataset.mood
    updateSyncLabel()
  },
  'add-food': () => {
    collect().diet.push(normalizeDietItem())
    render()
    body.querySelector('.exp-food-row:last-child')?.scrollIntoView?.({ block: 'nearest' })
  },
  'del-food': (el) => {
    const row = el.closest('.exp-food-row')
    const idx = Number(row.dataset.di)
    const name = row.querySelector('[data-field="name"]')?.value?.trim() || `第 ${idx + 1} 项`
    if (!confirm(`确定删除「${name}」？`)) return
    collect().diet.splice(idx, 1)
    render()
  },
  'add-item': (el) => {
    const k = el.closest('.exp-time-cat').dataset.tk
    collect().time[k].items.push({ label: '', hours: 0 })
    render()
    body.querySelector(`.exp-time-cat[data-tk="${k}"] .exp-time-item:last-child`)?.scrollIntoView?.({ block: 'nearest' })
  },
  'del-item': (el) => {
    const k = el.closest('.exp-time-cat').dataset.tk
    const row = el.closest('.exp-time-item')
    const idx = Number(row.dataset.ii)
    const name = row.querySelector('[data-field="label"]').value.trim() || `${TIME_META[k].label}第 ${idx + 1} 项`
    if (!confirm(`确定删除「${name}」？`)) return
    collect().time[k].items.splice(idx, 1)
    render()
  },
  'sync': () => {
    if (!syncTarget) return
    svcBridge.syncIdealToQLExpectations(collect())
    draft = svcExpectations.normalizeExpectations(draft)
    refreshTemplate(draft)
    render()
    svcUi.showToast('已同步时间分配，保存期望后生效')
  },
}

body.addEventListener('input', e => {
  if (!draft || !e.target.matches('input')) return
  collect()
  if (e.target.matches('.exp-fi-num')) updateDietTotals(draft.diet)
  updateSyncLabel()
})

body.addEventListener('click', e => {
  // 分类合计输入框位于可点击的分类头内，点击输入框不触发折叠
  if (e.target.closest('input')) return
  const el = e.target.closest('[data-action]')
  if (el) ACTIONS[el.dataset.action]?.(el)
})

// ── 面板开关 ──────────────────────────────────────────
function openPanel() {
  editorBase = svcStorage.store.getCommitted(svcMetadata.EXPECTATIONS_KEY, null)
  draft = svcExpectations.normalizeExpectations(editorBase) || svcExpectations.normalizeExpectations({})
  refreshTemplate(draft)
  if (!syncTarget) {
    draft = null
    svcUi.showToast('请先创建自定义模板')
    return
  }
  render()
  svcUi.openDialog(dlg)
}

const closePanel = () => svcUi.closeDialog(dlg)

function refreshTemplate(baseline = syncTarget?.expected ?? draft) {
  const map = svcStorage.store.get(svcMetadata.TIMEBLOCK_KEY, null)
  const active = svcPlanningTemplates.active(map)
  if (active) openBtn.setAttribute('aria-haspopup', 'dialog')
  else openBtn.removeAttribute('aria-haspopup')
  // 时间来自模板，其余目标以打开面板或上次同步时的值为准。
  syncTarget = active && baseline
    ? { name: active.name, expected: svcPlanningTemplates.expectations(map, baseline) }
    : null
  if (dlg.open) updateSyncLabel()
}

svcStorageState.onStorageReady(refreshTemplate)
svcStorage.onStoreChange(keys => { if (keys.includes(svcMetadata.TIMEBLOCK_KEY)) refreshTemplate() })

async function saveAndClose() {
  const values = collect()
  const totals = dietTotals(values.diet)
  if (!svcExpectations.saveExpectations({ ...values, ...totals }, { base: editorBase })) return
  if (svcStorage.store.mode === 'indexeddb') {
      try { await svcStorage.store.flush() } catch { return }
    }
  svcUi.showToast('期望已保存')
  closePanel()
}

svcUi.bindDialog(dlg, { onClose: () => {
  if (dlg.open) return
  draft = null
  syncTarget = null
} })
openBtn.addEventListener('click', openPanel)
$('#exp-close').addEventListener('click', closePanel)
$('#exp-cancel').addEventListener('click', closePanel)
$('#exp-save').addEventListener('click', saveAndClose)
