import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import * as E from './engine.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const input = JSON.parse(readFileSync(join(here, 'tonight.json'), 'utf8'))

const byId = (rows, id) => rows.find((row) => row.pointId === id)

test('两档逐点偏差与超差量与工单口径一致', () => {
  const result = E.chooseGear(input)
  const e21 = result.evaluations.find((e) => e.gearMs === 21)
  const e24 = result.evaluations.find((e) => e.gearMs === 24)

  // 21 档：前区六点对齐读数 20，偏差 +1（恰好贴容差边界，闭区间判合格，超差 0）
  for (const id of ['F1', 'F2', 'F3', 'F4', 'F5', 'F6']) {
    const row = byId(e21.rows, id)
    assert.equal(row.alignMs, 20)
    assert.equal(row.deltaMs, 1)
    assert.equal(row.absDeltaMs, 1)
    assert.equal(row.withinTolerance, true, `${id} 贴边应算落在容差内`)
    assert.equal(row.overToleranceMs, 0)
  }
  // 21 档：后区 R1 对齐 28，偏差 -7，超差 = 7 - 1 = 6
  const r21 = byId(e21.rows, 'R1')
  assert.equal(r21.deltaMs, -7)
  assert.equal(r21.absDeltaMs, 7)
  assert.equal(r21.withinTolerance, false)
  assert.equal(r21.overToleranceMs, 6)

  // 24 档：前区六点偏差 +4，超差 3，全部出容差
  for (const id of ['F1', 'F2', 'F3', 'F4', 'F5', 'F6']) {
    const row = byId(e24.rows, id)
    assert.equal(row.deltaMs, 4)
    assert.equal(row.withinTolerance, false)
    assert.equal(row.overToleranceMs, 3)
  }
  // 24 档：后区偏差 -4，超差 3（最远点由 7 拉回到 4）
  const r24 = byId(e24.rows, 'R1')
  assert.equal(r24.deltaMs, -4)
  assert.equal(r24.overToleranceMs, 3)
})

test('选档：容差内点数优先 → 21 ms（6:0），24 仅改善最远单点', () => {
  const result = E.chooseGear(input)
  assert.equal(result.selectedGearMs, 21)
  assert.deepEqual(result.ranking.map((e) => e.gearMs), [21, 24])
  const [win, lose] = result.ranking
  assert.equal(win.inToleranceCount, 6)
  assert.equal(win.outCount, 1)
  assert.equal(win.maxAbsDeltaMs, 7)
  assert.equal(win.maxOverToleranceMs, 6)
  assert.equal(lose.inToleranceCount, 0)
  assert.equal(lose.maxAbsDeltaMs, 4)
  assert.equal(lose.maxOverToleranceMs, 3)
  assert.match(result.decision.rationale, /选定 21 ms 档/)
})

test('容差边界为闭区间：|偏差|=tol 不算超差', () => {
  const points = [{ id: 'P', name: 'P', zone: '前区' }]
  const map = E.operativeReadings([{ pointId: 'P', session: 1, readingMs: 20 }])
  const atEdge = E.evaluateGear(21, points, map, 1)
  assert.equal(atEdge.rows[0].withinTolerance, true)
  assert.equal(atEdge.rows[0].overToleranceMs, 0)
  const justOut = E.evaluateGear(21.1, points, map, 1)
  assert.equal(justOut.rows[0].withinTolerance, false)
  assert.equal(justOut.rows[0].overToleranceMs, 0.1)
})

test('同一听点复测按测次序号认新旧，与到达先后无关', () => {
  // 测次2 反而先到达；测次1 是迟到的旧测次 —— 认测次2 为新
  const readings = [
    { pointId: 'F1', session: 2, readingMs: 19.5, arrivedAt: '2026-12-07T18:00:00+08:00' },
    { pointId: 'F1', session: 1, readingMs: 20, arrivedAt: '2026-12-07T18:30:00+08:00' },
  ]
  const map = E.operativeReadings(readings)
  assert.equal(map.get('F1').session, 2)
  assert.equal(map.get('F1').readingMs, 19.5)

  const synthetic = {
    order: { id: 'T', gearsMs: [21, 24], toleranceMs: 1 },
    points: input.points.map((p) => p.id === 'F1' ? p : p),
    readings: [
      ...input.readings.filter((r) => r.pointId !== 'F1'),
      ...readings,
    ],
  }
  const result = E.chooseGear(synthetic)
  const e21 = result.evaluations.find((e) => e.gearMs === 21)
  const f1 = byId(e21.rows, 'F1')
  assert.equal(f1.alignMs, 19.5)
  assert.equal(f1.deltaMs, 1.5)
  assert.equal(f1.overToleranceMs, 0.5)
})

test('签发前新读数使旧建议失效，重算后才能签发；签发后复测只留底不重复开单', () => {
  let state = E.createWorkflowState(input.readings)
  let r = E.runRecompute(state, input, '2026-12-07T17:25:00+08:00')
  assert.equal(r.error, '')
  state = r.state
  assert.equal(state.status, 'recommended')
  assert.equal(state.activeRecId, 'rec-v1')
  assert.equal(E.activeRecommendation(state).selectedGearMs, 21)

  // 复核员身份与说明缺失都不能签
  assert.match(E.canSign(state, 'operator', '说明'), /复核员/)
  assert.match(E.canSign(state, 'reviewer', '   '), /交接说明/)

  // 签发前到达 R1 的复测（测次2，确认 28 ms）→ 旧建议失效
  r = E.applyReading(state, { pointId: 'R1', session: 2, sessionLabel: '测次2', readingMs: 28, note: '后区复测确认' }, '2026-12-07T17:40:00+08:00')
  assert.equal(r.error, '')
  state = r.state
  assert.equal(state.status, 'stale')
  assert.equal(state.activeRecId, null)
  assert.equal(state.recs[0].superseded, true)
  assert.match(E.canSign(state, 'reviewer', '签'), /失效，请重算/)

  // 未重算直接签发被拒
  let issued = E.issueTicket(state, input, { role: 'reviewer', note: 'x', at: '2026-12-07T17:41:00+08:00' })
  assert.equal(issued.ticket, null)
  assert.match(issued.error, /重算/)

  // 重算生成 v2，结论不变（读数同值），可签
  r = E.runRecompute(state, input, '2026-12-07T17:45:00+08:00')
  assert.equal(r.error, '')
  state = r.state
  assert.equal(state.status, 'recommended')
  assert.equal(state.activeRecId, 'rec-v2')
  assert.equal(state.recs.length, 2)
  assert.equal(state.recs[1].selectedGearMs, 21)
  assert.equal(state.recs[0].superseded, true)

  issued = E.issueTicket(state, input, {
    role: 'reviewer', signerName: '值班复核员', note: '按今晚两档比对，选 21 ms；前区六点贴边合格，后区超差 6 ms 随单留档。',
    at: '2026-12-07T17:50:00+08:00', ticketId: 'XZ81-20261207-NIGHT-DELAY-T1',
  })
  assert.equal(issued.error, '')
  assert.ok(issued.ticket)
  state = issued.state
  assert.equal(state.status, 'signed')
  assert.equal(state.ticket.ticketId, 'XZ81-20261207-NIGHT-DELAY-T1')
  assert.equal(state.ticket.selection.selectedGearMs, 21)
  assert.equal(state.ticket.points.length, 7)
  const r1Row = byId(state.ticket.points, 'R1')
  assert.equal(r1Row.overToleranceMs, 6)
  // 原读数随单留存：快照含两个测次
  assert.equal(state.ticket.ledger.allReadings.length, 8)
  assert.equal(state.ticket.ledger.operativeReadings.find((x) => x.pointId === 'R1').session, 2)
  assert.equal(state.ticket.ledger.archivedLateRecords.length, 0)

  // 重复签发被拒（不重复开单）
  const again = E.issueTicket(state, input, { role: 'reviewer', note: '再签一次', at: '2026-12-07T17:51:00+08:00' })
  assert.equal(again.ticket, null)
  assert.match(again.error, /已经签发/)

  // 签发后到达的复测（含迟到回传）→ 留底归档，冻结的原单不变、不新增版本、不重复开单
  const before = JSON.stringify(state.ticket)
  r = E.applyReading(state, { pointId: 'R1', session: 3, sessionLabel: '测次3', readingMs: 27.8, note: '晚场控台脉冲复测迟到回传' }, '2026-12-07T20:10:00+08:00')
  state = r.state
  assert.equal(state.status, 'signed')
  const late = state.readings.filter((x) => x.stage === 'post-sign')
  assert.equal(late.length, 1)
  assert.equal(late[0].readingMs, 27.8)
  assert.equal(JSON.stringify(state.ticket), before, '已签发原单（含选档与原读数快照）不得被签发后记录改写')
  assert.equal(state.recs.length, 2, '签发后不得新增演算版本')

  const bundle = E.buildHandoffBundle(state, input)
  assert.equal(bundle.ticket.ticketId, 'XZ81-20261207-NIGHT-DELAY-T1')
  assert.equal(bundle.archive.archivedLateRecords.length, 1)
  assert.equal(bundle.archive.currentLedger.length, 9)

  // 签发后重算被拒
  r = E.runRecompute(state, input, '2026-12-07T20:11:00+08:00')
  assert.match(r.error, /已签发/)
})

test('generator 口径：直接用原始台账一次演算并签发的 canonical 单数据完整', () => {
  const state0 = E.createWorkflowState(input.readings)
  const { state: s1 } = E.runRecompute(state0, input, '2026-12-07T18:00:00+08:00')
  const { ticket, error } = E.issueTicket(s1, input, { role: 'reviewer', note: '今晚选档交接', at: '2026-12-07T18:05:00+08:00' })
  assert.equal(error, '')
  assert.equal(ticket.selection.selectedGearMs, 21)
  assert.equal(ticket.comparison.length, 2)
  assert.equal(ticket.points.filter((p) => p.withinTolerance).length, 6)
  assert.equal(ticket.points.filter((p) => !p.withinTolerance).length, 1)
  assert.ok(ticket.followUp.includes('后区听点'))
  assert.ok(ticket.followUp.includes('超差 6'))
})
