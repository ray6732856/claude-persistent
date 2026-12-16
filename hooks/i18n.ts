import type { PersistentRun, PersistentStatus } from '../types'

/** The interface languages. `en` is the default. */
export type Lang = 'en' | 'zh-TW'

export const LANGS: readonly Lang[] = ['en', 'zh-TW']

/** Reads the `language` option; anything unknown falls back to English. */
export function toLang(value: unknown): Lang {
  return value === 'zh-TW' ? 'zh-TW' : 'en'
}

export const TOOL = {
  start: 'mcp__persistent__start',
  checkpoint: 'mcp__persistent__checkpoint',
  sleep: 'mcp__persistent__sleep',
  waitForUser: 'mcp__persistent__wait_for_user',
  done: 'mcp__persistent__done',
  status: 'mcp__persistent__status',
} as const

export type ToolName = 'start' | 'checkpoint' | 'sleep' | 'wait_for_user' | 'done' | 'status'

export type ToolText = {
  title: string
  description: string
  props: Record<string, string>
}

/** Everything the plugin says, in one language. */
export type Text = {
  duration: (hours: number, minutes: number) => string

  // /persistent argument errors
  errHours: string
  errVerify: string
  errCriteria: string
  errMaxRounds: string
  errNoGoal: string

  // messages sent to the model
  briefing: (run: PersistentRun) => string
  rules: string
  kickoff: (run: PersistentRun, left: string, until: string) => string
  continue: (run: PersistentRun, elapsed: string, left: string) => string
  wake: (run: PersistentRun, left: string) => string
  resume: (run: PersistentRun, left: string) => string
  wrap: (run: PersistentRun, why: string) => string
  whyDeadline: string
  whyRoundCap: (max: number) => string
  resumedContext: (left: string, goal: string) => string
  stoppedContext: string

  // status
  statusLabel: Record<PersistentStatus, string>
  noRun: string
  statusText: (run: PersistentRun, s: { elapsed: string; left: string; until: string; sleepUntil: string; verifyAt: string }) => string
  help: string

  // the slash command
  commandDescription: string
  commandArgumentHint: string
  noLiveRun: string
  stopped: (elapsed: string, rounds: number) => string
  noteStopped: string
  paused: string
  notePaused: string
  nothingToResume: string
  budgetUsedUp: string
  continuing: string
  alreadyRunning: (label: string, goal: string) => string
  started: (budget: string, until: string) => string

  // tools
  tools: Record<ToolName, ToolText>
  toolAlready: (status: string, goal: string) => string
  toolNeedsGoal: string
  toolStartToast: (budget: string) => string
  toolFailed: (tool: string) => string
  checkpointSaved: (left: string) => string
  noActiveRun: string
  noRunToSleep: string
  sleepingUntil: (until: string, length: string) => string
  waitNotifyFallback: string
  waitNotifyTitle: string
  waitAnswer: string
  noRunToComplete: string
  needEvidence: string
  verifyCouldNotFinish: (why: string) => string
  verifyRejected: (command: string, tail: string) => string
  doneToast: (goal: string, elapsed: string, rounds: number) => string
  accepted: (hasVerify: boolean) => string

  // the loop and the brakes
  endedToast: (why: string) => string
  noteEsc: string
  escToast: string

  // the band above the prompt
  bandRound: (round: number, left: string) => string
  bandSleeping: (until: string, reason: string) => string
  bandWaiting: (note: string) => string
  bandPaused: string
  bandNext: (upNext: string) => string
}

const en: Text = {
  duration: (h, m) => (h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`),

  errHours: '--hours needs a positive number, for example --hours 4',
  errVerify: '--verify needs a command, for example --verify "npm test"',
  errCriteria: '--criteria needs the completion criteria',
  errMaxRounds: '--max-rounds needs a positive whole number',
  errNoGoal: 'Write the goal after /persistent, for example /persistent --hours 4 --verify "npm test" make every test pass',

  briefing: run => {
    const lines = [
      `Goal: ${run.goal}`,
      `Done when: ${run.criteria || `not set yet. First use ${TOOL.checkpoint} to write concrete, checkable completion criteria`}`,
    ]
    if (run.verify) lines.push(`Verify command (runs automatically when you call done): ${run.verify}`)
    if (run.progress) lines.push(`Progress so far: ${run.progress}`)
    if (run.upNext) lines.push(`The next step you wrote last time: ${run.upNext}`)
    if (run.lastVerify && !run.lastVerify.isPassed) lines.push(`The last verify failed. End of its output:\n${run.lastVerify.tail}`)
    return lines.join('\n')
  },
  rules: [
    'How to work:',
    `1. Don't wait for the user's next message. Whenever you try to stop you will be sent back, until you call done, the time runs out or the user stops the run.`,
    `2. After each chunk of work, call ${TOOL.checkpoint} to save progress and the next step. That is how you pick up again after the conversation is compacted.`,
    `3. To wait for something external (CI, a deploy, a scheduled job, someone's reply), call ${TOOL.sleep} and end your turn. Don't poll in a loop.`,
    `4. If you need the user to decide something, or the next step is outside what you are allowed to do, call ${TOOL.waitForUser} with a clear question and end your turn. Don't overstep.`,
    `5. Call ${TOOL.done} with evidence only when the criteria are really met. If there is a verify command the system runs it, and a failure sends you back.`,
    '6. Run independent work in parallel with subagents. If the same approach fails twice, change course: question your assumptions before retrying.',
    '7. Permissions, sandboxing and existing safety rules all still apply. Persistent mode grants no extra authority.',
  ].join('\n'),
  kickoff: (run, left, until) =>
    [
      `Work on the goal below in Persistent mode. Time budget: ${left} (until ${until}), at most ${run.maxRounds} rounds.`,
      '',
      en.briefing(run),
      '',
      en.rules,
    ].join('\n'),
  continue: (run, elapsed, left) =>
    [
      `[Persistent round ${run.rounds} · ${elapsed} in · ${left} left]`,
      "You haven't called done yet, so keep going. First check that the last round's result really holds, then choose the next step.",
      '',
      en.briefing(run),
      '',
      `Remember: ${TOOL.sleep} to wait for something external, ${TOOL.waitForUser} when the user must decide, ${TOOL.done} when finished.`,
    ].join('\n'),
  wake: (run, left) =>
    [
      `[Persistent woke up · ${left} left]`,
      `Before sleeping you said you were waiting for: ${run.sleepReason || '(not given)'}`,
      'Check where that stands now, then decide: keep working, sleep again, or wrap up.',
      '',
      en.briefing(run),
    ].join('\n'),
  resume: (run, left) =>
    [`[Persistent resumed · ${left} left]`, 'The user wants you to carry on.', '', en.briefing(run), '', en.rules].join('\n'),
  wrap: (run, why) =>
    [
      `[Persistent wrap-up: ${why}]`,
      `Don't start new work. Save the final state with ${TOOL.checkpoint}, then write a report for the user: what was done, the evidence, what is unfinished, and the suggested next steps. Then stop.`,
      '',
      en.briefing(run),
    ].join('\n'),
  whyDeadline: 'time budget used up',
  whyRoundCap: max => `reached the ${max}-round limit`,
  resumedContext: (left, goal) =>
    `This message continues the Persistent run (${left} left). Fold the user's input into the plan, then keep going toward the goal: ${goal}`,
  stoppedContext: 'The user ended Persistent mode. Do not continue the persistent goal unless asked again.',

  statusLabel: {
    working: 'working',
    sleeping: 'sleeping',
    'waiting-user': 'waiting for you',
    paused: 'paused',
    wrapping: 'wrapping up',
    done: 'done',
    ended: 'ended',
  },
  noRun: 'No Persistent run right now. Start one with /persistent <goal>, or see /persistent help.',
  statusText: (run, s) => {
    const lines = [
      `Status: ${en.statusLabel[run.status]}${run.note ? ` (${run.note})` : ''}`,
      `Goal: ${run.goal}`,
      `Done when: ${run.criteria || '(not set yet)'}`,
      `Verify command: ${run.verify || '(none)'}`,
      `Elapsed: ${s.elapsed} · Left: ${s.left} (until ${s.until})`,
      `Rounds: ${run.rounds} / ${run.maxRounds}`,
    ]
    if (run.status === 'sleeping') lines.push(`Sleeping until ${s.sleepUntil}, waiting for: ${run.sleepReason}`)
    if (run.progress) lines.push(`Progress: ${run.progress}`)
    if (run.upNext) lines.push(`Next step: ${run.upNext}`)
    if (run.lastVerify) lines.push(`Last verify: ${run.lastVerify.isPassed ? 'passed' : 'failed'} (${s.verifyAt})`)
    return lines.join('\n')
  },
  help: [
    '/persistent <goal>   start a run, for example:',
    '  /persistent --hours 4 --verify "npm test" fix every failing test',
    'Options:',
    '  --hours N           time budget, default 8, at most 24',
    '  --verify "command"  verify command the system runs when Claude calls done, a failure sends it back',
    '  --criteria "text"   completion criteria, Claude writes its own if you leave this out',
    '  --max-rounds N      how many times it can be sent back, default 300',
    'Other commands:',
    '  /persistent status  show progress',
    '  /persistent pause   pause (Esc pauses too)',
    '  /persistent resume  carry on',
    '  /persistent stop    end the run',
    'While it is paused or waiting for you, just reply and it carries on.',
  ].join('\n'),

  commandDescription: 'Persistent mode: keep Claude working on one goal for hours (/persistent help for usage)',
  commandArgumentHint: '[--hours N] [--verify "command"] <goal> | status | pause | resume | stop',
  noLiveRun: 'No Persistent run is in progress.',
  stopped: (elapsed, rounds) => `Ended the Persistent run (ran ${elapsed}, ${rounds} rounds).`,
  noteStopped: 'ended by the user',
  paused: 'Paused. /persistent resume or just reply to carry on.',
  notePaused: 'paused by the user',
  nothingToResume: 'There is no Persistent run to resume.',
  budgetUsedUp: 'The time budget is used up. Start again with /persistent --hours N <goal>.',
  continuing: 'Carrying on.',
  alreadyRunning: (label, goal) => `A Persistent run is already going (${label}): ${goal}\nRun /persistent stop before starting a new one.`,
  started: (budget, until) => `Persistent started, budget ${budget} (until ${until}). Press Esc to pause, /persistent stop to end.`,

  tools: {
    start: {
      title: 'Persistent: start',
      description:
        'Start Persistent mode on one goal: you keep working across many turns (up to a time budget) and are re-prompted whenever you try to stop, until you call done. Call this ONLY when the user explicitly asks, in their own words, for persistent / long-running / keep-going-until-done work. Write concrete, verifiable criteria. Give verify_command when a shell command can prove completion (tests, build, benchmark).',
      props: {
        goal: "The outcome to reach, in the user's words.",
        criteria: 'Concrete, checkable completion criteria.',
        verify_command: 'Optional shell command run in the session folder when you call done; exit code 0 means pass.',
        hours: 'Time budget in hours, default 8, max 24.',
        max_rounds: 'Max re-prompts, default 300.',
      },
    },
    checkpoint: {
      title: 'Persistent: checkpoint',
      description:
        'Persistent mode: record progress and the next step so the run survives compaction and you can resume cleanly. Call after each meaningful chunk of work. May also set or sharpen the completion criteria.',
      props: {
        progress: 'What is now true or done, with evidence pointers.',
        up_next: 'The very next concrete step.',
        criteria: 'Optional: set or refine the completion criteria.',
      },
    },
    sleep: {
      title: 'Persistent: sleep',
      description:
        'Persistent mode: rest without spending tokens while waiting for something external (CI, a deploy, a scheduled job, someone else). You are woken automatically after the given minutes (1 to 720), or earlier if the user writes. After calling this, end your turn. Do not use it to wait on work you could do now.',
      props: {
        minutes: 'How long to rest. Short (2 to 10) for CI, longer for slow jobs.',
        waiting_for: 'What you are waiting for and what to check on waking.',
      },
    },
    wait_for_user: {
      title: 'Persistent: wait for user',
      description:
        'Persistent mode: pause because you need a decision, approval, credential or information only the user can give, or the next step is outside your authorization. Ask one clear question, then end your turn. The run resumes when the user replies.',
      props: { question: 'The one question or approval you need.' },
    },
    done: {
      title: 'Persistent: done',
      description:
        'Persistent mode: declare the goal complete. Give evidence that each completion criterion is met. If the run has a verify command it is executed now, and a failure sends you back to work. After it is accepted, write the final report to the user and end your turn.',
      props: {
        summary: 'What was achieved.',
        evidence: 'How each criterion was verified (commands, outputs, files).',
      },
    },
    status: {
      title: 'Persistent: status',
      description: 'Persistent mode: read the clock and the run state (time left, rounds, criteria, last checkpoint).',
      props: {},
    },
  },
  toolAlready: (status, goal) => `A Persistent run is already ${status}: "${goal}". Ask the user to /persistent stop it first.`,
  toolNeedsGoal: 'goal and criteria are both required.',
  toolStartToast: budget => `Persistent started, budget ${budget}`,
  toolFailed: tool => `Persistent tool failed: ${tool}. Try again or ask the user to run /persistent status.`,
  checkpointSaved: left => `Checkpoint saved. Time left: ${left}.`,
  noActiveRun: 'No Persistent run is active.',
  noRunToSleep: 'No working Persistent run to put to sleep.',
  sleepingUntil: (until, length) =>
    `Sleeping until ${until} (${length}). End your turn now. You will be woken automatically, or earlier if the user writes.`,
  waitNotifyFallback: 'Persistent needs your reply',
  waitNotifyTitle: 'Persistent is waiting for you',
  waitAnswer: 'Paused for the user. Ask the question plainly in your reply, then end your turn. The run resumes when they answer.',
  noRunToComplete: 'No working Persistent run to complete.',
  needEvidence: 'Rejected: give evidence for each completion criterion.',
  verifyCouldNotFinish: why => `verify command could not finish: ${why}`,
  verifyRejected: (command, tail) => `Rejected: the verify command failed, so the goal is not done. Keep working.\n$ ${command}\n${tail}`,
  doneToast: (goal, elapsed, rounds) => `Persistent done: ${goal} (${elapsed}, ${rounds} rounds)`,
  accepted: hasVerify =>
    `Accepted${hasVerify ? ' (verify command passed)' : ''}. Now write the final report to the user: what was done, the evidence, anything left, suggested next steps. Then end your turn.`,

  endedToast: why => `Persistent ended: ${why}`,
  noteEsc: 'Esc pressed',
  escToast: 'Persistent paused. Reply or /persistent resume to carry on.',

  bandRound: (round, left) => `round ${round} · ${left} left`,
  bandSleeping: (until, reason) => `sleeping until ${until} · waiting for ${reason}`,
  bandWaiting: note => `waiting for your reply: ${note}`,
  bandPaused: 'reply or /persistent resume to carry on',
  bandNext: upNext => ` · next: ${upNext}`,
}

const zhTW: Text = {
  duration: (h, m) => (h === 0 ? `${m} 分` : m === 0 ? `${h} 小時` : `${h} 小時 ${m} 分`),

  errHours: '--hours 要接正數，例如 --hours 4',
  errVerify: '--verify 要接一段指令，例如 --verify "npm test"',
  errCriteria: '--criteria 要接完成條件',
  errMaxRounds: '--max-rounds 要接正整數',
  errNoGoal: '請在 /persistent 後面寫目標，例如 /persistent --hours 4 --verify "npm test" 把測試全部修到通過',

  briefing: run => {
    const lines = [
      `目標：${run.goal}`,
      `完成條件：${run.criteria || '還沒定。先用 ' + TOOL.checkpoint + ' 寫下具體、可以驗證的完成條件'}`,
    ]
    if (run.verify) lines.push(`驗收指令（呼叫 done 時系統會自己跑）：${run.verify}`)
    if (run.progress) lines.push(`目前進度：${run.progress}`)
    if (run.upNext) lines.push(`你上次寫的下一步：${run.upNext}`)
    if (run.lastVerify && !run.lastVerify.isPassed) lines.push(`上次驗收沒過，輸出結尾：\n${run.lastVerify.tail}`)
    return lines.join('\n')
  },
  rules: [
    '做法：',
    `1. 不用等使用者下一句。你想停的時候系統會把你叫回來，直到呼叫 done、時間用完或使用者喊停。`,
    `2. 每完成一段，用 ${TOOL.checkpoint} 記下進度和下一步，壓縮對話後靠它接續。`,
    `3. 要等外部事件（CI、部署、排程、別人回覆）就呼叫 ${TOOL.sleep}，然後結束這一輪，不要空轉輪詢。`,
    `4. 需要使用者決定、或超出目前授權的事，呼叫 ${TOOL.waitForUser} 寫清楚問題，然後結束這一輪。不要自己越權。`,
    `5. 真的達成完成條件才呼叫 ${TOOL.done} 並附證據。設了驗收指令的話系統會自己跑，沒過會退回。`,
    '6. 可以獨立進行的工作用子代理平行做。同一個方法失敗兩次就換路，先懷疑自己的假設，不要原地重試。',
    '7. 權限、沙盒和既有的安全規則都照舊，持續模式不會放寬任何授權。',
  ].join('\n'),
  kickoff: (run, left, until) =>
    [
      `用 Persistent 模式處理下面這個目標，時間預算 ${left}（到 ${until}），最多 ${run.maxRounds} 輪。`,
      '',
      zhTW.briefing(run),
      '',
      zhTW.rules,
    ].join('\n'),
  continue: (run, elapsed, left) =>
    [
      `[Persistent 第 ${run.rounds} 輪 · 已做 ${elapsed} · 剩 ${left}]`,
      '你還沒呼叫 done，請接著做。先看上一輪的結果是否真的成立，再決定下一步。',
      '',
      zhTW.briefing(run),
      '',
      `記得：等外部事件用 ${TOOL.sleep}，需要使用者決定用 ${TOOL.waitForUser}，完成用 ${TOOL.done}。`,
    ].join('\n'),
  wake: (run, left) =>
    [
      `[Persistent 醒來 · 剩 ${left}]`,
      `你睡前說要等：${run.sleepReason || '（沒寫）'}`,
      '先檢查那件事現在的狀態，再決定繼續做、再睡一次，或收尾。',
      '',
      zhTW.briefing(run),
    ].join('\n'),
  resume: (run, left) =>
    [`[Persistent 繼續 · 剩 ${left}]`, '使用者要你接著做。', '', zhTW.briefing(run), '', zhTW.rules].join('\n'),
  wrap: (run, why) =>
    [
      `[Persistent 收尾：${why}]`,
      '不要再開新工作。用 ' + TOOL.checkpoint + ' 記下最後狀態，然後寫一份給使用者的報告：做了什麼、證據、還沒完成的部分、建議的下一步。寫完就結束。',
      '',
      zhTW.briefing(run),
    ].join('\n'),
  whyDeadline: '時間預算用完',
  whyRoundCap: max => `到達 ${max} 輪上限`,
  resumedContext: (left, goal) => `這則訊息接續 Persistent 任務（剩 ${left}）。把使用者說的併進計畫，然後繼續朝目標做：${goal}`,
  stoppedContext: '使用者結束了 Persistent 模式。除非使用者再次要求，不要繼續這個目標。',

  statusLabel: {
    working: '工作中',
    sleeping: '休息中',
    'waiting-user': '等你回覆',
    paused: '已暫停',
    wrapping: '收尾中',
    done: '已完成',
    ended: '已結束',
  },
  noRun: '目前沒有 Persistent 任務。用 /persistent <目標> 開始，/persistent help 看用法。',
  statusText: (run, s) => {
    const lines = [
      `狀態：${zhTW.statusLabel[run.status]}${run.note ? `（${run.note}）` : ''}`,
      `目標：${run.goal}`,
      `完成條件：${run.criteria || '（還沒定）'}`,
      `驗收指令：${run.verify || '（無）'}`,
      `已做：${s.elapsed} · 剩：${s.left}（到 ${s.until}）`,
      `輪數：${run.rounds} / ${run.maxRounds}`,
    ]
    if (run.status === 'sleeping') lines.push(`休息到 ${s.sleepUntil}，在等：${run.sleepReason}`)
    if (run.progress) lines.push(`進度：${run.progress}`)
    if (run.upNext) lines.push(`下一步：${run.upNext}`)
    if (run.lastVerify) lines.push(`上次驗收：${run.lastVerify.isPassed ? '通過' : '沒過'}（${s.verifyAt}）`)
    return lines.join('\n')
  },
  help: [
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
  ].join('\n'),

  commandDescription: 'Persistent 模式：讓 Claude 對一個目標持續做好幾個小時（/persistent help 看用法）',
  commandArgumentHint: '[--hours N] [--verify "指令"] <目標> | status | pause | resume | stop',
  noLiveRun: '目前沒有進行中的 Persistent 任務。',
  stopped: (elapsed, rounds) => `已結束 Persistent 任務（做了 ${elapsed}，${rounds} 輪）。`,
  noteStopped: '使用者結束',
  paused: '已暫停。/persistent resume 或直接回覆就會接著做。',
  notePaused: '使用者暫停',
  nothingToResume: '沒有可以繼續的 Persistent 任務。',
  budgetUsedUp: '時間預算已經用完。用 /persistent --hours N <目標> 重新開始。',
  continuing: '接著做。',
  alreadyRunning: (label, goal) => `已經有一個 Persistent 任務（${label}）：${goal}\n先 /persistent stop 再開新的。`,
  started: (budget, until) => `Persistent 開始，預算 ${budget}（到 ${until}）。按 Esc 暫停，/persistent stop 結束。`,

  tools: {
    start: {
      title: 'Persistent：開始',
      description:
        '對一個目標開始 Persistent 模式：你會跨很多輪持續做（在時間預算內），每次想停都會被叫回來，直到呼叫 done。只有使用者親口要求持續、長時間、做到完成為止的工作時才呼叫。完成條件要具體、可以驗證。有指令能證明完成（測試、建置、效能量測）時，請給 verify_command。',
      props: {
        goal: '要達成的結果，用使用者自己的話寫。',
        criteria: '具體、可以檢查的完成條件。',
        verify_command: '選填。呼叫 done 時在工作資料夾執行的 shell 指令，結束碼 0 代表通過。',
        hours: '時間預算（小時），預設 8，最多 24。',
        max_rounds: '最多被叫回幾次，預設 300。',
      },
    },
    checkpoint: {
      title: 'Persistent：記進度',
      description:
        'Persistent 模式：記下進度和下一步，讓任務撐過對話壓縮、之後能順利接續。每完成一段有意義的工作就呼叫。也可以順便設定或修正完成條件。',
      props: {
        progress: '現在什麼已經成立或做完，附上證據在哪裡。',
        up_next: '下一個具體步驟。',
        criteria: '選填。設定或修正完成條件。',
      },
    },
    sleep: {
      title: 'Persistent：休息',
      description:
        'Persistent 模式：等外部事件（CI、部署、排程、別人）時休息，不花 token。過了指定分鐘數（1 到 720）會自動叫醒你，使用者先寫訊息的話會更早醒。呼叫後請結束這一輪。現在就能做的工作不要用它來等。',
      props: {
        minutes: '休息多久。等 CI 短一點（2 到 10），慢的工作長一點。',
        waiting_for: '你在等什麼，醒來要檢查什麼。',
      },
    },
    wait_for_user: {
      title: 'Persistent：等使用者',
      description:
        'Persistent 模式：需要只有使用者能給的決定、批准、憑證或資訊，或下一步超出你的授權時暫停。問一個清楚的問題，然後結束這一輪。使用者回覆後任務會接著做。',
      props: { question: '你需要的那一個問題或批准。' },
    },
    done: {
      title: 'Persistent：完成',
      description:
        'Persistent 模式：宣告目標完成。逐條附上完成條件成立的證據。任務有驗收指令的話會立刻執行，沒過就退回繼續做。通過後寫最終報告給使用者，然後結束這一輪。',
      props: {
        summary: '達成了什麼。',
        evidence: '每個條件怎麼驗證的（指令、輸出、檔案）。',
      },
    },
    status: {
      title: 'Persistent：狀態',
      description: 'Persistent 模式：看時間和任務狀態（剩多少時間、輪數、完成條件、上次記的進度）。',
      props: {},
    },
  },
  toolAlready: (status, goal) => `已經有一個 Persistent 任務在${status}：「${goal}」。請使用者先 /persistent stop。`,
  toolNeedsGoal: 'goal 和 criteria 都要填。',
  toolStartToast: budget => `Persistent 開始，預算 ${budget}`,
  toolFailed: tool => `Persistent 工具出錯：${tool}。再試一次，或請使用者執行 /persistent status。`,
  checkpointSaved: left => `進度已記下。剩 ${left}。`,
  noActiveRun: '目前沒有進行中的 Persistent 任務。',
  noRunToSleep: '沒有工作中的 Persistent 任務可以休息。',
  sleepingUntil: (until, length) => `休息到 ${until}（${length}）。現在結束這一輪。時間到會自動叫醒你，使用者先寫訊息的話會更早醒。`,
  waitNotifyFallback: 'Persistent 需要你回覆',
  waitNotifyTitle: 'Persistent 等你回覆',
  waitAnswer: '已暫停等使用者。在回覆裡把問題直接問清楚，然後結束這一輪。使用者回答後任務會接著做。',
  noRunToComplete: '沒有工作中的 Persistent 任務可以完成。',
  needEvidence: '退回：請逐條附上完成條件的證據。',
  verifyCouldNotFinish: why => `驗收指令沒跑完：${why}`,
  verifyRejected: (command, tail) => `退回：驗收指令沒過，目標還沒完成，請繼續做。\n$ ${command}\n${tail}`,
  doneToast: (goal, elapsed, rounds) => `Persistent 完成：${goal}（${elapsed}，${rounds} 輪）`,
  accepted: hasVerify =>
    `已接受${hasVerify ? '（驗收指令通過）' : ''}。現在寫最終報告給使用者：做了什麼、證據、還剩什麼、建議的下一步。寫完結束這一輪。`,

  endedToast: why => `Persistent 結束：${why}`,
  noteEsc: '按了 Esc',
  escToast: 'Persistent 已暫停。直接回覆或 /persistent resume 會接著做。',

  bandRound: (round, left) => `第 ${round} 輪 · 剩 ${left}`,
  bandSleeping: (until, reason) => `睡到 ${until} · 等 ${reason}`,
  bandWaiting: note => `等你回覆：${note}`,
  bandPaused: '直接回覆或 /persistent resume 接著做',
  bandNext: upNext => ` · 下一步：${upNext}`,
}

export const TEXT: Record<Lang, Text> = { en, 'zh-TW': zhTW }
