'use strict'

// Basecoat 是 shadcn/ui 的原生 Web 实现。固定版本的编译产物随应用发布，
// 使本地桌面启动器和 PWA 在没有 npm 或外部 CDN 时也能运行。
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const source = path.dirname(require.resolve('basecoat-css/package.json'))
const { version } = require('basecoat-css/package.json')
const license = fs.readFileSync(path.join(source, 'LICENSE.md'), 'utf8').trim()
const header = `/*! Basecoat ${version} (shadcn/ui for HTML) — https://basecoatui.com\n${license}\n*/\n`

const assets = [
  ['dist/basecoat-nova.cdn.min.css', 'common/css/vendor/basecoat-nova.css'],
  ['dist/js/basecoat.min.js', 'common/js/vendor/basecoat.min.js'],
  ['dist/js/drawer.min.js', 'common/js/vendor/basecoat-drawer.min.js'],
]

for (const [from, to] of assets) {
  const target = path.join(root, to)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, header + fs.readFileSync(path.join(source, from), 'utf8'))
}
