import tonightInputJson from '../../handoff/tonight.json'
import * as engine from '../../handoff/engine.mjs'
import type { TonightInput, WorkflowState } from '../../handoff/engine.mjs'
import { meta } from './workspace'

// 今晚 21/24 ms 两档交接的单一数据源与工作流状态（与 handoff/ 下的命令行引擎同一份实现）。
export const tonightInput = tonightInputJson as unknown as TonightInput

const STORAGE_KEY = meta.slug + ':tonight:v1'

export function seedTonightState(at = new Date().toISOString()): WorkflowState {
  const seeded = engine.createWorkflowState(tonightInput.readings)
  const recomputed = engine.runRecompute(seeded, tonightInput, at)
  return recomputed.state
}

export function loadTonightState(): WorkflowState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return seedTonightState()
    const parsed = JSON.parse(raw) as WorkflowState
    if (!parsed || !Array.isArray(parsed.readings) || !Array.isArray(parsed.recs) || !parsed.events) {
      return seedTonightState()
    }
    return parsed
  } catch {
    return seedTonightState()
  }
}

export function saveTonightState(state: WorkflowState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    return ''
  } catch {
    return '浏览器无法保存本次更改，请导出交接凭证留存。'
  }
}

export function clearTonightState() {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 忽略存储不可用
  }
}

export function downloadJson(filename: string, payload: unknown) {
  const text = JSON.stringify(payload, null, 2)
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }))
  const anchor = Object.assign(document.createElement('a'), { href: url, download: filename })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
