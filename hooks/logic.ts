import type { PersistentRun, PersistentStatus } from '../types'

export const TOOL = {
  start: 'mcp__persistent__start',
  checkpoint: 'mcp__persistent__checkpoint',
  sleep: 'mcp__persistent__sleep',
  waitForUser: 'mcp__persistent__wait_for_user',
  done: 'mcp__persistent__done',
  status: 'mcp__persistent__status',
} as const

export const HOUR = 3_600_000
export const MINUTE = 60_000
export const DEFAULT_HOURS = 8
export const MAX_HOURS = 24
export const DEFAULT_MAX_ROUNDS = 300
export const MAX_SLEEP_MINUTES = 720

/** Statuses in which the run is still alive and owns the session. */
export const LIVE: readonly PersistentStatus[] = ['working', 'sleeping', 'waiting-user', 'paused', 'wrapping']

export function isLive(run: PersistentRun | null | undefined): run is PersistentRun {
  return !!run && LIVE.includes(run.status)
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

export function fmtDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / MINUTE))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h === 0) return `${m} 分`
  if (m === 0) return `${h} 小時`
  return `${h} 小時 ${m} 分`
}

export function fmtClock(at: number): string {
  const d = new Date(at)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/** Splits a command line into words, keeping "quoted parts" together. */
export function tokenize(line: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(line)) !== null) out.push(m[1] ?? m[2] ?? m[3] ?? '')
  return out
}

export type ParsedArgs =
  | { kind: 'sub'; sub: 'status' | 'stop' | 'pause' | 'resume' }
  | { kind: 'help' }
  | { kind: 'start'; goal: string; hours: number; verify: string; criteria: string; maxRounds: number }
  | { kind: 'error'; message: string }

export function parseArgs(args: string): ParsedArgs {
  const words = tokenize(args.trim())
  if (words.length === 0) return { kind: 'sub', sub: 'status' }
  const first = words[0]
  if (first === 'status' || first === 'stop' || first === 'pause' || first === 'resume') {
    if (words.length === 1) return { kind: 'sub', sub: first }
  }
  if (first === 'help' || first === '--help') return { kind: 'help' }

  let hours = DEFAULT_HOURS
  let verify = ''
  let criteria = ''
  let maxRounds = DEFAULT_MAX_ROUNDS
  const goal: string[] = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i] ?? ''
    const val = words[i + 1]
    if (w === '--hours' || w === '-h') {
      const n = Number(val)
      if (!Number.isFinite(n) || n <= 0) return { kind: 'error', message: '--hours 要接正數，例如 --hours 4' }
      hours = clamp(n, 0.05, MAX_HOURS)
      i++
    } else if (w === '--verify' || w === '-v') {
      if (!val) return { kind: 'error', message: '--verify 要接一段指令，例如 --verify "npm test"' }
      verify = val
      i++
    } else if (w === '--criteria' || w === '-c') {
      if (!val) return { kind: 'error', message: '--criteria 要接完成條件' }
      criteria = val
      i++
    } else if (w === '--max-rounds') {
      const n = Number(val)
      if (!Number.isFinite(n) || n < 1) return { kind: 'error', message: '--max-rounds 要接正整數' }
      maxRounds = clamp(Math.floor(n), 1, 5000)
      i++
    } else {
      goal.push(w)
    }
  }
  const text = goal.join(' ').trim()
  if (!text) return { kind: 'error', message: '請在 /persistent 後面寫目標，例如 /persistent --hours 4 --verify "npm test" 把測試全部修到通過' }
  return { kind: 'start', goal: text, hours, verify, criteria, maxRounds }
}

export function newRun(input: {
  id: string
  goal: string
  criteria: string
  verify: string
  hours: number
  maxRounds: number
  now: number
}): PersistentRun {
  return {
    id: input.id,
    goal: input.goal,
    criteria: input.criteria,
    verify: input.verify,
    startedAt: input.now,
    deadline: input.now + clamp(input.hours, 0.05, MAX_HOURS) * HOUR,
    status: 'working',
    rounds: 0,
    maxRounds: input.maxRounds,
    progress: '',
    upNext: '',
    sleepUntil: 0,
    sleepReason: '',
    note: '',
    lastVerify: null,
  }
}

function header(run: PersistentRun, now: number): string {
  return `[Persistent 第 ${run.rounds} 輪 · 已做 ${fmtDuration(now - run.startedAt)} · 剩 ${fmtDuration(run.deadline - now)}]`
}

function briefing(run: PersistentRun): string {
  const lines = [
    `目標：${run.goal}`,
    `完成條件：${run.criteria || '還沒定。先用 ' + TOOL.checkpoint + ' 寫下具體、可以驗證的完成條件'}`,
  ]
  if (run.verify) lines.push(`驗收指令（呼叫 done 時系統會自己跑）：${run.verify}`)
  if (run.progress) lines.push(`目前進度：${run.progress}`)
  if (run.upNext) lines.push(`你上次寫的下一步：${run.upNext}`)
  if (run.lastVerify && !run.lastVerify.isPassed) lines.push(`上次驗收沒過，輸出結尾：\n${run.lastVerify.tail}`)
  return lines.join('\n')
}

export const RULES = [
  '做法：',
  `1. 不用等使用者下一句。你想停的時候系統會把你叫回來，直到呼叫 done、時間用完或使用者喊停。`,
  `2. 每完成一段，用 ${TOOL.checkpoint} 記下進度和下一步，壓縮對話後靠它接續。`,
  `3. 要等外部事件（CI、部署、排程、別人回覆）就呼叫 ${TOOL.sleep}，然後結束這一輪，不要空轉輪詢。`,
  `4. 需要使用者決定、或超出目前授權的事，呼叫 ${TOOL.waitForUser} 寫清楚問題，然後結束這一輪。不要自己越權。`,
  `5. 真的達成完成條件才呼叫 ${TOOL.done} 並附證據。設了驗收指令的話系統會自己跑，沒過會退回。`,
  '6. 可以獨立進行的工作用子代理平行做。同一個方法失敗兩次就換路，先懷疑自己的假設，不要原地重試。',
  '7. 權限、沙盒和既有的安全規則都照舊，持續模式不會放寬任何授權。',
].join('\n')

export function kickoffMessage(run: PersistentRun, now: number): string {
  return [
    `用 Persistent 模式處理下面這個目標，時間預算 ${fmtDuration(run.deadline - now)}（到 ${fmtClock(run.deadline)}），最多 ${run.maxRounds} 輪。`,
    '',
    briefing(run),
    '',
    RULES,
  ].join('\n')
}

export function continueMessage(run: PersistentRun, now: number): string {
  return [
    header(run, now),
    '你還沒呼叫 done，請接著做。先看上一輪的結果是否真的成立，再決定下一步。',
    '',
    briefing(run),
    '',
    `記得：等外部事件用 ${TOOL.sleep}，需要使用者決定用 ${TOOL.waitForUser}，完成用 ${TOOL.done}。`,
  ].join('\n')
}

export function wakeMessage(run: PersistentRun, now: number): string {
  return [
    `[Persistent 醒來 · 剩 ${fmtDuration(run.deadline - now)}]`,
    `你睡前說要等：${run.sleepReason || '（沒寫）'}`,
    '先檢查那件事現在的狀態，再決定繼續做、再睡一次，或收尾。',
    '',
    briefing(run),
  ].join('\n')
}

export function resumeMessage(run: PersistentRun, now: number): string {
  return [
    `[Persistent 繼續 · 剩 ${fmtDuration(run.deadline - now)}]`,
    '使用者要你接著做。',
    '',
    briefing(run),
    '',
    RULES,
  ].join('\n')
}

export function wrapMessage(run: PersistentRun, why: string): string {
  return [
    `[Persistent 收尾：${why}]`,
    '不要再開新工作。用 ' + TOOL.checkpoint + ' 記下最後狀態，然後寫一份給使用者的報告：做了什麼、證據、還沒完成的部分、建議的下一步。寫完就結束。',
    '',
    briefing(run),
  ].join('\n')
}

export type StopDecision = { block: string | null; next: PersistentRun | null }

/**
 * What the Stop hook does when the model tries to end its turn.
 * `backgroundCount` counts background tasks and session crons that will wake
 * the session on their own.
 */
export function decideStop(run: PersistentRun | null, now: number, backgroundCount: number): StopDecision {
  if (!run) return { block: null, next: null }
  switch (run.status) {
    case 'wrapping':
      return { block: null, next: { ...run, status: 'ended' } }
    case 'working':
      break
    default:
      return { block: null, next: null }
  }
  if (now >= run.deadline) {
    const next: PersistentRun = { ...run, status: 'wrapping', note: '時間預算用完' }
    return { block: wrapMessage(next, '時間預算用完'), next }
  }
  if (run.rounds >= run.maxRounds) {
    const next: PersistentRun = { ...run, status: 'wrapping', note: `到達 ${run.maxRounds} 輪上限` }
    return { block: wrapMessage(next, `到達 ${run.maxRounds} 輪上限`), next }
  }
  if (backgroundCount > 0) {
    // Something already running in the background will wake the session.
    return { block: null, next: null }
  }
  const next: PersistentRun = { ...run, rounds: run.rounds + 1 }
  return { block: continueMessage(next, now), next }
}

export function statusLabel(status: PersistentStatus): string {
  switch (status) {
    case 'working':
      return '工作中'
    case 'sleeping':
      return '休息中'
    case 'waiting-user':
      return '等你回覆'
    case 'paused':
      return '已暫停'
    case 'wrapping':
      return '收尾中'
    case 'done':
      return '已完成'
    case 'ended':
      return '已結束'
  }
}

export function statusText(run: PersistentRun | null, now: number): string {
  if (!run) return '目前沒有 Persistent 任務。用 /persistent <目標> 開始，/persistent help 看用法。'
  const lines = [
    `狀態：${statusLabel(run.status)}${run.note ? `（${run.note}）` : ''}`,
    `目標：${run.goal}`,
    `完成條件：${run.criteria || '（還沒定）'}`,
    `驗收指令：${run.verify || '（無）'}`,
    `已做：${fmtDuration(now - run.startedAt)} · 剩：${fmtDuration(run.deadline - now)}（到 ${fmtClock(run.deadline)}）`,
    `輪數：${run.rounds} / ${run.maxRounds}`,
  ]
  if (run.status === 'sleeping') lines.push(`休息到 ${fmtClock(run.sleepUntil)}，在等：${run.sleepReason}`)
  if (run.progress) lines.push(`進度：${run.progress}`)
  if (run.upNext) lines.push(`下一步：${run.upNext}`)
  if (run.lastVerify) lines.push(`上次驗收：${run.lastVerify.isPassed ? '通過' : '沒過'}（${fmtClock(run.lastVerify.at)}）`)
  return lines.join('\n')
}

export const HELP = [
  '/persistent <目標>　開始，例如：',
  '  /persistent --hours 4 --verify "npm test" 把失敗的測試全部修好',
  '選項：',
  '  --hours N　時間預算，預設 8，最多 24',
  '  --verify "指令"　完成時系統自己跑的驗收指令，沒過就退回',
  '  --criteria "條件"　完成條件，沒給的話 Claude 會先自己寫',
  '  --max-rounds N　最多被叫回幾次，預設 300',
  '其他：',
  '  /persistent status　看進度',
  '  /persistent pause　暫停（按 Esc 也會暫停）',
  '  /persistent resume　繼續',
  '  /persistent stop　結束',
  '暫停或等你回覆時，直接打字回覆也會讓它接著做。',
].join('\n')

export function tail(text: string, max = 3000): string {
  return text.length <= max ? text : '…' + text.slice(text.length - max)
}
