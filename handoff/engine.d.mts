// Type declarations for the canonical browser/Node engine (engine.mjs).
export const ENGINE_VERSION: string

export interface OrderConfig {
  id: string
  title: string
  brand?: string
  date?: string
  shift?: string
  scene?: string
  gearsMs: number[]
  gearNote?: string
  toleranceMs: number
  toleranceConvention?: string
  objectives?: string[]
  sessionRule?: string
  lateRule?: string
  [key: string]: unknown
}

export interface PointDef {
  id: string
  name: string
  zone: string
  alignMs?: number
  alignmentMs?: number
}

export interface ReadingRecord {
  pointId: string
  session: number
  sessionLabel?: string
  readingMs: number
  takenAt?: string
  arrivedAt?: string
  receivedAt?: string
  note?: string
  stage?: 'pre-sign' | 'post-sign'
}

export interface TonightInput {
  schema?: string
  order: OrderConfig
  points: PointDef[]
  readings: ReadingRecord[]
}

export interface PointRow {
  pointId: string
  name: string
  zone: string
  alignMs: number
  session: number | null
  sessionLabel: string
  gearMs: number
  deltaMs: number
  absDeltaMs: number
  withinTolerance: boolean
  overToleranceMs: number
}

export interface GearEvaluation {
  gearMs: number
  rows: PointRow[]
  total: number
  inToleranceCount: number
  outCount: number
  maxAbsDeltaMs: number
  maxOverToleranceMs: number
  worstPointIds: string[]
}

export interface RankingEntry {
  gearMs: number
  inToleranceCount: number
  total: number
  maxAbsDeltaMs: number
  maxOverToleranceMs: number
}

export interface Decision {
  selected: GearEvaluation
  runnerUp: GearEvaluation | null
  rationale: string
}

export interface ChooseResult {
  evaluations: GearEvaluation[]
  ranking: GearEvaluation[]
  selectedGearMs: number
  decision: Decision
}

export type WorkflowStatus = 'open' | 'recommended' | 'stale' | 'signed'

export interface AuditEvent {
  at: string | null
  type: string
  detail: string
}

export interface Recommendation {
  id: string
  version: number
  at: string
  scenario: string
  toleranceMs: number
  gearsMs: number[]
  evaluations: GearEvaluation[]
  ranking: RankingEntry[]
  selectedGearMs: number
  rationale: string
  basis: Array<{ pointId: string; session: number | null; readingMs: number | null }>
  superseded: boolean
}

export interface Ticket {
  schema: string
  ticketId: string
  engineVersion: string
  order: OrderConfig
  issuedAt: string
  issuedBy: { role: string; name: string }
  note: string
  selection: {
    selectedGearMs: number
    recommendationId: string
    recommendationVersion: number
    rationale: string
    ranking: RankingEntry[]
  }
  points: PointRow[]
  comparison: Array<RankingEntry & { rows: PointRow[] }>
  ledger: {
    sessionRule: string
    lateRule: string
    operativeReadings: Array<{
      pointId: string; name: string; zone: string
      session: number | null; sessionLabel: string; readingMs: number | null
      takenAt: string | null; arrivedAt: string | null
    }>
    allReadings: ReadingRecord[]
    archivedLateRecords: ReadingRecord[]
  }
  workflow: {
    status: WorkflowStatus
    recommendationVersions: Array<Pick<Recommendation, 'id' | 'version' | 'at' | 'selectedGearMs' | 'superseded' | 'basis' | 'rationale'>>
    auditEvents: AuditEvent[]
  }
  followUp: string
}

export interface WorkflowState {
  status: WorkflowStatus
  readings: ReadingRecord[]
  recs: Recommendation[]
  activeRecId: string | null
  ticket: Ticket | null
  events: AuditEvent[]
}

export interface ActionResult<T = WorkflowState> {
  state: T
  error: string
}

export interface SignMeta {
  at?: string
  role: string
  signerName?: string
  note: string
  ticketId?: string
}

export interface HandoffBundle {
  schema: string
  orderId: string
  exportedAt: string
  ticket: Ticket
  archive: {
    archivedLateRecords: ReadingRecord[]
    currentLedger: ReadingRecord[]
    auditEvents: AuditEvent[]
  }
}

export function roundMs(value: number): number
export function fmtMs(value: number): string
export function operativeReadings(readings: ReadingRecord[]): Map<string, ReadingRecord>
export function evaluateGear(gearMs: number, points: PointDef[], readingsByPoint: Map<string, ReadingRecord>, toleranceMs: number): GearEvaluation
export function rankGears(evaluations: GearEvaluation[]): GearEvaluation[]
export function chooseGear(input: TonightInput, readings?: ReadingRecord[]): ChooseResult
export function createWorkflowState(seedReadings?: ReadingRecord[]): WorkflowState
export function activeRecommendation(state: WorkflowState): Recommendation | null
export function applyReading(state: WorkflowState, reading: ReadingRecord, at?: string): ActionResult
export function runRecompute(state: WorkflowState, input: TonightInput, at?: string): ActionResult
export function canSign(state: WorkflowState, role: string, note: string): string
export function issueTicket(state: WorkflowState, input: TonightInput, meta: SignMeta): ActionResult<WorkflowState> & { ticket: Ticket | null }
export function buildHandoffBundle(state: WorkflowState, input: TonightInput): HandoffBundle | null
