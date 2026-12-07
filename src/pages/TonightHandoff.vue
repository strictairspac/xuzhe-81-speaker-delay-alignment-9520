<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import SectionHead from '../components/SectionHead.vue'
import MetricsStrip from '../components/MetricsStrip.vue'
import { useWorkspace } from '../store'
import * as engine from '../../handoff/engine.mjs'
import type { GearEvaluation, WorkflowState } from '../../handoff/engine.mjs'
import {
  tonightInput,
  loadTonightState,
  saveTonightState,
  seedTonightState,
  downloadJson,
} from '../core/tonightSession'

const app = useWorkspace()
const role = computed(() => app.state.role)

const DEFAULT_NOTE =
  '今晚共用补声只备 21、24 ms 两档，容差 ±1 ms。按容差内点数最多选 21 ms：前区六点对齐 20 ms，偏差 +1 ms 贴边合格、超差 0；后区一点对齐 28 ms，偏差 −7 ms、超差 6 ms，留晚场脉冲复测。24 ms 档前区六点各超差 3 ms、容差内 0 点，不选。测次认新旧，迟到记录留底，原读数随单留存。'

const state = ref<WorkflowState>(loadTonightState())
const note = ref(DEFAULT_NOTE)
const feedback = ref('')
const gearView = ref<number>(21)

const form = reactive({
  pointId: tonightInput.points[0].id,
  session: 1,
  readingMs: tonightInput.points[0] ? 20 : 0,
  sessionLabel: '测次1',
  note: '',
})

const ticket = computed(() => state.value.ticket)
const activeRec = computed(() => engine.activeRecommendation(state.value))
const liveResult = computed(() => engine.chooseGear(tonightInput, state.value.readings))

const selectedGear = computed(() =>
  ticket.value?.selection.selectedGearMs
  ?? activeRec.value?.selectedGearMs
  ?? liveResult.value.selectedGearMs,
)

const rationale = computed(() =>
  ticket.value?.selection.rationale
  ?? activeRec.value?.rationale
  ?? liveResult.value.decision.rationale,
)

const ranking = computed(() => {
  if (activeRec.value) {
    return activeRec.value.ranking.map((item) => ({
      ...item,
      selected: item.gearMs === activeRec.value?.selectedGearMs,
    }))
  }
  return liveResult.value.ranking.map((evaluation) => ({
    gearMs: evaluation.gearMs,
    inToleranceCount: evaluation.inToleranceCount,
    total: evaluation.total,
    maxAbsDeltaMs: evaluation.maxAbsDeltaMs,
    maxOverToleranceMs: evaluation.maxOverToleranceMs,
    selected: evaluation.gearMs === liveResult.value.selectedGearMs,
  }))
})

const viewEvaluation = computed<GearEvaluation | null>(() => {
  const source = activeRec.value ? activeRec.value.evaluations : liveResult.value.evaluations
  return source.find((evaluation) => evaluation.gearMs === gearView.value) ?? source[0] ?? null
})

const statusInfo = computed(() => {
  switch (state.value.status) {
    case 'signed':
      return { label: '已签发 · 锁单留底', tone: 'good' as const }
    case 'recommended':
      return { label: '建议有效 · 待复核签发', tone: 'good' as const }
    case 'stale':
      return { label: '旧建议已失效 · 请重算', tone: 'warn' as const }
    default:
      return { label: '台账已装载 · 待演算', tone: 'neutral' as const }
  }
})

const metrics = computed(() => {
  const selectedEval = viewEvaluation.value
  const selectedRow = selectedEval?.rows.find((row) => row.zone === '后区') ?? null
  const chosen = ranking.value.find((item) => item.selected) ?? ranking.value[0]
  return [
    { label: '选用档位', value: `${selectedGear.value} ms`, detail: '今晚仅备 21 / 24 两档' },
    { label: '该档容差内', value: chosen ? `${chosen.inToleranceCount}/${chosen.total} 点` : '—', detail: '±1 ms 闭区间，贴边计入' },
    { label: '选档最大超差', value: chosen ? `${engine.fmtMs(chosen.maxOverToleranceMs)} ms` : '—', detail: '最远听点的超出量' },
    { label: '后区 R1（28 ms）', value: selectedRow ? `超差 ${engine.fmtMs(selectedRow.overToleranceMs)} ms` : '—', detail: `当前查看 ${gearView.value} ms 档` },
  ]
})

const operativeRows = computed(() => {
  const map = engine.operativeReadings(state.value.readings)
  return tonightInput.points.map((point) => ({ point, record: map.get(point.id) ?? null }))
})

const ledgerRows = computed(() =>
  [...state.value.readings].sort((a, b) => {
    const pa = tonightInput.points.findIndex((point) => point.id === a.pointId)
    const pb = tonightInput.points.findIndex((point) => point.id === b.pointId)
    if (pa !== pb) return pa - pb
    return Number(a.session) - Number(b.session)
  }))
const postSignRecords = computed(() => state.value.readings.filter((record) => record.stage === 'post-sign'))
const events = computed(() => [...state.value.events].reverse())

function persist() {
  const error = saveTonightState(state.value)
  if (error) feedback.value = error
}

function sessionMaxFor(pointId: string) {
  return state.value.readings
    .filter((record) => record.pointId === pointId)
    .reduce((max, record) => Math.max(max, Number(record.session) || 0), 0)
}

function onPointChange() {
  const nextSession = sessionMaxFor(form.pointId) + 1
  form.session = nextSession
  form.sessionLabel = `测次${nextSession}`
  const latest = engine.operativeReadings(state.value.readings).get(form.pointId)
  if (latest) form.readingMs = Number(latest.readingMs)
}

function addReading() {
  if (role.value !== 'operator') {
    feedback.value = '复测读数由录入员录入：请在顶部「演示身份」切换到录入员。'
    return
  }
  const session = Number(form.session)
  const readingMs = Number(form.readingMs)
  if (!Number.isInteger(session) || session < 1 || !Number.isFinite(readingMs)) {
    feedback.value = '请填写有效的测次序号（正整数）与读数（毫秒数值）。'
    return
  }
  const result = engine.applyReading(state.value, {
    pointId: form.pointId,
    session,
    sessionLabel: form.sessionLabel || `测次${session}`,
    readingMs,
    note: form.note.trim(),
  })
  if (result.error) {
    feedback.value = result.error
    return
  }
  state.value = result.state
  persist()
  feedback.value = state.value.status === 'stale'
    ? '新读数已入测次台账：旧建议已失效，请点击「重新演算」后再签发。'
    : '读数已入账，可点击「重新演算」更新建议。'
  form.note = ''
  onPointChange()
}

function recompute() {
  if (role.value === 'reader') {
    feedback.value = '访客身份仅可查看结论。'
    return
  }
  const result = engine.runRecompute(state.value, tonightInput)
  if (result.error) {
    feedback.value = result.error
    return
  }
  state.value = result.state
  persist()
  const rec = engine.activeRecommendation(state.value)
  const entry = rec?.ranking.find((item) => item.gearMs === rec.selectedGearMs)
  feedback.value = rec
    ? `第 ${rec.version} 版演算完成：建议 ${rec.selectedGearMs} ms 档（容差内 ${entry?.inToleranceCount ?? '?'}/${entry?.total ?? '?'} 点）。`
    : '演算完成。'
}

function sign() {
  const error = engine.canSign(state.value, role.value, note.value)
  if (error) {
    feedback.value = error
    return
  }
  const result = engine.issueTicket(state.value, tonightInput, {
    role: role.value,
    signerName: '值班复核员',
    note: note.value,
  })
  if (result.error || !result.ticket) {
    feedback.value = result.error || '签发未完成，请检查输入。'
    return
  }
  state.value = result.state
  persist()
  feedback.value = `交接单 ${result.ticket.ticketId} 已签发并锁单；可导出凭证，签发后复测只留底、不重复开单。`
}

function exportBundle() {
  const bundle = engine.buildHandoffBundle(state.value, tonightInput)
  if (!bundle) {
    feedback.value = '尚无签发凭证，请先由复核员签发。'
    return
  }
  downloadJson(`xuzhe-81-tonight-delay-${bundle.ticket.ticketId}.json`, bundle)
  feedback.value = '交接凭证 JSON 已导出：含冻结单据、各点超差量、测次台账与签发后留底记录。'
}

function resetAll() {
  state.value = seedTonightState()
  saveTonightState(state.value)
  note.value = DEFAULT_NOTE
  feedback.value = '已重置为今晚原始 7 条测次台账，并完成首次 21/24 两档演算。'
  gearView.value = 21
  form.pointId = tonightInput.points[0].id
  form.note = ''
  onPointChange()
}

function fmt(value: number) {
  return engine.fmtMs(value)
}
</script>

<template>
  <main data-testid="tonight-page">
    <SectionHead title="今晚延时交接" hint="共用补声听区延时档交接：今晚只备 21 / 24 ms 两档；前区六点对齐 20 ms、后区一点对齐 28 ms，各点容差 ±1 ms。">
      <AppButton class="small-button" data-testid="reset-button" @click="resetAll">重置演练台账</AppButton>
    </SectionHead>

    <section class="panel tn-decision">
      <div class="tn-status-row">
        <StatusPill :tone="statusInfo.tone" data-testid="workflow-status">{{ statusInfo.label }}</StatusPill>
        <span v-if="ticket" class="tn-ticket-id">单号 {{ ticket.ticketId }}</span>
        <span class="tn-role-hint">当前身份：{{ app.state.role === 'reviewer' ? '复核员' : app.state.role === 'operator' ? '录入员' : '访客' }}（可在顶部切换）</span>
      </div>
      <div class="tn-pick">
        <div>
          <p class="tn-kicker">选档结论</p>
          <p class="tn-gear">选用 <strong data-testid="selected-gear">{{ selectedGear }} ms</strong> 档</p>
        </div>
        <p class="tn-rationale" data-testid="rationale">{{ rationale }}</p>
      </div>
      <MetricsStrip :metrics="metrics" />
      <div class="table-scroll tn-ranking">
        <table aria-label="两档排序">
          <thead>
            <tr><th scope="col">档位</th><th scope="col">容差内</th><th scope="col">出容差</th><th scope="col">最大绝对偏差</th><th scope="col">最大超差量</th><th scope="col">判定</th></tr>
          </thead>
          <tbody>
            <tr v-for="item in ranking" :key="item.gearMs" :class="{ 'tn-chosen': item.selected }">
              <th scope="row">{{ item.gearMs }} ms</th>
              <td data-testid="rank-in">{{ item.inToleranceCount }}/{{ item.total }}</td>
              <td>{{ item.total - item.inToleranceCount }}</td>
              <td>{{ fmt(item.maxAbsDeltaMs) }} ms</td>
              <td><strong>{{ fmt(item.maxOverToleranceMs) }} ms</strong></td>
              <td><StatusPill :tone="item.selected ? 'good' : 'neutral'">{{ item.selected ? '选用' : '备选' }}</StatusPill></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <div class="work-grid tn-grid">
      <div class="result-stack">
        <section class="panel">
          <div class="actions tn-gear-toggle" role="group" aria-label="查看档位逐点核算">
            <AppButton
              v-for="gear in tonightInput.order.gearsMs"
              :key="gear"
              :primary="gearView === gear"
              :data-gear="gear"
              :data-testid="`gear-${gear}`"
              @click="gearView = gear"
            >{{ gear }} ms 档逐点</AppButton>
            <small class="tn-hint">超差量 = max(0, |档位 − 对齐读数| − 1 ms)；边界 ±1 ms 计入容差</small>
          </div>
          <div v-if="viewEvaluation" class="table-scroll">
            <table aria-label="逐点偏差与超差量">
              <thead>
                <tr>
                  <th scope="col">听点</th><th scope="col">分区</th><th scope="col">测次</th><th scope="col">对齐读数</th>
                  <th scope="col">偏差 δ</th><th scope="col">绝对偏差</th><th scope="col">容差判定</th><th scope="col">超差量</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in viewEvaluation.rows"
                  :key="row.pointId"
                  data-testid="point-row"
                  :data-point="row.pointId"
                  :class="{ 'tn-over-row': !row.withinTolerance }"
                >
                  <th scope="row">{{ row.name }}<br /><small>{{ row.pointId }}</small></th>
                  <td>{{ row.zone }}</td>
                  <td>{{ row.sessionLabel || `测次${row.session ?? '?'}` }}</td>
                  <td>{{ fmt(row.alignMs) }} ms</td>
                  <td>{{ row.deltaMs > 0 ? '+' : '' }}{{ fmt(row.deltaMs) }} ms</td>
                  <td>{{ fmt(row.absDeltaMs) }} ms</td>
                  <td><StatusPill :tone="row.withinTolerance ? 'good' : 'warn'">{{ row.withinTolerance ? '容差内' : '超差' }}</StatusPill></td>
                  <td data-testid="over-amount"><strong>{{ fmt(row.overToleranceMs) }} ms</strong></td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section class="panel">
          <h2>测次台账（按测次认新旧，全部留底）</h2>
          <div class="table-scroll">
            <table aria-label="测次记录台账">
              <thead>
                <tr><th scope="col">听点</th><th scope="col">测次</th><th scope="col">读数</th><th scope="col">到达时间</th><th scope="col">状态</th><th scope="col">备注</th></tr>
              </thead>
              <tbody>
                <tr v-for="record in ledgerRows" :key="`${record.pointId}-${record.session}-${record.receivedAt ?? record.arrivedAt ?? ''}`">
                  <th scope="row">{{ tonightInput.points.find((p) => p.id === record.pointId)?.name ?? record.pointId }}（{{ record.pointId }}）</th>
                  <td>{{ record.sessionLabel || `测次${record.session}` }}</td>
                  <td>{{ fmt(Number(record.readingMs)) }} ms</td>
                  <td><small>{{ record.arrivedAt ?? record.receivedAt ?? '—' }}</small></td>
                  <td>
                    <StatusPill v-if="record.stage === 'post-sign'" tone="warn">签发后迟到留底</StatusPill>
                    <StatusPill v-else tone="neutral">签发前台账</StatusPill>
                  </td>
                  <td><small>{{ record.note ?? '—' }}</small></td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="postSignRecords.length" class="tn-late-box" data-testid="late-archive">
            <strong>签发后迟到记录 {{ postSignRecords.length }} 条（留底，不重开单、不改原单）：</strong>
            <ul>
              <li v-for="record in postSignRecords" :key="`late-${record.pointId}-${record.session}`">
                {{ record.pointId }} · {{ record.sessionLabel || `测次${record.session}` }} · {{ fmt(Number(record.readingMs)) }} ms · {{ record.note ?? '无备注' }}
              </li>
            </ul>
          </div>
          <h3 class="tn-subhead">各点当前采用读数（最新测次）</h3>
          <ul class="tn-operative">
            <li v-for="item in operativeRows" :key="item.point.id">
              {{ item.point.name }}（{{ item.point.zone }}）：
              <strong>{{ item.record ? fmt(Number(item.record.readingMs)) + ' ms' : '缺记录' }}</strong>
              <small v-if="item.record"> · {{ item.record.sessionLabel || `测次${item.record.session}` }}</small>
            </li>
          </ul>
        </section>
      </div>

      <div class="result-stack">
        <section class="panel">
          <h2>复测 / 新读数录入</h2>
          <p class="tn-muted">同一听点的复测按测次序号认新旧；记录到达时间不改变新旧顺序。签发前新读数会使当前建议失效。</p>
          <div class="form-grid compact">
            <label class="field"><span>听点</span>
              <select v-model="form.pointId" data-testid="reading-point" @change="onPointChange">
                <option v-for="point in tonightInput.points" :key="point.id" :value="point.id">{{ point.name }}（{{ point.zone }}）</option>
              </select>
            </label>
            <label class="field"><span>测次序号</span>
              <input v-model.number="form.session" type="number" min="1" step="1" data-testid="reading-session" />
            </label>
            <label class="field"><span>读数（ms）</span>
              <input v-model.number="form.readingMs" type="number" min="0" max="150" step="0.1" data-testid="reading-value" />
            </label>
            <label class="field"><span>备注</span>
              <input v-model="form.note" type="text" placeholder="如：后区脉冲复测确认" data-testid="reading-note" />
            </label>
          </div>
          <div class="actions action-row">
            <AppButton primary data-testid="add-reading-button" :disabled="role === 'reader'" @click="addReading">录入读数 / 复测</AppButton>
            <AppButton data-testid="recompute-button" :disabled="role === 'reader' || state.status === 'signed'" @click="recompute">按最新测次重新演算</AppButton>
          </div>
          <p v-if="role !== 'operator'" class="tn-muted">录入复测需「录入员」身份；当前为{{ role === 'reviewer' ? '复核员' : '访客' }}，可演算与签发（复核员）。</p>
        </section>

        <section class="panel">
          <div class="actions">
            <h2>控台对位交接 · 签发</h2>
            <StatusPill :tone="statusInfo.tone">{{ statusInfo.label }}</StatusPill>
          </div>
          <label class="field tn-note-field"><span>交接说明（随单留存）</span>
            <textarea v-model="note" rows="5" data-testid="sign-note" :disabled="!!ticket || role === 'reader'"></textarea>
          </label>
          <div class="actions action-row">
            <AppButton primary data-testid="sign-button" :disabled="role !== 'reviewer' || state.status !== 'recommended'" @click="sign">签发交接单</AppButton>
            <AppButton data-testid="export-button" :disabled="!ticket || role === 'reader'" @click="exportBundle">导出交接凭证 JSON</AppButton>
          </div>
          <p v-if="role !== 'reviewer' && !ticket" class="tn-muted">请在顶部切换到「复核员」后签发；签发前若有新读数，需先重新演算。</p>
          <p v-if="feedback" class="feedback" role="alert" data-testid="action-feedback">{{ feedback }}</p>
          <div v-if="ticket" class="signed-note" data-testid="signed-note">
            <strong>已选档：{{ ticket.selection.selectedGearMs }} ms</strong><br />
            {{ ticket.note }}<br />
            <small>签发时间 {{ ticket.issuedAt }} · 签发人 {{ ticket.issuedBy.name }} · 原读数快照与全部测次随单留存</small>
          </div>
        </section>

        <section class="panel">
          <h2>流程审计轨迹</h2>
          <ol class="tn-events" data-testid="audit-events">
            <li v-for="(event, index) in events" :key="index">
              <span class="tn-event-type">{{ event.type }}</span>
              <span>{{ event.detail }}</span>
              <small v-if="event.at">{{ event.at }}</small>
            </li>
          </ol>
        </section>
      </div>
    </div>

    <section class="panel tn-delivery">
      <h2>工单与规则落地位置</h2>
      <ul class="inline-list">
        <li>正式工单：<code>handoff/交接单.md</code>（选档 21 ms + 各点偏差/超差量表 + 两档对比）；机器凭证：<code>handoff/ticket.json</code>、整包：<code>handoff/bundle.json</code>。</li>
        <li>单一领域引擎：<code>handoff/engine.mjs</code>（选档排序、测次认新旧、失效/重算/签发/留底状态机）；规则测试：<code>node --test handoff/engine.test.mjs</code>（6 项全过）。</li>
        <li>本页面与命令行工单共用同一引擎与 <code>handoff/tonight.json</code> 台账；页面状态保存在浏览器本地存储，导出的 JSON 可随单归档。</li>
      </ul>
    </section>
  </main>
</template>

<style scoped>
.tn-decision { display: grid; gap: 16px; margin-bottom: 20px; }
.tn-status-row { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.tn-ticket-id { font-family: var(--code); font-size: 13px; color: var(--muted); }
.tn-role-hint { margin-left: auto; font-size: 12px; color: var(--muted); }
.tn-pick { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 26px; align-items: center; }
.tn-kicker { margin: 0 0 4px; color: var(--accent); font: 600 13px var(--code); letter-spacing: .08em; }
.tn-gear { margin: 0; font-size: clamp(26px, 3.4vw, 40px); font-weight: 700; }
.tn-gear strong { color: var(--accent); font-family: var(--code); }
.tn-rationale { margin: 0; font-size: 14px; line-height: 1.7; color: var(--fg); }
.tn-ranking { margin-top: 2px; }
.tn-ranking .tn-chosen th, .tn-ranking .tn-chosen td { background: var(--accent-soft, rgba(0, 0, 0, .04)); }
.tn-grid { margin-bottom: 20px; }
.tn-gear-toggle { margin-bottom: 14px; }
.tn-hint { color: var(--muted); font-size: 12px; }
.tn-over-row td, .tn-over-row th { background: color-mix(in oklch, var(--warn), transparent 90%); }
.tn-subhead { margin: 18px 0 8px; font-size: 15px; }
.tn-operative { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 6px 18px; font-size: 13px; }
.tn-operative small { color: var(--muted); }
.tn-late-box { margin-top: 14px; padding: 12px 14px; border: 1px solid var(--warn); background: color-mix(in oklch, var(--warn), transparent 92%); font-size: 13px; }
.tn-late-box ul { margin: 8px 0 0; padding-left: 20px; display: grid; gap: 4px; }
.tn-muted { color: var(--muted); font-size: 13px; line-height: 1.6; margin: 10px 0 0; }
.tn-note-field { margin-top: 14px; }
.tn-events { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.tn-events li { display: grid; grid-template-columns: auto 1fr; gap: 4px 10px; padding-bottom: 10px; border-bottom: 1px solid var(--line); font-size: 13px; line-height: 1.55; }
.tn-events li:last-child { border-bottom: 0; padding-bottom: 0; }
.tn-event-type { font-family: var(--code); font-size: 11px; color: var(--accent); background: var(--panel-strong); padding: 2px 7px; border-radius: 2px; height: fit-content; white-space: nowrap; }
.tn-events small { grid-column: 1 / -1; color: var(--muted); font-family: var(--code); font-size: 11px; }
.tn-delivery code { font-family: var(--code); font-size: 12px; background: var(--panel-strong); padding: 1px 6px; border-radius: 2px; }
@media (max-width: 720px) {
  .tn-pick { grid-template-columns: 1fr; gap: 12px; }
  .tn-role-hint { margin-left: 0; }
}
</style>
