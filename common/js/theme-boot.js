/**
 * MAERS QLS — 主题预加载脚本 (common/js/theme-boot.js)
 * 在 <head> 中同步执行，于首帧绘制前设置 data-theme，避免明暗主题闪烁。
 * 独立为外部文件以满足 CSP script-src 'self'（禁止内联脚本）。
 */
;(function () {
  'use strict'
  let mode = 'system'
  try {
    const saved = JSON.parse(localStorage.getItem('qls_theme'))
    if (saved === 'light' || saved === 'dark' || saved === 'system') mode = saved
  } catch (err) {
    // 存储不可用或数据损坏时回退跟随系统
  }
  const sysDark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches
  const theme = mode === 'dark' || (mode === 'system' && sysDark) ? 'dark' : 'light'
  const root = document.documentElement
  root.setAttribute('data-theme', theme)
  root.setAttribute('data-theme-mode', mode)
  root.classList.toggle('dark', theme === 'dark')
  const background = theme === 'dark' ? '#1f2023' : '#eeebe5'
  root.style.backgroundColor = 'var(--bg-base, ' + background + ')'
  const themeMeta = document.querySelector('meta[name="theme-color"]')
  if (themeMeta) themeMeta.content = background
})()
