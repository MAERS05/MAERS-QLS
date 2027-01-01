import { metadata as svcMetadata } from './core.js'
import { dayRecords as svcDayRecords } from './day-record.js'
import { storage as svcStorage } from './store.js'
import { normalizeTagMap, remapTagReferences, tagReference } from './tag-model.js'
import { timerProjection as svcTimerProjection } from './timer-events.js'

const svcTagRepository = {}
export const tagRepository = svcTagRepository

/** MAERS QLS — 两个子系统共用的标签仓库；缓存由存储版本控制。 */
let version, cached = {}
function changeCatalog(tags, edit) {
  if (!Object.hasOwn(tags, edit.id) || tags[edit.id] !== edit.fromCategory) return null
  const next = { ...tags }
  delete next[edit.id]
  if (edit.remove) return { tags: next, target: null }
  const target = tagReference(next, edit.name, edit.category)
  return { tags: { ...next, [target]: edit.category }, target }
}

/** 去掉最后一个标签的任务退出量化。按原覆盖日重新切分，恢复其余并行任务的独立时段。 */
function rebuildRemovedTagDays(data, changes, id) {
  const key = svcMetadata.INPROGRESS_KEY
  const tasks = changes[key]
  if (!tasks) return
  const projection = svcTimerProjection.timerEvents
  const affected = data[key].filter(task => task?.status === 'completed' && Array.isArray(task.tags) && task.tags.includes(id))
  const oldIndex = projection.buildTaskDayIndex(affected)
  if (!oldIndex.size) return
  const index = projection.buildTaskDayIndex(tasks)
  const sourceIds = new Set(tasks.map(task => task?.id).filter(Boolean))
  for (const date of oldIndex.keys()) {
    const dayKey = svcMetadata.QL_PREFIX + date
    const day = changes[dayKey] || data[dayKey] || svcDayRecords.createEmptyDay(date)
    const projected = projection.sliceParallelTasksToEvents(tasks, date, index)
    const timeEvents = projection.replaceTaskEvents(day.timeEvents || [], sourceIds, projected)
    changes[dayKey] = { ...day, timeEvents }
  }
}

/** 从同一份快照更新标签、计时引用及受影响的日记录。合并目标在每条记录中只保留一次。 */
export function tagEditEntries(data, edit) {
  const changed = changeCatalog(normalizeTagMap(data[svcMetadata.TAGS_KEY]), edit)
  if (!changed) return null
  const { tags, target } = changed
  const entries = [{ key: svcMetadata.TAGS_KEY, value: tags }]
  const changes = remapTagReferences(data, new Map([[edit.id, target]]))
  if (edit.remove) rebuildRemovedTagDays(data, changes, edit.id)
  for (const [key, value] of Object.entries(changes)) {
    if (key.startsWith(svcMetadata.QL_PREFIX)) {
      value.time = svcDayRecords.computeTimeTotals(value.timeEvents, tags)
      if (edit.remove && svcDayRecords.isDayDataEmpty(value)) {
        entries.push({ key, remove: true })
        continue
      }
    } else if (target === edit.id) {
      continue
    }
    entries.push({ key, value })
  }
  return entries
}

function currentTags() {
  const next = svcStorage.store.version(svcMetadata.TAGS_KEY)
  if (next !== version) {
    cached = normalizeTagMap(svcStorage.store.get(svcMetadata.TAGS_KEY, {}))
    version = next
  }
  return cached
}

function changeTag(id, details) {
  const tags = currentTags()
  if (!Object.hasOwn(tags, id)) return false
  const edit = { id, fromCategory: tags[id], ...details }
  if (!edit.remove && tags[id] === edit.category && svcMetadata.tagName(id) === edit.name) return true
  const store = svcStorage.store
  if (store.mode === 'indexeddb') {
    return store.set(svcMetadata.TAGS_KEY, changeCatalog(tags, edit).tags, { tagEdit: edit })
  }
  const entries = tagEditEntries(store.dump([svcMetadata.QL_PREFIX, svcMetadata.INPROGRESS_KEY, svcMetadata.TIMER_SOURCES_KEY]), edit)
  if (!entries || !store.batchSet(entries)) return false
  svcStorage.emit(svcStorage.STORE_CHANGE_EVENT, entries.map(entry => entry.key))
  return true
}

const tagStore = {
  normalize: normalizeTagMap,
  load() {
    return { ...currentTags() }
  },
  list() {
    return Object.entries(currentTags()).map(([id, category]) => ({ id, name: svcMetadata.tagName(id), category }))
  },
  reference(name, category) {
    return tagReference(currentTags(), name.trim(), category)
  },
  save(tags, options) {
    if (!tags || typeof tags !== 'object' || Array.isArray(tags)) return false
    return svcStorage.store.set(svcMetadata.TAGS_KEY, normalizeTagMap(tags), options)
  },
  register(tag, category) {
    const name = String(tag || '').trim()
    if (!name || !svcMetadata.TIME_KEYS.includes(category)) return false
    const tags = currentTags()
    const id = tagReference(tags, name, category)
    if (Object.hasOwn(tags, id) && tags[id] === category) return true
    return this.save({ ...tags, [id]: category }, { tagRegistration: { name, category } })
  },
  edit(id, tag, category) {
    const name = String(tag || '').trim()
    if (!name || !svcMetadata.TIME_KEYS.includes(category)) return false
    return changeTag(id, { name, category })
  },
  remove(id) {
    return changeTag(id, { remove: true })
  },
  resolve(tag) { return svcMetadata.resolveTagCategory(tag, currentTags()) },
}
svcTagRepository.tagStore = tagStore
