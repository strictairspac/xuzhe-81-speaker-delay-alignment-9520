// 端到端核验：用缓存的 Chromium 驱动已构建的工作台页面（http://127.0.0.1:18865/tonight），
// 走完 看数 → 两档切换 → 签发前复测致旧建议失效 → 重算 → 复核签发 → 签发后迟到复测留底 → 导出凭证。
// 运行：node handoff/browser-verify.mjs
import { createRequire } from 'node:module'
import { writeFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const require = createRequire('/usr/local/lib/node_modules/@playwright/test/node_modules/')
const { chromium } = require('playwright-core')

const here = dirname(fileURLToPath(import.meta.url))
const BASE = process.env.TONIGHT_URL ?? 'http://127.0.0.1:18865'
const SHELL = '/home/node/.cache/ms-playwright/chromium_headless_shell-1208/chrome-linux/headless_shell'
const OUT = join(here, 'app-credential.json')
const SHOT = join(here, 'tonight-page.png')

const failures = []
function check(name, actual, expected) {
  const ok = String(actual).includes(String(expected)) || actual === expected
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${JSON.stringify(actual)}${ok ? '' : ` (期望含 ${JSON.stringify(expected)})`}`)
  if (!ok) failures.push(name)
}

const browser = await chromium.launch({
  headless: true,
  executablePath: SHELL,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
})
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1100 }, locale: 'zh-CN' })
const page = await context.newPage()
const consoleErrors = []
page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
page.on('pageerror', (err) => consoleErrors.push('pageerror: ' + err.message))

try {
  await page.goto(BASE + '/tonight', { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-testid="tonight-page"]', { timeout: 15000 })

  check('默认选档', await page.locator('[data-testid="selected-gear"]').innerText(), '21 ms')
  check('初始状态', await page.locator('[data-testid="workflow-status"]').innerText(), '建议有效')
  check('21档 F1 超差量', await page.locator('[data-testid="point-row"][data-point="F1"] [data-testid="over-amount"]').innerText(), '0.0 ms')
  check('21档 F6 超差量', await page.locator('[data-testid="point-row"][data-point="F6"] [data-testid="over-amount"]').innerText(), '0.0 ms')
  check('21档 R1 超差量', await page.locator('[data-testid="point-row"][data-point="R1"] [data-testid="over-amount"]').innerText(), '6.0 ms')

  const metricTexts = await page.$$eval('.metrics .metric', (els) => els.map((el) => el.innerText.replace(/\n/g, ' ')))
  check('指标卡数量', String(metricTexts.length), '4')
  check('指标卡含选档', metricTexts.join(' | '), '21 ms')
  check('无未解析组件标签', String(await page.locator('metricsstrip').count()), '0')

  await page.locator('[data-testid="gear-24"]').click()
  await page.waitForTimeout(150)
  check('24档 F1 超差量', await page.locator('[data-testid="point-row"][data-point="F1"] [data-testid="over-amount"]').innerText(), '3.0 ms')
  check('24档 R1 超差量', await page.locator('[data-testid="point-row"][data-point="R1"] [data-testid="over-amount"]').innerText(), '3.0 ms')
  await page.locator('[data-testid="gear-21"]').click()
  await page.waitForTimeout(150)

  // 录入员（默认身份）录入签发前的后区测次2 复测（确认 28 ms）→ 旧建议应失效
  await page.locator('[data-testid="reading-point"]').selectOption('R1')
  await page.locator('[data-testid="reading-session"]').fill('2')
  await page.locator('[data-testid="reading-value"]').fill('28')
  await page.locator('[data-testid="reading-note"]').fill('后区测次2 脉冲复测确认')
  await page.locator('[data-testid="add-reading-button"]').click()
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="workflow-status"]')
    return el && el.textContent.includes('失效')
  }, null, { timeout: 5000 })
  check('新读数后状态', await page.locator('[data-testid="workflow-status"]').innerText(), '旧建议已失效')
  check('反馈提示重算', await page.locator('[data-testid="action-feedback"]').innerText(), '重新演算')

  // 重算 → 第 2 版建议仍为 21
  await page.locator('[data-testid="recompute-button"]').click()
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="workflow-status"]')
    return el && el.textContent.includes('待复核签发')
  }, null, { timeout: 5000 })
  check('重算后选档', await page.locator('[data-testid="selected-gear"]').innerText(), '21 ms')
  const auditText1 = await page.locator('[data-testid="audit-events"]').innerText()
  check('审计含失效事件', auditText1, 'recommendation-invalidated')
  check('审计含v2演算', auditText1, '第 2 次演算')

  // 切换复核员 → 填写说明 → 签发
  await page.selectOption('.switch-role select', 'reviewer')
  await page.waitForFunction(() => {
    const btn = document.querySelector('[data-testid="sign-button"]')
    return btn && !btn.disabled
  }, null, { timeout: 5000 })
  await page.locator('[data-testid="sign-note"]').fill('浏览器端到端核验：两档比对后选 21 ms；前区六点贴边合格，后区超差 6 ms 随单留存。')
  await page.locator('[data-testid="sign-button"]').click()
  await page.waitForSelector('[data-testid="signed-note"]', { timeout: 8000 })
  check('签发后状态', await page.locator('[data-testid="workflow-status"]').innerText(), '已签发')
  check('签发后选档仍为21', await page.locator('[data-testid="selected-gear"]').innerText(), '21 ms')
  check('签发后 R1 超差仍为6', await page.locator('[data-testid="point-row"][data-point="R1"] [data-testid="over-amount"]').innerText(), '6.0 ms')

  // 切回录入员，录入签发后迟到的测次3 → 只留底
  await page.selectOption('.switch-role select', 'operator')
  await page.locator('[data-testid="reading-point"]').selectOption('R1')
  await page.locator('[data-testid="reading-session"]').fill('3')
  await page.locator('[data-testid="reading-value"]').fill('27.8')
  await page.locator('[data-testid="reading-note"]').fill('晚场控台脉冲复测迟到回传')
  await page.locator('[data-testid="add-reading-button"]').click()
  await page.waitForSelector('[data-testid="late-archive"]', { timeout: 5000 })
  check('迟到留底内容', await page.locator('[data-testid="late-archive"]').innerText(), '27.8')
  check('签后状态不变', await page.locator('[data-testid="workflow-status"]').innerText(), '已签发')

  await page.screenshot({ path: SHOT, fullPage: true })

  // 导出凭证并落盘
  const downloadPromise = page.waitForEvent('download', { timeout: 15000 })
  await page.locator('[data-testid="export-button"]').click()
  const download = await downloadPromise
  await download.saveAs(OUT)
  const bundle = JSON.parse(readFileSync(OUT, 'utf8'))
  check('凭证 schema', bundle.schema, 'solo-delay-handoff-bundle/1')
  check('凭证选档', String(bundle.ticket.selection.selectedGearMs), '21')
  check('凭证单号', bundle.ticket.ticketId, 'XZ81-20261207-NIGHT-DELAY-T1')
  const f1 = bundle.ticket.points.find((p) => p.pointId === 'F1')
  const r1 = bundle.ticket.points.find((p) => p.pointId === 'R1')
  check('凭证 F1 超差', String(f1.overToleranceMs), '0')
  check('凭证 R1 超差', String(r1.overToleranceMs), '6')
  check('凭证版本数', String(bundle.ticket.workflow.recommendationVersions.length), '2')
  check('凭证v1已失效', String(bundle.ticket.workflow.recommendationVersions[0].superseded), 'true')
  check('留底迟到记录数', String(bundle.archive.archivedLateRecords.length), '1')
  check('留底记录读数', String(bundle.archive.archivedLateRecords[0].readingMs), '27.8')
  check('审计轨迹含签发', bundle.archive.auditEvents.map((e) => e.type).join(','), 'ticket-signed')

  console.log('\n浏览器控制台错误：', consoleErrors.length ? consoleErrors : '无')
  if (consoleErrors.some((e) => !e.includes('favicon'))) failures.push('console errors: ' + consoleErrors.join(' | '))
} catch (err) {
  failures.push('脚本异常: ' + (err?.stack || err))
  console.error(err)
  try { await page.screenshot({ path: join(here, 'browser-verify-error.png'), fullPage: true }) } catch {}
} finally {
  await browser.close()
}

if (failures.length) {
  console.error('\n核验未通过：\n - ' + failures.join('\n - '))
  process.exit(1)
}
console.log('\n全部浏览器端到端核验通过；凭证已保存', OUT)
