import { metadata as svcMetadata } from './core.js'
import { dates as svcDates } from './date-utils.js'

/** 标签的身份由分类和名称共同决定，已有的纯名称引用保留给原分类。 */
export function tagReference(tags, name, category) {
  const qualified = `${category}:${name}`
  if (Object.hasOwn(tags, qualified) || svcMetadata.tagName(name) !== name) return qualified
  if (Object.hasOwn(tags, name)) return tags[name] === category ? name : qualified
  const legacy = svcMetadata.resolveTagCategory(name)
  return legacy && legacy !== category ? qualified : name
}

export function normalizeTagMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).flatMap(([id, category]) => {
    const tag = id.trim()
    return tag && svcMetadata.TIME_KEYS.includes(category) ? [[tag, category]] : []
  }))
}

/** 替换值为 null 时解除关联。保留任务标题、分段和日记录的其他字段。 */
export function remapTagReferences(data, replacements) {
  const changes = {}
  const hasTag = item => Array.isArray(item?.tags) && item.tags.some(tag => replacements.has(tag))
  const replaceTag = item => ({
    ...item,
    tags: [...new Set(item.tags.map(tag => replacements.has(tag) ? replacements.get(tag) : tag).filter(tag => tag !== null))],
  })
  for (const key of [svcMetadata.INPROGRESS_KEY, svcMetadata.TIMER_SOURCES_KEY]) {
    const items = data[key]
    if (Array.isArray(items) && items.some(hasTag)) {
      changes[key] = items.map(item => hasTag(item) ? replaceTag(item) : item)
    }
  }
  for (const [key, day] of Object.entries(data)) {
    if (!key.startsWith(svcMetadata.QL_PREFIX) || !svcDates.isDateKey(key.slice(svcMetadata.QL_PREFIX.length))) continue
    if (!Array.isArray(day?.timeEvents) || !day.timeEvents.some(hasTag)) continue
    const timeEvents = day.timeEvents.flatMap(event => {
      if (!hasTag(event)) return [event]
      const next = replaceTag(event)
      if (next._isSync && next.tags.length === 0) return []
      if (next._isSync && next.tags.length < event.tags.length && Array.isArray(next._syncTaskIds)) {
        next._isParallel = next.tags.length > 1 || next._syncTaskIds.length > 1
      }
      return [next]
    })
    changes[key] = { ...day, timeEvents }
  }
  return changes
}

/** 合并备份时，导入端的纯名称可能已被本机另一分类使用。先重定向引用再合并业务条目。 */
export function mergeTagData(current, incoming) {
  const key = svcMetadata.TAGS_KEY
  if (!Object.hasOwn(incoming, key)) return incoming
  const tags = Object.assign({ __proto__: null }, normalizeTagMap(current[key]))
  const replacements = new Map()
  for (const [id, category] of Object.entries(normalizeTagMap(incoming[key]))) {
    const target = tagReference(tags, svcMetadata.tagName(id), category)
    if (target !== id) replacements.set(id, target)
    tags[target] = category
  }
  const changes = replacements.size ? remapTagReferences(incoming, replacements) : {}
  return { ...incoming, ...changes, [key]: tags }
}

/** 旧版允许名称本身带分类前缀，升级时保留完整名称和对应引用。 */
export function upgradeLegacyTags(data) {
  const key = svcMetadata.TAGS_KEY
  const tags = normalizeTagMap(data[key])
  const replacements = new Map()
  for (const [name, category] of Object.entries(tags)) {
    if (svcMetadata.tagName(name) !== name) replacements.set(name, `${category}:${name}`)
  }
  if (!replacements.size) return data
  const catalog = Object.fromEntries(Object.entries(tags).map(([name, category]) => [replacements.get(name) ?? name, category]))
  return { ...data, ...remapTagReferences(data, replacements), [key]: catalog }
}
