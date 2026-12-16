import { expect, mock, test } from 'claude-code/testing'

const T0 = 1_800_000_000_000

// What each interface language should show. zh-TW keeps the original assertions.
const SAY = {
  en: {
    kickoff: 'Persistent mode',
    round1: 'round 1',
    round2: 'round 2',
    sleeping: 'Sleeping until',
    woke: 'woke up',
    rejected: 'Rejected',
    lastVerifyFailed: 'The last verify failed',
    accepted: 'Accepted',
    doneToast: 'done',
    resumedContext: 'continues the Persistent run',
    wrap: 'wrap-up',
    bandLeft: '2h left',
  },
  'zh-TW': {
    kickoff: 'Persistent 模式',
    round1: '第 1 輪',
    round2: '第 2 輪',
    sleeping: '休息到',
    woke: '醒來',
    rejected: '退回',
    lastVerifyFailed: '上次驗收沒過',
    accepted: '已接受',
    doneToast: '完成',
    resumedContext: '接續 Persistent 任務',
    wrap: '收尾',
    bandLeft: '剩 2 小時',
  },
} as const

for (const language of ['en', 'zh-TW'] as const) {
const say = SAY[language]
const opts = { options: { language } }

test(`start, get sent back, sleep, wake, fail verify, pass verify, end (${language})`, opts, async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const submitted: string[] = []
  const toasts: string[] = []
  let verifyExit = 1

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { name: e.name } }) as never)
  on('tool.register', (_, e) => ({ value: { name: e.name } }) as never)
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text?: unknown }).text))
    return { value: undefined } as never
  })
  on('ui.notify', () => ({ value: { isSent: true, channel: 'terminal_bell' } }) as never)
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)
    return { text: e.text }
  })
  on('process.run', () => ({
    value: {
      exitCode: verifyExit,
      stdout: verifyExit === 0 ? 'all green' : '1 failing',
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }) as never)
  on('classic.Stop', () => ({}))

  await $.session.start({ cwd: '/tmp/x', surface: 'terminal', isInteractive: true })

  const call = (tool: string, input: Record<string, unknown>) =>
    $.tool.run({ tool, tool_use_id: `t${Math.random()}`, ...input } as never) as Promise<{ result: string }>

  // start
  const started = await call('mcp__persistent__start', {
    goal: '修好測試',
    criteria: 'npm test 全過',
    verify_command: 'npm test',
    hours: 1,
  })
  expect(started.result).toContain(say.kickoff)

  // trying to stop sends the model back
  const stop1 = await $.classic.Stop({ stop_hook_active: false })
  expect(stop1.block).toContain(say.round1)

  // checkpoint shows up in the next nudge
  await call('mcp__persistent__checkpoint', { progress: '修了 2 個', up_next: '修第 3 個' })
  const stop2 = await $.classic.Stop({ stop_hook_active: true })
  expect(stop2.block).toContain('修第 3 個')
  expect(stop2.block).toContain(say.round2)

  // sleep: stopping is allowed, and the alarm wakes it later
  const slept = await call('mcp__persistent__sleep', { minutes: 5, waiting_for: 'CI' })
  expect(slept.result).toContain(say.sleeping)
  const stop3 = await $.classic.Stop({ stop_hook_active: false })
  expect(stop3.block).toBeUndefined()
  await clock.advance(60_000)
  expect(submitted.length).toBe(0)
  await clock.advance(5 * 60_000)
  expect(submitted.length).toBe(1)
  expect(submitted[0]).toContain(say.woke)
  expect(submitted[0]).toContain('CI')

  // done is refused while verify fails, and the failure is shown next round
  const refused = await call('mcp__persistent__done', { summary: 'ok', evidence: 'ran tests' })
  expect(refused.result).toContain(say.rejected)
  const stop4 = await $.classic.Stop({ stop_hook_active: false })
  expect(stop4.block).toContain(say.lastVerifyFailed)

  // done passes once verify passes, and stopping is then allowed
  verifyExit = 0
  const accepted = await call('mcp__persistent__done', { summary: 'ok', evidence: 'ran tests' })
  expect(accepted.result).toContain(say.accepted)
  const stop5 = await $.classic.Stop({ stop_hook_active: false })
  expect(stop5.block).toBeUndefined()
  expect(toasts.some(t => t.includes(say.doneToast))).toBe(true)
})

test(`the deadline wraps up and Esc pauses (${language})`, opts, async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { name: e.name } }) as never)
  on('tool.register', (_, e) => ({ value: { name: e.name } }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.notify', () => ({ value: { isSent: true, channel: 'terminal_bell' } }) as never)
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  on('classic.Stop', () => ({}))
  on('session.stop', (_, e) => ({ isTurnRunning: e.isTurnRunning }) as never)
  await $.session.start({ cwd: '/tmp/x', surface: 'terminal', isInteractive: true })

  await $.tool.run({ tool: 'mcp__persistent__start', tool_use_id: 'a', goal: 'g', criteria: 'c', hours: 0.5 } as never)

  // Esc pauses: stop is allowed
  await $.session.stop({ isTurnRunning: true } as never)
  expect((await $.classic.Stop({ stop_hook_active: false })).block).toBeUndefined()

  // the person writes: it resumes, and the prompt carries the run's context
  const resumed = await $.prompt.submit({ text: '先修 A 再修 B' } as never)
  expect(resumed.context?.join('\n') ?? '').toContain(say.resumedContext)
  expect((await $.classic.Stop({ stop_hook_active: false })).block).toContain(say.round1)

  // past the deadline: one wrap-up nudge, then the run ends
  await clock.advance(31 * 60_000)
  expect((await $.classic.Stop({ stop_hook_active: false })).block).toContain(say.wrap)
  expect((await $.classic.Stop({ stop_hook_active: false })).block).toBeUndefined()
  expect((await $.classic.Stop({ stop_hook_active: false })).block).toBeUndefined()
})

test(`the band shows the run on every surface (${language})`, opts, async ($, on) => {
  mock.clock(on, { now: T0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { name: e.name } }) as never)
  on('tool.register', (_, e) => ({ value: { name: e.name } }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  await $.session.start({ cwd: '/tmp/x', surface: 'terminal', isInteractive: true })
  await $.tool.run({ tool: 'mcp__persistent__start', tool_use_id: 'b', goal: 'g', criteria: 'c', hours: 2 } as never)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'persistent', surface, component: 'AbovePrompt', props: { bodyColumns: 100 } } as never)
    const text = await ui.find({ type: 'Text', text: /Persistent/ })
    expect(text?.text ?? '').toContain(say.bandLeft)
    await ui.unmount()
  }
})
}
