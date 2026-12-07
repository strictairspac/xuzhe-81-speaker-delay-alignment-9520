// 原有四个业务页面的冒烟核验：路由可达、关键内容渲染、无控制台错误。
// 运行：node handoff/smoke-app.mjs
import { createRequire } from 'node:module'

const require = createRequire('/usr/local/lib/node_modules/@playwright/test/node_modules/')
const { chromium } = require('playwright-core')

const BASE = process.env.TONIGHT_URL ?? 'http://127.0.0.1:18865'
const SHELL = '/home/node/.cache/ms-playwright/chromium_headless_shell-1208/chrome-linux/headless_shell'

const routes = [
  { path: '/', expect: '听区定位图' },
  { path: '/records', expect: '座位听点记录' },
  { path: '/workbench', expect: '到达差推演' },
  { path: '/handoff', expect: '控台对位交接' },
  { path: '/tonight', expect: '今晚延时交接' },
]

const failures = []
const browser = await chromium.launch({
  headless: true,
  executablePath: SHELL,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' })
const errors = []
page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()) })
page.on('pageerror', (err) => errors.push('pageerror: ' + err.message))

for (const route of routes) {
  try {
    await page.goto(BASE + route.path, { waitUntil: 'networkidle', timeout: 20000 })
    await page.waitForTimeout(300)
    const body = await page.locator('body').innerText()
    const navCount = await page.locator('.masthead nav a').count()
    const ok = body.includes(route.expect)
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${route.path} 含「${route.expect}」；导航链接 ${navCount} 个`)
    if (!ok) failures.push(route.path + ' 缺少 ' + route.expect)
    if (route.path === '/records') {
      const rows = await page.locator('.table-scroll tbody tr').count()
      console.log(`     记录页样例行数：${rows}（期望 6）`)
      if (rows !== 6) failures.push('records 样例行数=' + rows)
    }
    if (route.path === '/tonight') {
      const rows = await page.locator('[data-testid="point-row"]').count()
      console.log(`     今晚页听点行：${rows}（期望 7）`)
      if (rows !== 7) failures.push('tonight 行数=' + rows)
    }
  } catch (err) {
    failures.push(route.path + ' 异常: ' + err.message)
    console.error('FAIL ', route.path, err.message)
  }
}
console.log('\n控制台错误：', errors.length ? errors : '无')
if (errors.some((e) => !e.includes('favicon'))) failures.push('console: ' + errors.join(' | '))
await browser.close()
if (failures.length) {
  console.error('冒烟未通过：\n - ' + failures.join('\n - '))
  process.exit(1)
}
console.log('全部页面冒烟通过。')
