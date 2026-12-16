import type { PersistentRun, PersistentStatus } from '../types'
import { TEXT, TOOL, type Lang } from './i18n'

export { LANGS, TEXT, TOOL, toLang, type Lang } from './i18n'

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

export function fmtDuration(ms: number, lang: Lang = 'en'): string {
  const total = Math.max(0, Math.round(ms / MINUTE))
  return TEXT[lang].duration(Math.floor(total / 60), total % 60)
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

export function parseArgs(args: string, lang: Lang = 'en'): ParsedArgs {
  const t = TEXT[lang]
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
      if (!Number.isFinite(n) || n <= 0) return { kind: 'error', message: t.errHours }
      hours = clamp(n, 0.05, MAX_HOURS)
      i++
    } else if (w === '--verify' || w === '-v') {
      if (!val) return { kind: 'error', message: t.errVerify }
      verify = val
      i++
    } else if (w === '--criteria' || w === '-c') {
      if (!val) return { kind: 'error', message: t.errCriteria }
      criteria = val
      i++
    } else if (w === '--max-rounds') {
      const n = Number(val)
      if (!Number.isFinite(n) || n < 1) return { kind: 'error', message: t.errMaxRounds }
      maxRounds = clamp(Math.floor(n), 1, 5000)
      i++
    } else {
      goal.push(w)
    }
  }
  const text = goal.join(' ').trim()
  if (!text) return { kind: 'error', message: t.errNoGoal }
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

export function kickoffMessage(run: PersistentRun, now: number, lang: Lang = 'en'): string {
  return TEXT[lang].kickoff(run, fmtDuration(run.deadline - now, lang), fmtClock(run.deadline))
}

export function continueMessage(run: PersistentRun, now: number, lang: Lang = 'en'): string {
  return TEXT[lang].continue(run, fmtDuration(now - run.startedAt, lang), fmtDuration(run.deadline - now, lang))
}

export function wakeMessage(run: PersistentRun, now: number, lang: Lang = 'en'): string {
  return TEXT[lang].wake(run, fmtDuration(run.deadline - now, lang))
}

export function resumeMessage(run: PersistentRun, now: number, lang: Lang = 'en'): string {
  return TEXT[lang].resume(run, fmtDuration(run.deadline - now, lang))
}

export function wrapMessage(run: PersistentRun, why: string, lang: Lang = 'en'): string {
  return TEXT[lang].wrap(run, why)
}

export type StopDecision = { block: string | null; next: PersistentRun | null }

/**
 * What the Stop hook does when the model tries to end its turn.
 * `backgroundCount` counts background tasks and session crons that will wake
 * the session on their own.
 */
export function decideStop(run: PersistentRun | null, now: number, backgroundCount: number, lang: Lang = 'en'): StopDecision {
  const t = TEXT[lang]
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
    const next: PersistentRun = { ...run, status: 'wrapping', note: t.whyDeadline }
    return { block: wrapMessage(next, t.whyDeadline, lang), next }
  }
  if (run.rounds >= run.maxRounds) {
    const why = t.whyRoundCap(run.maxRounds)
    const next: PersistentRun = { ...run, status: 'wrapping', note: why }
    return { block: wrapMessage(next, why, lang), next }
  }
  if (backgroundCount > 0) {
    // Something already running in the background will wake the session.
    return { block: null, next: null }
  }
  const next: PersistentRun = { ...run, rounds: run.rounds + 1 }
  return { block: continueMessage(next, now, lang), next }
}

export function statusLabel(status: PersistentStatus, lang: Lang = 'en'): string {
  return TEXT[lang].statusLabel[status]
}

export function statusText(run: PersistentRun | null, now: number, lang: Lang = 'en'): string {
  const t = TEXT[lang]
  if (!run) return t.noRun
  return t.statusText(run, {
    elapsed: fmtDuration(now - run.startedAt, lang),
    left: fmtDuration(run.deadline - now, lang),
    until: fmtClock(run.deadline),
    sleepUntil: fmtClock(run.sleepUntil),
    verifyAt: run.lastVerify ? fmtClock(run.lastVerify.at) : '',
  })
}

export function helpText(lang: Lang = 'en'): string {
  return TEXT[lang].help
}

export function tail(text: string, max = 3000): string {
  return text.length <= max ? text : '…' + text.slice(text.length - max)
}
