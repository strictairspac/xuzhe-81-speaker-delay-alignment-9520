// 侧幕听场 · 今晚共用补声延时档交接 —— 纯领域引擎（浏览器 / Node 通用，无依赖）
// 口径：选档 G 对听点 i 的偏差 δ = G - a_i（a_i 为该点按最新测次认定的对齐读数）；
// 容差带闭区间 |δ| <= tol 判合格；超差量 o = max(0, |δ| - tol)。

export const ENGINE_VERSION = '1.0.0'

export function roundMs(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

export function fmtMs(value) {
  const v = roundMs(value)
  return (v < 0 ? '−' : '') + Math.abs(v).toFixed(1)
}

// 同一听点按测次序号认新旧（session 大者为新），与到达时间无关。
// 同测次重复入账时以后入者为准，但调用方应避免重复测次。
export function operativeReadings(readings) {
  const map = new Map()
  for (const record of readings) {
    const current = map.get(record.pointId)
    if (!current || Number(record.session) > Number(current.session)) {
      map.set(record.pointId, { ...record })
    }
  }
  return map
}

export function evaluateGear(gearMs, points, readingsByPoint, toleranceMs) {
  const tol = Number(toleranceMs)
  const rows = points.map((point) => {
    const record = readingsByPoint.get(point.id)
    const alignMs = record ? Number(record.readingMs) : Number(point.alignMs ?? point.alignmentMs)
    const deltaMs = roundMs(Number(gearMs) - alignMs)
    const absDeltaMs = roundMs(Math.abs(deltaMs))
    const withinTolerance = absDeltaMs <= tol + 1e-9
    const overToleranceMs = roundMs(Math.max(0, absDeltaMs - tol))
    return {
      pointId: point.id,
      name: point.name,
      zone: point.zone,
      alignMs: roundMs(alignMs),
      session: record ? Number(record.session) : null,
      sessionLabel: record?.sessionLabel ?? (record ? '测次' + record.session : ''),
      gearMs: roundMs(gearMs),
      deltaMs,
      absDeltaMs,
      withinTolerance,
      overToleranceMs,
    }
  })
  const inToleranceCount = rows.filter((row) => row.withinTolerance).length
  return {
    gearMs: roundMs(gearMs),
    rows,
    total: rows.length,
    inToleranceCount,
    outCount: rows.length - inToleranceCount,
    maxAbsDeltaMs: roundMs(Math.max(0, ...rows.map((row) => row.absDeltaMs))),
    maxOverToleranceMs: roundMs(Math.max(0, ...rows.map((row) => row.overToleranceMs))),
    worstPointIds: rows.filter((row) => row.absDeltaMs === Math.max(...rows.map((r) => r.absDeltaMs))).map((row) => row.pointId),
  }
}

// 首要：容差内点数最多；次要：最远偏差最小（把偏得最远的听点拉回来）；
// 再次：最大超差量最小；最后档位号小者兜底，保证结果确定。
export function rankGears(evaluations) {
  return [...evaluations].sort((a, b) =>
    b.inToleranceCount - a.inToleranceCount ||
    a.maxAbsDeltaMs - b.maxAbsDeltaMs ||
    a.maxOverToleranceMs - b.maxOverToleranceMs ||
    a.gearMs - b.gearMs,
  )
}

export function chooseGear(input, readings) {
  const order = input.order ?? input
  const points = input.points
  const readingsByPoint = operativeReadings(readings ?? input.readings ?? [])
  const evaluations = order.gearsMs.map((gear) => evaluateGear(gear, points, readingsByPoint, order.toleranceMs))
  const ranking = rankGears(evaluations)
  const selected = ranking[0]
  const second = ranking[1] ?? null
  const rationale = buildRationale(selected, second, order)
  return { evaluations, ranking, selectedGearMs: selected.gearMs, decision: { selected, runnerUp: second, rationale } }
}

function buildRationale(selected, runnerUp, order) {
  const tol = order.toleranceMs
  const parts = [
    `按首要目标比较容差（±${tol} ms，闭区间）内听点数：${selected.gearMs} ms 档命中 ${selected.inToleranceCount}/${selected.total} 点`,
  ]
  if (runnerUp) {
    parts.push(`${runnerUp.gearMs} ms 档命中 ${runnerUp.inToleranceCount}/${runnerUp.total} 点`)
    if (selected.inToleranceCount > runnerUp.inToleranceCount) {
      parts.push(`点数优先，选定 ${selected.gearMs} ms 档`)
    } else if (selected.inToleranceCount === runnerUp.inToleranceCount) {
      parts.push(`点数相同，按“拉回最远听点”取最大绝对偏差更小者（${selected.maxAbsDeltaMs} vs ${runnerUp.maxAbsDeltaMs} ms），选定 ${selected.gearMs} ms 档`)
    }
  }
  const worst = selected.rows.filter((row) => !row.withinTolerance)
  if (worst.length) {
    parts.push(`选档后仍超差：${worst.map((row) => `${row.name} 超差 ${row.overToleranceMs} ms（偏差 ${fmtMs(row.deltaMs)}）`).join('；')}`)
  } else {
    parts.push('全部听点均在容差内')
  }
  return parts.join('；') + '。'
}

// ---------------- 签发工作流状态机 ----------------
// status: 'open'（仅有台账/未演算） | 'recommended'（存在有效建议） | 'stale'（建议被新读数失效，待重算） | 'signed'（已签发锁单）

export function createWorkflowState(seedReadings = []) {
  return {
    status: seedReadings.length ? 'open' : 'open',
    readings: seedReadings.map((record) => ({ ...record, stage: 'pre-sign' })),
    recs: [],
    activeRecId: null,
    ticket: null,
    events: [{ at: null, type: 'ledger-seeded', detail: `装载 ${seedReadings.length} 条测次记录` }],
  }
}

function appendEvent(state, type, detail, at) {
  state.events.push({ at: at ?? new Date().toISOString(), type, detail })
}

export function activeRecommendation(state) {
  return state.recs.find((rec) => rec.id === state.activeRecId) ?? null
}

// 录入/到达一条读数。签发前：任何新读数都使当前有效建议失效；签发后：只留底归档，不动单。
export function applyReading(state, reading, at) {
  const next = cloneState(state)
  const record = { ...reading, receivedAt: at ?? new Date().toISOString() }
  if (next.status === 'signed' || next.ticket) {
    record.stage = 'post-sign'
    next.readings.push(record)
    appendEvent(next, 'late-record-archived',
      `${record.pointId} 测次${record.session} 读数 ${record.readingMs} ms 于签发后到达，留底归档，不重复开单`, at)
    return { state: next, error: '' }
  }
  record.stage = 'pre-sign'
  next.readings.push(record)
  const active = activeRecommendation(next)
  if (active) {
    active.superseded = true
    next.activeRecId = null
    next.status = 'stale'
    appendEvent(next, 'recommendation-invalidated',
      `${record.pointId} 测次${record.session} 新读数到达，旧建议 ${active.id}（${active.selectedGearMs} ms）失效，须重算后签发`, at)
  } else {
    appendEvent(next, 'reading-recorded', `${record.pointId} 测次${record.session} 读数 ${record.readingMs} ms 入账`, at)
  }
  return { state: next, error: '' }
}

// 重算：基于台账中各点最新测次，对今晚两档重新选档，生成新版本建议；旧版本保留留痕。
export function runRecompute(state, input, at) {
  if (state.status === 'signed' || state.ticket) {
    return { state, error: '交接单已签发；签发后的复测只留底，不能重算开新单。' }
  }
  const next = cloneState(state)
  const result = chooseGear(input, next.readings)
  const version = next.recs.length + 1
  const map = operativeReadings(next.readings)
  const rec = {
    id: `rec-v${version}`,
    version,
    at: at ?? new Date().toISOString(),
    scenario: (input.order?.title ?? '延时档交接') + ' · 两档比对',
    toleranceMs: input.order?.toleranceMs,
    gearsMs: input.order?.gearsMs ?? [],
    evaluations: result.evaluations,
    ranking: result.ranking.map((evaluation) => ({
      gearMs: evaluation.gearMs,
      inToleranceCount: evaluation.inToleranceCount,
      total: evaluation.total,
      maxAbsDeltaMs: evaluation.maxAbsDeltaMs,
      maxOverToleranceMs: evaluation.maxOverToleranceMs,
    })),
    selectedGearMs: result.selectedGearMs,
    rationale: result.decision.rationale,
    basis: input.points.map((point) => {
      const record = map.get(point.id)
      return { pointId: point.id, session: record?.session ?? null, readingMs: record ? Number(record.readingMs) : null }
    }),
    superseded: false,
  }
  // 若存在未挂接的旧建议（理论上 stale 时已标记），一并标记
  for (const old of next.recs) if (old.id !== rec.id) old.superseded = true
  next.recs.push(rec)
  next.activeRecId = rec.id
  next.status = 'recommended'
  appendEvent(next, 'recomputed', `第 ${version} 次演算：建议 ${rec.selectedGearMs} ms 档（容差内 ${result.decision.selected.inToleranceCount}/${result.decision.selected.total}）`, at)
  return { state: next, error: '' }
}

export function canSign(state, role, note) {
  if (role !== 'reviewer') return '请切换到复核员身份后签发。'
  if (state.status === 'signed' || state.ticket) return '这份交接单已经签发。'
  if (state.status === 'stale') return '旧建议已被新读数失效，请重算后再签发。'
  const rec = activeRecommendation(state)
  if (!rec) return '尚无有效建议，请先重算。'
  if (rec.superseded) return '旧建议已被新读数失效，请重算后再签发。'
  if (!String(note ?? '').trim()) return '请填写交接说明。'
  return ''
}

// 签发：锁定当前有效建议与当时的原始读数快照，生成交接单；此后复测只归档。
export function issueTicket(state, input, meta) {
  const error = canSign(state, meta.role, meta.note)
  if (error) return { state, ticket: null, error }
  const next = cloneState(state)
  const rec = activeRecommendation(next)
  const at = meta.at ?? new Date().toISOString()
  const readingsByPoint = operativeReadings(next.readings)
  const selectedEvaluation = rec.evaluations.find((evaluation) => evaluation.gearMs === rec.selectedGearMs) ?? rec.evaluations[0]
  const ticketId = meta.ticketId ?? ((input.order?.id ?? 'XZ81') + '-T1')
  const ticket = {
    schema: 'solo-delay-ticket/1',
    ticketId,
    engineVersion: ENGINE_VERSION,
    order: input.order,
    issuedAt: at,
    issuedBy: { role: meta.role, name: meta.signerName ?? '复核员' },
    note: String(meta.note).trim(),
    selection: {
      selectedGearMs: rec.selectedGearMs,
      recommendationId: rec.id,
      recommendationVersion: rec.version,
      rationale: rec.rationale,
      ranking: rec.ranking,
    },
    points: selectedEvaluation.rows,
    comparison: rec.evaluations.map((evaluation) => ({
      gearMs: evaluation.gearMs,
      inToleranceCount: evaluation.inToleranceCount,
      total: evaluation.total,
      maxAbsDeltaMs: evaluation.maxAbsDeltaMs,
      maxOverToleranceMs: evaluation.maxOverToleranceMs,
      rows: evaluation.rows,
    })),
    ledger: {
      sessionRule: input.order?.sessionRule ?? '',
      lateRule: input.order?.lateRule ?? '',
      operativeReadings: input.points.map((point) => {
        const record = readingsByPoint.get(point.id)
        return {
          pointId: point.id, name: point.name, zone: point.zone,
          session: record ? Number(record.session) : null,
          sessionLabel: record?.sessionLabel ?? '',
          readingMs: record ? Number(record.readingMs) : null,
          takenAt: record?.takenAt ?? null,
          arrivedAt: record?.arrivedAt ?? record?.receivedAt ?? null,
        }
      }),
      allReadings: next.readings.map((record) => ({ ...record })),
      archivedLateRecords: next.readings.filter((record) => record.stage === 'post-sign').map((record) => ({ ...record })),
    },
    workflow: {
      status: 'signed',
      recommendationVersions: next.recs.map((item) => ({
        id: item.id, version: item.version, at: item.at,
        selectedGearMs: item.selectedGearMs, superseded: item.superseded,
        basis: item.basis, rationale: item.rationale,
      })),
      auditEvents: next.events.map((event) => ({ ...event })),
    },
    followUp: buildFollowUp(selectedEvaluation),
  }
  next.ticket = ticket
  next.status = 'signed'
  appendEvent(next, 'ticket-signed', `交接单 ${ticketId} 签发：选档 ${ticket.selection.selectedGearMs} ms，各点超差量已随单记录`, at)
  ticket.workflow.auditEvents = next.events.map((event) => ({ ...event }))
  return { state: next, ticket, error: '' }
}

function buildFollowUp(evaluation) {
  const failed = evaluation.rows.filter((row) => !row.withinTolerance)
  if (!failed.length) return '全部听点在容差内，晚场按单档设置即可。'
  return '选档后仍超差的听点：' + failed.map((row) => `${row.name}（${row.zone}）偏差 ${fmtMs(row.deltaMs)} ms、超差 ${row.overToleranceMs} ms`).join('；') +
    '。两档均无法将其纳入 ±1 ms 容差，留待晚场控台脉冲复测与分区延时/箱位复核，不影响本单所选档位。'
}

// 导出整包：已签发凭证（冻结，含签发时原始读数快照）+ 签发后迟到记录留底台账 + 完整审计轨迹。
export function buildHandoffBundle(state, input) {
  if (!state.ticket) return null
  return {
    schema: 'solo-delay-handoff-bundle/1',
    orderId: input?.order?.id ?? state.ticket.order.id,
    exportedAt: new Date().toISOString(),
    ticket: state.ticket,
    archive: {
      archivedLateRecords: state.readings.filter((record) => record.stage === 'post-sign').map((record) => ({ ...record })),
      currentLedger: state.readings.map((record) => ({ ...record })),
      auditEvents: state.events.map((event) => ({ ...event })),
    },
  }
}

function cloneState(state) {
  return {
    ...state,
    readings: state.readings.map((record) => ({ ...record })),
    recs: state.recs.map((rec) => ({ ...rec, evaluations: rec.evaluations.map((evaluation) => ({ ...evaluation, rows: evaluation.rows.map((row) => ({ ...row })) })), ranking: rec.ranking.map((item) => ({ ...item })), basis: rec.basis.map((item) => ({ ...item })) })),
    events: state.events.map((event) => ({ ...event })),
    ticket: state.ticket ? JSON.parse(JSON.stringify(state.ticket)) : null,
  }
}
