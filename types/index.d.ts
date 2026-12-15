export type PersistentStatus =
  | 'working'
  | 'sleeping'
  | 'waiting-user'
  | 'paused'
  | 'wrapping'
  | 'done'
  | 'ended'

export type PersistentVerify = {
  isPassed: boolean
  at: number
  tail: string
}

export type PersistentRun = {
  id: string
  goal: string
  criteria: string
  verify: string
  startedAt: number
  deadline: number
  status: PersistentStatus
  rounds: number
  maxRounds: number
  progress: string
  upNext: string
  sleepUntil: number
  sleepReason: string
  note: string
  lastVerify: PersistentVerify | null
}

declare module 'claude-code' {
  interface PluginState {
    persistent: { run: PersistentRun | null }
  }
}
