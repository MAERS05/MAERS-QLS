import { metadata as svcMetadata } from '../../common/js/core.js'
import { dom as svcDom } from '../../common/js/dom.js'
import { ui as svcUi } from '../../common/js/ui.js'

const svcDietView = {}
export const dietView = svcDietView

/** MAERS QuantiLife — 饮食清单与食物编辑器。 */
const $ = svcDom.$
const html = svcDom.html
const normalizeDietItem = svcMetadata.normalizeDietItem

const MACROS = [
  { key: 'carb', label: '碳水', unit: 'g' },
  { key: 'protein', label: '蛋白质', unit: 'g' },
  { key: 'fat', label: '脂肪', unit: 'g' },
  { key: 'cal', label: '热量', unit: 'kcal' },
]

const listEl = $('#food-list')
const foodHeader = $('#food-header')
const foodEmpty = $('#food-empty')
const summaryEl = $('#diet-summary')
const addButton = $('#add-food-btn')
const dialog = $('#food-editor-dialog')
const editorTitle = $('#food-editor-title')
const deleteButton = $('#food-editor-delete')
const nameInput = $('#food-editor-name')
const macroInputs = Object.fromEntries(MACROS.map(({ key }) => [key, $(`#food-editor-${key}`)]))
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
let foodItems = []
let editing = null

const notifyChange = () => svcDietView.diet.onChange?.()
const hasNutrition = item => MACROS.some(({ key }) => item[key] !== 0)
const hasFood = item => item.name.trim() !== '' || hasNutrition(item)
const foodName = item => item.name.trim() || '未命名食物'
const formatValue = value => Number.isFinite(value) ? numberFormat.format(value) : '—'

function renderFoodItem({ id }) {
  return html`
    <button type="button" class="food-item btn" data-variant="ghost" data-idx="${id}" aria-haspopup="dialog"
      aria-controls="food-editor-dialog">
      <span class="food-item-name"></span>
      ${MACROS.map(({ key, label, unit }) => html`
        <span class="food-item-macro food-macro-${key}">
          <span class="food-macro-label">${label}</span>
          <span class="food-macro-value"></span>
          <span class="food-macro-unit">${unit}</span>
        </span>`)}
      <svg class="ui-icon food-item-chevron" aria-hidden="true"><use href="#qls-icon-chevron-right" /></svg>
    </button>`
}

function updateFoodItem(row, { item }) {
  const name = foodName(item)
  const label = name + '，' + MACROS.map(({ key, label, unit }) => `${label} ${formatValue(item[key])} ${unit}`).join('，')
  if (row.getAttribute('aria-label') === label) return
  row.title = name
  row.setAttribute('aria-label', label)
  $('.food-item-name', row).textContent = name
  for (const { key } of MACROS) {
    $(`.food-macro-${key} .food-macro-value`, row).textContent = formatValue(item[key])
  }
}

function renderFoodList() {
  const items = foodItems.map((item, index) => ({ id: String(index), item }))
  svcDom.syncRows(listEl, items, { key: 'idx', render: renderFoodItem, update: updateFoodItem })
  const empty = foodItems.length === 0
  foodHeader.hidden = empty
  foodEmpty.hidden = !empty
  summaryEl.hidden = empty

  for (const { key } of MACROS) {
    const sum = foodItems.reduce((total, item) => total + (item[key] || 0), 0)
    $(`#sum-${key}`).textContent = key === 'cal' ? Math.round(sum) : sum.toFixed(1)
  }
}

function openEditor(index = null) {
  const item = index === null ? normalizeDietItem() : foodItems[index]
  if (!item) return
  editing = { index, original: index === null ? null : JSON.stringify(item) }
  editorTitle.textContent = index === null ? '添加食物' : '编辑食物'
  nameInput.value = item.name
  for (const { key } of MACROS) macroInputs[key].value = item[key] || ''
  deleteButton.hidden = index === null
  svcUi.openDialog(dialog)
}

function isCurrentItem() {
  if (!editing) return false
  if (editing.index === null || JSON.stringify(foodItems[editing.index]) === editing.original) return true
  svcUi.showToast('这项饮食记录已更新，请重新打开后编辑')
  return false
}

function readNutrition() {
  return Object.fromEntries(MACROS.map(({ key }) => [key, Number(macroInputs[key].value)]))
}

function finishEditor(focusIndex = null) {
  renderFoodList()
  svcUi.closeDialog(dialog)
  notifyChange()
  const target = focusIndex === null ? addButton : listEl.querySelector(`[data-idx="${focusIndex}"]`)
  const focusTarget = target || addButton
  focusTarget.focus({ preventScroll: true })
}

$('#food-editor-form').addEventListener('input', event => {
  if (![macroInputs.carb, macroInputs.protein, macroInputs.fat].includes(event.target)) return
  const { carb, protein, fat } = readNutrition()
  const total = Math.round(carb * 4 + protein * 4 + fat * 9)
  macroInputs.cal.value = Number.isFinite(total) && total > 0 ? total : ''
})

$('#food-editor-form').addEventListener('submit', event => {
  event.preventDefault()
  if (!isCurrentItem()) return
  const name = nameInput.value.trim()
  const nutrition = readNutrition()
  if (Object.values(nutrition).some(value => !Number.isFinite(value) || value < 0)) {
    svcUi.showToast('请输入有效的饮食数值')
    return
  }
  const item = normalizeDietItem({ name, ...nutrition })
  if (!hasFood(item)) {
    svcUi.showToast('请输入食物名称或营养数值')
    return
  }
  if (!item.name) item.name = '未命名食物'
  const index = editing.index ?? foodItems.length
  foodItems[index] = item
  finishEditor(index)
})

deleteButton.addEventListener('click', () => {
  if (!isCurrentItem() || editing.index === null) return
  const item = foodItems[editing.index]
  if (!confirm(`确定删除「${foodName(item)}」？`)) return
  foodItems.splice(editing.index, 1)
  listEl.children[editing.index].remove()
  for (let i = editing.index; i < listEl.children.length; i++) listEl.children[i].dataset.idx = String(i)
  finishEditor()
})

listEl.addEventListener('click', event => {
  const item = event.target.closest('[data-idx]')
  if (item) openEditor(Number(item.dataset.idx))
})
addButton.addEventListener('click', () => openEditor())
$('#food-editor-close').addEventListener('click', () => svcUi.closeDialog(dialog))
$('#food-editor-cancel').addEventListener('click', () => svcUi.closeDialog(dialog))
svcUi.bindDialog(dialog, { onClose: () => { if (!dialog.open) editing = null } })

svcDietView.diet = {
  getItems: () => foodItems.map(normalizeDietItem),
  setItems: items => {
    const next = (items || []).map(normalizeDietItem).filter(hasFood)
    if (JSON.stringify(next) === JSON.stringify(foodItems)) return
    foodItems = next
    renderFoodList()
  },
  clear: () => { foodItems = []; renderFoodList() },
  onChange: null,
}
