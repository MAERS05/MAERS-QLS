import { quantiTransfer as svcQuantiTransfer } from '../../MAERS-QuantiLife/js/data-transfer.js'
import { scheduleTransfer as svcScheduleTransfer } from '../../MAERS-Schedule/js/data-transfer.js'
import { metadata as svcMetadata } from './core.js'
import { dates as svcDates } from './date-utils.js'
import { dom as svcDom } from './dom.js'
import { storageState as svcStorageState } from './idb-store.js'
import { jsonTransfer as svcJsonTransfer } from './json-transfer.js'
import { storage as svcStorage } from './store.js'
import { ui as svcUi } from './ui.js'

const svcPortal = {}
export const portal = svcPortal

/**
 * MAERS QLS — 全局备份与导入，交由各子系统领域层逐键校验与规范化。
 */
const $ = svcDom.$
const store = svcStorage.store
const createBackup = svcJsonTransfer.createBackup
const QL_PREFIX = svcMetadata.QL_PREFIX
const MS_PREFIX = svcMetadata.MS_PREFIX
const today = svcDates.today
const downloadJson = svcJsonTransfer.downloadJson
const bindJsonFileInput = svcJsonTransfer.bindJsonFileInput
const showToast = svcUi.showToast

function formatLastBackup(isoString) {
  if (!isoString) return '从未'
  const exportDate = new Date(isoString)
  if (isNaN(exportDate.getTime())) return '从未'
  const now = new Date()
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const exportMidnight = new Date(exportDate.getFullYear(), exportDate.getMonth(), exportDate.getDate()).getTime()
  const diffDays = Math.max(0, Math.floor((todayMidnight - exportMidnight) / (24 * 60 * 60 * 1000)))
  return `${diffDays}天前`
}

function updateLastExportUI() {
  const el = $('#backup-status')
  if (!el) return
  const raw = store.get(svcMetadata.LAST_EXPORT_KEY)
  el.textContent = `上次导出备份: ${formatLastBackup(raw)}`
}

updateLastExportUI()

svcStorageState.onStorageReady(() => {
  updateLastExportUI()

  // 全局备份导出：完整键名 + 信封格式，可被任一子系统单独导入（不弹 Toast，交由浏览器原生下载弹窗提示）
  $('#qls-export-btn').addEventListener('click', () => {
    downloadJson(`qls-backup-${today()}.json`, createBackup(store.dump([QL_PREFIX, MS_PREFIX])))
    store.set(svcMetadata.LAST_EXPORT_KEY, new Date().toISOString())
    updateLastExportUI()
  })

  // 全局备份导入：各子系统只认领自己的已知键，未知键与非法值被忽略
  const importFile = $('#qls-import-file')
  $('#qls-import-btn').addEventListener('click', () => importFile.click())
  bindJsonFileInput(importFile, async (json) => {
    // 两个子系统的条目必须在同一事务中导入，中途失败全部回滚。
    const ql = svcQuantiTransfer.prepareImportEntries(json)
    const ms = svcScheduleTransfer.prepareImportEntries(json)
    const allEntries = [...ql.entries, ...ms.entries]
    const empty = svcJsonTransfer.isEmptyBackup(json)
    if (allEntries.length === 0 && !empty) {
      showToast('备份文件中没有可识别的 QLS 数据')
      return
    }
    const mode = await svcJsonTransfer.chooseImportMode({ empty })
    if (!mode) return
    const result = await svcJsonTransfer.importEntries(allEntries, mode, [QL_PREFIX, MS_PREFIX])
    if (!result) return
    updateLastExportUI()
    showToast(empty && mode === 'replace' ? '已清空全部业务数据' : `已恢复 ${result.count} 条 QLS 数据记录`)
  }, undefined, $('#qls-import-btn'))
})
