import { quantiTags as svcQuantiTags } from './tags.js'
import { timeStats as svcTimeStats } from './time-stats.js'
import { widgets as svcWidgets } from '../../MAERS-Schedule/js/widgets.js'
import { metadata as svcMetadata } from '../../common/js/core.js'
import { dates as svcDates } from '../../common/js/date-utils.js'
import { dom as svcDom } from '../../common/js/dom.js'
import { storage as svcStorage } from '../../common/js/store.js'
import { ui as svcUi } from '../../common/js/ui.js'

const svcTimeDetail = {}
export const timeDetail = svcTimeDetail

/**
 * MAERS QuantiLife — 时间分配汇总与标签库管理 (time-detail.js)
 */

const $ = svcDom.$
const html = svcDom.html
const TIME_KEYS = svcMetadata.TIME_KEYS
const TIME_META = svcMetadata.TIME_META
const catIcon = svcDom.catIcon
const fmtH = svcDates.fmtH
const computeTimeCategoryTotals = svcTimeStats.computeTimeCategoryTotals

// ── 模块状态 ─────────────────────────────────────────
let timeEvents = []
const isEvFused = (ev) => (ev.tags || []).length > 1 || !!ev._isParallel
const includeFusion = () => $('#td-fusion-toggle').checked

// ── 更新记录页的分类时长与总计 ─────────────
function updateAllSummaries() {
  const allocated = timeEvents.filter(ev => ev.tags?.length)
  const totals = computeTimeCategoryTotals(allocated)
  const withFused = includeFusion()

  TIME_KEYS.forEach(k => {
    const el = $(`#slot-summary-${k}`)
    const t = totals[k]
    const isEmpty = t.pure === 0 && t.fused === 0
    el.classList.toggle('is-empty', isEmpty)
    svcDom.setHTML(el, isEmpty
      ? html`—`
      : (withFused && t.fused > 0
          ? html`${fmtH(t.pure)}<span class="slot-fused-plus">+${fmtH(t.fused)}</span>`
          : html`${fmtH(t.pure)}`))
  })

  const totalPure  = allocated.reduce((s, ev) => s + (isEvFused(ev) ? 0 : (ev.h || 0)), 0)
  const totalFused = allocated.reduce((s, ev) => s + (isEvFused(ev) ? (ev.h || 0) : 0), 0)
  const showFused = withFused && totalFused > 0

  const totalEl = $('#time-total')
  svcDom.setHTML(totalEl, html`已分配 <span>${fmtH(totalPure)}</span>${showFused ? html`+<span class="slot-fused-plus">${fmtH(totalFused)}</span>` : ''} / 24h`)
  totalEl.classList.toggle('over-24', totalPure > 24)
}

const tdDialog = $('#time-detail-overlay')
const tagSelector = $('#td-tag-selector')
const tagEditor = $('#tag-editor-dialog')
const tagName = $('#tag-editor-name')
const tagCategory = $('#tag-editor-category')
const saveButton = $('#tag-editor-save')
const deleteButton = $('#tag-editor-delete')
let editingTag = null

function openTagManageView() {
  if (!tagSelector.firstElementChild) mountTagSelector()
  syncTagChips()
  svcUi.openDialog(tdDialog, { focus: '#td-back' })
}

svcUi.bindDialog(tdDialog, { onClose: updateAllSummaries })

// 分类标题、图标和输入框只创建一次，只更新有变化的标签。
function mountTagSelector() {
  svcDom.setHTML(tagSelector, html`${TIME_KEYS.map(k => {
    const m = TIME_META[k]
    return html`
      <div class="tag-cat-group">
        <button type="button" class="tag-cat-header" data-cat="${k}" aria-expanded="false" aria-controls="tag-cat-body-${k}">
          <span>${catIcon(k, 15)} ${m.label}</span>
          <span class="td-chevron" aria-hidden="true">▼</span>
        </button>
        <div class="tag-cat-body" id="tag-cat-body-${k}" data-cat="${k}">
          <div class="tag-chip-list" style="--chip-color:${m.color}"></div>
          <div class="tag-add-inline">
            <input type="text" class="tag-add-input" id="new-tag-${k}" aria-label="为${m.label}添加新标签" autocomplete="off" />
            <button type="button" class="add-new-tag-btn" data-add-cat="${k}">添加</button>
          </div>
        </div>
      </div>`
  })}`)
}

function renderTagChip({ id, name, category }) {
  return html`<button type="button" class="td-tag-chip-btn" data-id="${id}" data-edit-tag="${id}"
    aria-haspopup="dialog" aria-controls="tag-editor-dialog" title="编辑标签" aria-label="编辑标签 ${name}，${TIME_META[category].label}">
    ${catIcon(category, 14)}<span>${name}</span>
    <svg class="ui-icon" aria-hidden="true"><use href="#qls-icon-pencil" /></svg>
  </button>`
}

function syncTagChips() {
  const groups = Object.fromEntries(TIME_KEYS.map(key => [key, []]))
  for (const tag of svcQuantiTags.listTags()) groups[tag.category].push(tag)
  for (const key of TIME_KEYS) {
    svcDom.syncRows($(`#tag-cat-body-${key} .tag-chip-list`), groups[key], { render: renderTagChip })
  }
}

svcStorage.onStoreChange(keys => {
  if (!keys.includes(svcMetadata.TAGS_KEY)) return
  if (tagSelector.firstElementChild) syncTagChips()
  updateAllSummaries()
})

// ── 事件绑定与容器级事件委托 ─────────────────────────
function setTagGroupOpen(header, open) {
  header.setAttribute('aria-expanded', String(open))
  header.querySelector('.td-chevron').classList.toggle('open', open)
  $(`#tag-cat-body-${header.dataset.cat}`).classList.toggle('open', open)
}

async function addTag(cat) {
  const input = $(`#new-tag-${cat}`)
  const value = input.value
  const newTag = value.trim()
  if (!newTag || !svcQuantiTags.saveTag(newTag, cat)) return
  syncTagChips()
  setTagGroupOpen($(`.tag-cat-header[data-cat="${cat}"]`, tagSelector), true)
  if (svcStorage.store.mode === 'indexeddb') {
    try { await svcStorage.store.flush() } catch { return }
  }
  if (input.value === value) input.value = ''
}

function openTagEditor(id) {
  editingTag = svcQuantiTags.listTags().find(tag => tag.id === id)
  if (!editingTag) return
  tagName.value = editingTag.name
  svcWidgets.renderCategorySwatches(tagCategory, editingTag.category)
  svcUi.openDialog(tagEditor)
}

svcWidgets.bindCategorySwatches(tagCategory)
svcUi.bindDialog(tagEditor, { onClose: () => { editingTag = null } })
$('#tag-editor-cancel').addEventListener('click', () => svcUi.closeDialog(tagEditor))
deleteButton.addEventListener('click', () => commitTagChange(true))
$('#tag-editor-form').addEventListener('submit', event => {
  event.preventDefault()
  commitTagChange(false)
})

async function commitTagChange(remove) {
  const original = editingTag
  if (!original || saveButton.disabled) return
  const name = remove ? original.name : tagName.value.trim()
  const category = remove ? original.category : svcWidgets.getSwatchCategory(tagCategory)
  if (!name) { svcUi.showToast('请输入标签名称'); return }
  if (svcQuantiTags.TAG_META[original.id] !== original.category) {
    svcUi.showToast('标签已更新，请重新打开后编辑')
    return
  }
  if (!remove && name === original.name && category === original.category) return svcUi.closeDialog(tagEditor)
  const label = `「${original.name}」（${TIME_META[original.category].label}）`
  const message = remove
    ? `删除${label}会改变统计数据，并解除计时源和任务与该标签的关联。确定删除？`
    : `将${label}改为「${name}」（${TIME_META[category].label}）会改变统计数据。确定保存？`
  if (!confirm(message)) return
  const accepted = remove ? svcQuantiTags.deleteTag(original.id) : svcQuantiTags.editTag(original.id, name, category)
  if (!accepted) return
  if (svcStorage.store.mode === 'indexeddb') {
    saveButton.disabled = deleteButton.disabled = true
    try { await svcStorage.store.flush() } catch { return }
    finally { saveButton.disabled = deleteButton.disabled = false }
  }
  syncTagChips()
  if (editingTag !== original) return
  svcUi.closeDialog(tagEditor)
  const header = $(`.tag-cat-header[data-cat="${category}"]`, tagSelector)
  setTagGroupOpen(header, true)
  if (remove) return header.focus({ preventScroll: true })
  const target = svcQuantiTags.listTags().find(tag => tag.name === name && tag.category === category)
  const button = [...$(`#tag-cat-body-${category}`).querySelectorAll('[data-edit-tag]')].find(el => el.dataset.editTag === target?.id)
  button?.focus({ preventScroll: true })
  button?.scrollIntoView({ block: 'nearest' })
}

tagSelector.addEventListener('click', e => {
  const hdr = e.target.closest('.tag-cat-header')
  if (hdr) {
    setTagGroupOpen(hdr, hdr.getAttribute('aria-expanded') !== 'true')
    return
  }

  const editBtn = e.target.closest('[data-edit-tag]')
  if (editBtn) return openTagEditor(editBtn.dataset.editTag)

  const addBtn = e.target.closest('[data-add-cat]')
  if (addBtn) addTag(addBtn.dataset.addCat)
})
// 在输入框内按 Enter 直接添加
tagSelector.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.classList.contains('tag-add-input')) return
  e.preventDefault()
  addTag(e.target.id.replace('new-tag-', ''))
})

$('#td-open-btn').addEventListener('click', openTagManageView)
$('#td-back').addEventListener('click', () => svcUi.closeDialog(tdDialog))

$('#td-fusion-toggle').addEventListener('change', updateAllSummaries)

// ── 暴露公共接口 ─────────────────────────────────────
svcTimeDetail.timeDetail = {
  getEvents: () => timeEvents.map(ev => ({ ...ev })),
  setEventsFromDayData: (data) => {
    timeEvents = Array.isArray(data?.timeEvents) ? data.timeEvents.map(ev => ({ ...ev })) : []
    updateAllSummaries()
  },
  clear: () => {
    timeEvents = []
    updateAllSummaries()
  },
}
