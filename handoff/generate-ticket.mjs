#!/usr/bin/env node
// 读取 tonight.json，按引擎的签发工作流生成今晚的正式交接单：
//   handoff/ticket.json   机器可读凭证（选档 + 各点偏差/超差量 + 两档对比 + 台账 + 流程轨迹）
//   handoff/交接单.md      人读工单
//   handoff/bundle.json   含签发后留底台账的完整导出包（canonical 运行时暂无签发后记录）
// 用法：node handoff/generate-ticket.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import * as E from './engine.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const input = JSON.parse(readFileSync(join(here, 'tonight.json'), 'utf8'))

const issuedAt = new Date().toISOString()
const note = [
  '今晚共用补声只备 21 ms、24 ms 两档，容差 ±1 ms（闭区间）。',
  '按“容差内听点最多”首要目标比对：21 ms 档使前区六点（对齐 20 ms）偏差恰好 +1 ms，全部贴边合格，各点超差量 0；后区一点（对齐 28 ms）偏差 −7 ms、超差 6 ms。',
  '24 ms 档下前区六点偏差 +4 ms（各超差 3 ms，全部出容差），后区偏差 −4 ms（超差 3 ms）；虽把最远的后区点由 7 ms 拉回到 4 ms，却牺牲前区六点，故不选。',
  '综合选档：21 ms。后区 R1 在两档下均不能入容差，其超差量已逐点记录，留晚场控台脉冲复测与分区复核。',
  '测次按序号认新旧；迟到记录留底；本单依据各点最新测次演算后签发，原始读数随单留存；签发前若有新读数，旧建议即失效、须重算后再签；签发后复测不重复开单。',
].join('')

let state = E.createWorkflowState(input.readings)
let result = E.runRecompute(state, input, issuedAt)
if (result.error) throw new Error(result.error)
state = result.state

const issued = E.issueTicket(state, input, {
  at: issuedAt,
  role: 'reviewer',
  signerName: '值班复核员',
  note,
  ticketId: input.order.id + '-T1',
})
if (issued.error) throw new Error(issued.error)
state = issued.state
const ticket = issued.ticket
const bundle = E.buildHandoffBundle(state, input)

writeFileSync(join(here, 'ticket.json'), JSON.stringify(ticket, null, 2) + '\n', 'utf8')
writeFileSync(join(here, 'bundle.json'), JSON.stringify(bundle, null, 2) + '\n', 'utf8')
writeFileSync(join(here, '交接单.md'), renderMarkdown(ticket), 'utf8')

console.log('已生成：')
console.log('  handoff/ticket.json')
console.log('  handoff/bundle.json')
console.log('  handoff/交接单.md')
console.log(`选档：${ticket.selection.selectedGearMs} ms；容差内 ${ticket.points.filter((p) => p.withinTolerance).length}/${ticket.points.length}`)

function msCell(row, key) {
  return E.fmtMs(row[key]) + ' ms'
}

function beijingTime(iso) {
  try {
    return new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  } catch {
    return iso
  }
}

function renderMarkdown(t) {
  const o = t.order
  const sel = t.selection.selectedGearMs
  const lines = []
  lines.push(`# 延时档交接单（共用补声听区）`)
  lines.push('')
  lines.push(`- 单号：${t.ticketId}`)
  lines.push(`- 场景：${o.scene}`)
  lines.push(`- 日期/班次：${o.date} · ${o.shift}`)
  lines.push(`- 候选档位：${o.gearsMs.map((g) => `${g} ms`).join('、')}（${o.gearNote}）`)
  lines.push(`- 容差：±${o.toleranceMs} ms，闭区间；超差量 = max(0, |档位−对齐读数| − ${o.toleranceMs})`)
  lines.push(`- 签发：${t.issuedBy.name}（${t.issuedBy.role === 'reviewer' ? '复核员' : t.issuedBy.role}） · ${beijingTime(t.issuedAt)}（北京）`)
  lines.push(`- 状态：**已签发**（依据建议 ${t.selection.recommendationId} · 第 ${t.selection.recommendationVersion} 版演算结果签发；签发前到达新读数会使旧建议失效并强制重算）`)
  lines.push('')
  lines.push(`## 选档：**${sel} ms**`)
  lines.push('')
  lines.push(t.selection.rationale)
  lines.push('')
  lines.push(`## 选档 ${sel} ms 下各点偏差与超差量（工单主表）`)
  lines.push('')
  lines.push('| 听点 | 分区 | 认定测次 | 对齐读数 | 选档偏差 δ=档位−对齐 | 绝对偏差 | 容差判定 | 超差量 |')
  lines.push('|---|---|---|---|---:|---:|---|---:|')
  for (const p of t.points) {
    lines.push(`| ${p.name}（${p.pointId}） | ${p.zone} | ${p.sessionLabel || '测次' + p.session} | ${E.fmtMs(p.alignMs)} ms | ${p.deltaMs > 0 ? '+' : ''}${E.fmtMs(p.deltaMs)} ms | ${E.fmtMs(p.absDeltaMs)} ms | ${p.withinTolerance ? '✅ 容差内（贴边）' : '❌ 超差'} | **${E.fmtMs(p.overToleranceMs)} ms** |`)
  }
  const within = t.points.filter((p) => p.withinTolerance).length
  const worst = t.points.reduce((a, b) => (b.absDeltaMs > a.absDeltaMs ? b : a))
  lines.push(`| **合计** | 前区 6 · 后区 1 | — | — | — | 最远 ${E.fmtMs(worst.absDeltaMs)} ms（${worst.name}） | 容差内 **${within}/7** | 最大超差 **${E.fmtMs(worst.overToleranceMs)} ms** |`)
  lines.push('')
  lines.push('## 两档对比（选档依据）')
  lines.push('')
  lines.push('| 档位 | 容差内点数 | 前区六点（对齐 20） | 后区 R1（对齐 28） | 最大绝对偏差 | 最大超差量 | 结论 |')
  lines.push('|---:|---:|---|---|---:|---:|---|')
  for (const c of t.comparison) {
    const front = c.rows.filter((r) => r.zone === '前区')
    const rear = c.rows.find((r) => r.zone === '后区')
    const frontDesc = `偏差 +${E.fmtMs(front[0].deltaMs)} ms；超差 ${E.fmtMs(front[0].overToleranceMs)} ms/点${front.every((r) => r.withinTolerance) ? '（全部合格）' : '（全部出容差）'}`
    const rearDesc = `偏差 ${E.fmtMs(rear.deltaMs)} ms；超差 ${E.fmtMs(rear.overToleranceMs)} ms`
    const verdict = c.gearMs === sel ? '**选用**：容差内点数最多' : '不选：牺牲全部前区点'
    lines.push(`| ${c.gearMs} ms | **${c.inToleranceCount}/${c.total}** | ${frontDesc} | ${rearDesc} | ${E.fmtMs(c.maxAbsDeltaMs)} ms | ${E.fmtMs(c.maxOverToleranceMs)} ms | ${verdict} |`)
  }
  lines.push('')
  lines.push('**权衡说明**：21 ms 档把前区六点全部放在容差边界内（6/7），但后区一点偏离最远（7 ms，超差 6 ms）；24 ms 档把后区最远偏差拉回到 4 ms（超差 3 ms），却让前区六点全部超差 3 ms（0/7）。按工单“尽量多听点落在容差内”的首要目标，选 **21 ms**；“拉回最远听点”作为同分时的决胜指标已参与排序，此处点数差距悬殊，不以牺牲六个听点换取单点改善。')
  lines.push('')
  lines.push('## 测次台账与流程合规')
  lines.push('')
  lines.push('- 新旧认定：' + o.sessionRule)
  lines.push('- 迟到与签发规则：' + o.lateRule)
  lines.push('- 本单随单留存的原始读数（各点最新测次快照）：')
  lines.push('')
  lines.push('| 听点 | 分区 | 采用测次 | 读数 | 测量时间 | 到达时间 |')
  lines.push('|---|---|---:|---:|---|---|')
  for (const r of t.ledger.operativeReadings) {
    lines.push(`| ${r.name}（${r.pointId}） | ${r.zone} | ${r.sessionLabel || '测次' + r.session} | ${E.fmtMs(r.readingMs)} ms | ${r.takenAt ?? '—'} | ${r.arrivedAt ?? '—'} |`)
  }
  lines.push('')
  lines.push(`- 台账全部测次记录：${t.ledger.allReadings.length} 条；签发后迟到留底：${t.ledger.archivedLateRecords.length} 条。`)
  lines.push(`- 建议版本轨迹：${t.workflow.recommendationVersions.map((v) => `${v.id}（选 ${v.selectedGearMs} ms${v.superseded ? '，已失效' : '，本单采用'}）`).join('；')}。`)
  lines.push('')
  lines.push('## 复核跟进')
  lines.push('')
  lines.push(t.followUp)
  lines.push('')
  lines.push('## 交接说明')
  lines.push('')
  lines.push(t.note)
  lines.push('')
  lines.push('---')
  lines.push(`本单由 /workspace/handoff 领域引擎生成，机器可读凭证见 ticket.json；规则测试见 engine.test.mjs（node --test handoff/engine.test.mjs）。`)
  lines.push('')
  return lines.join('\n')
}
