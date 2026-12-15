import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { PersistentRun } from '../types'
import {
  DEFAULT_HOURS,
  DEFAULT_MAX_ROUNDS,
  HELP,
  MAX_SLEEP_MINUTES,
  MINUTE,
  clamp,
  decideStop,
  fmtClock,
  fmtDuration,
  isLive,
  kickoffMessage,
  newRun,
  parseArgs,
  resumeMessage,
  statusLabel,
  statusText,
  tail,
  wakeMessage,
} from './logic'

const runRef = atom({ plugin: 'persistent', key: 'run' } as const, null)

/** How often the session-long ticker checks whether a sleeping run is due. */
const TICK_MS = 20_000

type Change = (run: PersistentRun | null) => PersistentRun | null

/** A tool answer: a plugin tool's result is the text the model reads. */
function answer(text: string, _meta: Record<string, unknown> = {}) {
  return { result: text }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

const patch =
  (fields: Partial<PersistentRun>): Change =>
  run =>
    run ? { ...run, ...fields } : run

export const register: Register = on => {
  // ---------------------------------------------------------------- session

  on('session.start', async ($, e, next) => {
    const started = await next(e)

    await $.command.register({
      name: 'persistent',
      description: 'Persistent 模式：讓 Claude 對一個目標持續做好幾個小時（/persistent help 看用法）',
      argumentHint: '[--hours N] [--verify "指令"] <目標> | status | pause | resume | stop',
    })

    await $.tool.register({
      name: 'start',
      title: 'Persistent: start',
      isDeferred: false,
      description:
        "Start Persistent mode on one goal: you keep working across many turns (up to a time budget) and are re-prompted whenever you try to stop, until you call done. Call this ONLY when the user explicitly asks, in their own words, for persistent / long-running / keep-going-until-done work. Write concrete, verifiable criteria. Give verify_command when a shell command can prove completion (tests, build, benchmark).",
      inputSchema: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: "The outcome to reach, in the user's words." },
          criteria: { type: 'string', description: 'Concrete, checkable completion criteria.' },
          verify_command: {
            type: 'string',
            description: 'Optional shell command run in the session folder when you call done; exit code 0 means pass.',
          },
          hours: { type: 'number', description: `Time budget in hours, default ${DEFAULT_HOURS}, max 24.` },
          max_rounds: { type: 'number', description: `Max re-prompts, default ${DEFAULT_MAX_ROUNDS}.` },
        },
        required: ['goal', 'criteria'],
      },
    })

    await $.tool.register({
      name: 'checkpoint',
      title: 'Persistent: checkpoint',
      isDeferred: false,
      description:
        'Persistent mode: record progress and the next step so the run survives compaction and you can resume cleanly. Call after each meaningful chunk of work. May also set or sharpen the completion criteria.',
      inputSchema: {
        type: 'object',
        properties: {
          progress: { type: 'string', description: 'What is now true or done, with evidence pointers.' },
          up_next: { type: 'string', description: 'The very next concrete step.' },
          criteria: { type: 'string', description: 'Optional: set or refine the completion criteria.' },
        },
        required: ['progress', 'up_next'],
      },
    })

    await $.tool.register({
      name: 'sleep',
      title: 'Persistent: sleep',
      isDeferred: false,
      description: `Persistent mode: rest without spending tokens while waiting for something external (CI, a deploy, a scheduled job, someone else). You are woken automatically after the given minutes (1 to ${MAX_SLEEP_MINUTES}), or earlier if the user writes. After calling this, end your turn. Do not use it to wait on work you could do now.`,
      inputSchema: {
        type: 'object',
        properties: {
          minutes: { type: 'number', description: 'How long to rest. Short (2 to 10) for CI, longer for slow jobs.' },
          waiting_for: { type: 'string', description: 'What you are waiting for and what to check on waking.' },
        },
        required: ['minutes', 'waiting_for'],
      },
    })

    await $.tool.register({
      name: 'wait_for_user',
      title: 'Persistent: wait for user',
      isDeferred: false,
      description:
        'Persistent mode: pause because you need a decision, approval, credential or information only the user can give, or the next step is outside your authorization. Ask one clear question, then end your turn. The run resumes when the user replies.',
      inputSchema: {
        type: 'object',
        properties: { question: { type: 'string', description: 'The one question or approval you need.' } },
        required: ['question'],
      },
    })

    await $.tool.register({
      name: 'done',
      title: 'Persistent: done',
      isDeferred: false,
      description:
        'Persistent mode: declare the goal complete. Give evidence that each completion criterion is met. If the run has a verify command it is executed now, and a failure sends you back to work. After it is accepted, write the final report to the user and end your turn.',
      inputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'What was achieved.' },
          evidence: { type: 'string', description: 'How each criterion was verified (commands, outputs, files).' },
        },
        required: ['summary', 'evidence'],
      },
    })

    await $.tool.register({
      name: 'status',
      title: 'Persistent: status',
      isDeferred: false,
      description: 'Persistent mode: read the clock and the run state (time left, rounds, criteria, last checkpoint).',
      inputSchema: { type: 'object', properties: {} },
    })

    // The alarm clock: wakes a sleeping run once its time comes. It lives for
    // the session (and restarts with the module), so a sleep survives reloads.
    let isTicking = false
    $.clock.every(TICK_MS, () => {
      if (isTicking) return
      isTicking = true
      void (async () => {
        try {
          const run = await read($, runRef)
          if (!run || run.status !== 'sleeping') return
          const now = await $.clock.now()
          if (now < run.sleepUntil) return
          const id = run.id
          const woke = await update(
            $,
            runRef,
            r => (r && r.id === id && r.status === 'sleeping' ? { ...r, status: 'working' as const, sleepUntil: 0 } : r),
            { lasts: 'transcript' },
          )
          if (woke && woke.id === id && woke.status === 'working') {
            await $.prompt.submit({ text: wakeMessage(woke, now) })
          }
        } finally {
          isTicking = false
        }
      })()
    })

    return started
  })

  // ---------------------------------------------------------------- command

  on('command.run', { command: 'persistent' }, async ($, e) => {
    const parsed = parseArgs(e.args)
    const now = await $.clock.now()
    const current = (await read($, runRef)) ?? null

    if (parsed.kind === 'help') return { text: HELP }
    if (parsed.kind === 'error') return { text: parsed.message }

    if (parsed.kind === 'sub') {
      if (parsed.sub === 'status') return { text: statusText(current, now) }

      if (parsed.sub === 'stop') {
        if (!isLive(current)) return { text: '目前沒有進行中的 Persistent 任務。' }
        await update($, runRef, patch({ status: 'ended', note: '使用者結束' }), { lasts: 'transcript' })
        return {
          text: `已結束 Persistent 任務（做了 ${fmtDuration(now - current.startedAt)}，${current.rounds} 輪）。`,
          context: ['The user ended Persistent mode. Do not continue the persistent goal unless asked again.'],
        }
      }

      if (parsed.sub === 'pause') {
        if (!isLive(current)) return { text: '目前沒有進行中的 Persistent 任務。' }
        await update($, runRef, patch({ status: 'paused', note: '使用者暫停' }), { lasts: 'transcript' })
        return { text: '已暫停。/persistent resume 或直接回覆就會接著做。' }
      }

      // resume
      if (!current || current.status === 'done' || current.status === 'ended') {
        return { text: '沒有可以繼續的 Persistent 任務。' }
      }
      if (now >= current.deadline) return { text: '時間預算已經用完。用 /persistent --hours N <目標> 重新開始。' }
      const resumed = await update($, runRef, patch({ status: 'working', note: '', sleepUntil: 0 }), { lasts: 'transcript' })
      if (resumed) {
        await $.prompt.submit({ text: resumeMessage(resumed, now), asUser: true, consent: 'Typed /persistent resume' })
      }
      return { text: '接著做。' }
    }

    // start
    if (isLive(current)) {
      return {
        text: `已經有一個 Persistent 任務（${statusLabel(current.status)}）：${current.goal}\n先 /persistent stop 再開新的。`,
      }
    }
    const run = newRun({
      id: crypto.randomUUID(),
      goal: parsed.goal,
      criteria: parsed.criteria,
      verify: parsed.verify,
      hours: parsed.hours,
      maxRounds: parsed.maxRounds,
      now,
    })
    await update($, runRef, () => run, { lasts: 'transcript' })
    await $.prompt.submit({ text: kickoffMessage(run, now), asUser: true, consent: 'Typed /persistent' })
    return {
      text: `Persistent 開始，預算 ${fmtDuration(run.deadline - now)}（到 ${fmtClock(run.deadline)}）。按 Esc 暫停，/persistent stop 結束。`,
    }
  })

  // ---------------------------------------------------------------- tools

  on('tool.run', { tool: 'mcp__persistent__start' }, async ($, e) => {
    const now = await $.clock.now()
    const current = (await read($, runRef)) ?? null
    if (isLive(current)) {
      return answer(
        `A Persistent run is already ${current.status}: "${current.goal}". Ask the user to /persistent stop it first.`,
        { isStarted: false },
      )
    }
    const goal = str(e.goal)
    const criteria = str(e.criteria)
    if (!goal || !criteria) return answer('goal and criteria are both required.', { isStarted: false })
    const hours = typeof e.hours === 'number' && e.hours > 0 ? e.hours : DEFAULT_HOURS
    const maxRounds =
      typeof e.max_rounds === 'number' && e.max_rounds >= 1
        ? clamp(Math.floor(e.max_rounds), 1, 5000)
        : DEFAULT_MAX_ROUNDS
    const run = newRun({ id: crypto.randomUUID(), goal, criteria, verify: str(e.verify_command), hours, maxRounds, now })
    await update($, runRef, () => run, { lasts: 'transcript' })
    $.ui.toast(`Persistent 開始，預算 ${fmtDuration(run.deadline - now)}`)
    return answer(kickoffMessage(run, now), { isStarted: true, deadline: run.deadline })
  }).catch(($, e, next) =>
    next.called ? next(e) : answer(`Persistent tool failed: ${String((e as { tool?: string }).tool)}. Try again or ask the user to run /persistent status.`),
  )

  on('tool.run', { tool: 'mcp__persistent__checkpoint' }, async ($, e) => {
    const current = (await read($, runRef)) ?? null
    if (!isLive(current)) return answer('No Persistent run is active.')
    const progress = str(e.progress)
    const upNext = str(e.up_next)
    const criteria = str(e.criteria)
    const saved = await update(
      $,
      runRef,
      run =>
        run
          ? {
              ...run,
              progress: progress || run.progress,
              upNext: upNext || run.upNext,
              criteria: criteria || run.criteria,
            }
          : run,
      { lasts: 'transcript' },
    )
    const now = await $.clock.now()
    return answer(`Checkpoint saved. Time left: ${fmtDuration((saved?.deadline ?? now) - now)}.`)
  }).catch(($, e, next) =>
    next.called ? next(e) : answer(`Persistent tool failed: ${String((e as { tool?: string }).tool)}. Try again or ask the user to run /persistent status.`),
  )

  on('tool.run', { tool: 'mcp__persistent__sleep' }, async ($, e) => {
    const current = (await read($, runRef)) ?? null
    if (!current || current.status !== 'working') return answer('No working Persistent run to put to sleep.')
    const now = await $.clock.now()
    const asked = typeof e.minutes === 'number' && Number.isFinite(e.minutes) ? e.minutes : 5
    const minutes = clamp(asked, 1, MAX_SLEEP_MINUTES)
    const until = Math.min(now + minutes * MINUTE, current.deadline)
    await update($, runRef, patch({ status: 'sleeping', sleepUntil: until, sleepReason: str(e.waiting_for) }), { lasts: 'transcript' })
    return answer(
      `Sleeping until ${fmtClock(until)} (${fmtDuration(until - now)}). End your turn now. You will be woken automatically, or earlier if the user writes.`,
    )
  }).catch(($, e, next) =>
    next.called ? next(e) : answer(`Persistent tool failed: ${String((e as { tool?: string }).tool)}. Try again or ask the user to run /persistent status.`),
  )

  on('tool.run', { tool: 'mcp__persistent__wait_for_user' }, async ($, e) => {
    const current = (await read($, runRef)) ?? null
    if (!isLive(current)) return answer('No Persistent run is active.')
    const question = str(e.question)
    await update($, runRef, patch({ status: 'waiting-user', note: question.slice(0, 200) }), { lasts: 'transcript' })
    await $.ui.notify(question || 'Persistent 需要你回覆', { title: 'Persistent 等你回覆' }).catch(() => undefined)
    return answer(
      'Paused for the user. Ask the question plainly in your reply, then end your turn. The run resumes when they answer.',
    )
  }).catch(($, e, next) =>
    next.called ? next(e) : answer(`Persistent tool failed: ${String((e as { tool?: string }).tool)}. Try again or ask the user to run /persistent status.`),
  )

  on('tool.run', { tool: 'mcp__persistent__done' }, async ($, e) => {
    const current = (await read($, runRef)) ?? null
    if (!current || (current.status !== 'working' && current.status !== 'wrapping')) {
      return answer('No working Persistent run to complete.')
    }
    const evidence = str(e.evidence)
    if (!evidence) return answer('Rejected: give evidence for each completion criterion.', { isDone: false })

    if (current.verify) {
      const at = await $.clock.now()
      let isPassed = false
      let output = ''
      try {
        const ran = await $.process.run(['/bin/sh', '-c', current.verify], { timeoutMs: 600_000 })
        isPassed = ran.exitCode === 0
        output = `exit ${ran.exitCode}\n${ran.stdout}\n${ran.stderr}`
      } catch (err) {
        output = `verify command could not finish: ${err instanceof Error ? err.message : String(err)}`
      }
      const lastVerify = { isPassed, at, tail: tail(output.trim()) }
      await update($, runRef, patch({ lastVerify }), { lasts: 'transcript' })
      if (!isPassed) {
        return answer(
          `Rejected: the verify command failed, so the goal is not done. Keep working.\n$ ${current.verify}\n${lastVerify.tail}`,
          { isDone: false },
        )
      }
    }

    const now = await $.clock.now()
    await update($, runRef, patch({ status: 'done', note: str(e.summary).slice(0, 200) }), { lasts: 'transcript' })
    const text = `Persistent 完成：${current.goal}（${fmtDuration(now - current.startedAt)}，${current.rounds} 輪）`
    $.ui.toast(text)
    await $.ui.notify(text, { title: 'Persistent' }).catch(() => undefined)
    return answer(
      `Accepted${current.verify ? ' (verify command passed)' : ''}. Now write the final report to the user: what was done, the evidence, anything left, suggested next steps. Then end your turn.`,
      { isDone: true },
    )
  }).catch(($, e, next) =>
    next.called ? next(e) : answer(`Persistent tool failed: ${String((e as { tool?: string }).tool)}. Try again or ask the user to run /persistent status.`),
  )

  on('tool.run', { tool: 'mcp__persistent__status' }, async $ => {
    const now = await $.clock.now()
    return answer(statusText((await read($, runRef)) ?? null, now), { now })
  }).catch(($, e, next) =>
    next.called ? next(e) : answer(`Persistent tool failed: ${String((e as { tool?: string }).tool)}. Try again or ask the user to run /persistent status.`),
  )

  // ---------------------------------------------------------------- the loop

  on('classic.Stop', async ($, e, next) => {
    const base = await next(e)
    if (base.block) return base // another hook already sends the model back
    const run = (await read($, runRef)) ?? null
    if (!isLive(run)) return base
    const now = await $.clock.now()
    const waiting = (e.background_tasks?.length ?? 0) + (e.session_crons?.length ?? 0)
    const decision = decideStop(run, now, waiting)
    const after = decision.next
    if (after) await update($, runRef, () => after, { lasts: 'transcript' })
    if (after?.status === 'ended') {
      const text = `Persistent 結束：${after.note || run.goal}`
      $.ui.toast(text)
      await $.ui.notify(text, { title: 'Persistent' }).catch(() => undefined)
    }
    return decision.block ? { ...base, block: decision.block } : base
  }).catch(($, e, next) => next(e))

  // Esc or Ctrl+C pauses the run, so the person always has the brakes.
  on('session.stop', async ($, e, next) => {
    const run = (await read($, runRef)) ?? null
    if (run && (run.status === 'working' || run.status === 'sleeping' || run.status === 'wrapping')) {
      await update($, runRef, patch({ status: 'paused', note: '按了 Esc' }), { lasts: 'transcript' })
      $.ui.toast('Persistent 已暫停。直接回覆或 /persistent resume 會接著做。')
    }
    return next(e)
  })

  // The person writing while the run rests, waits or is paused picks it back up.
  on('prompt.submit', async ($, e, next) => {
    const kind = e.origin?.kind
    const isPerson =
      !e.command && !e.isMeta && (kind === undefined || kind === 'composer' || kind === 'bridge' || kind === 'sdk')
    if (!isPerson) return next(e)
    const run = (await read($, runRef)) ?? null
    if (!run || (run.status !== 'sleeping' && run.status !== 'waiting-user' && run.status !== 'paused')) return next(e)
    const now = await $.clock.now()
    if (now >= run.deadline) return next(e)
    const resumed = await update($, runRef, patch({ status: 'working', note: '', sleepUntil: 0 }), { lasts: 'transcript' })
    if (!resumed) return next(e)
    return next({
      ...e,
      context: [
        ...(e.context ?? []),
        `This message continues the Persistent run (${fmtDuration(resumed.deadline - now)} left). Fold the user's input into the plan, then keep going toward the goal: ${resumed.goal}`,
      ],
    })
  }).catch(($, e, next) => next(e))

  // ---------------------------------------------------------------- the band

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const run = (await read($, runRef)) ?? null
    if (!isLive(run) || e.props.hasSurvey) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    const width = Math.max(20, (e.props.bodyColumns ?? 80) - 2)
    let detail = `第 ${run.rounds} 輪 · 剩 ${fmtDuration(run.deadline - now)}`
    if (run.status === 'sleeping') detail = `睡到 ${fmtClock(run.sleepUntil)} · 等 ${run.sleepReason}`
    if (run.status === 'waiting-user') detail = `等你回覆：${run.note}`
    if (run.status === 'paused') detail = '直接回覆或 /persistent resume 接著做'
    const upNext = run.status === 'working' && run.upNext ? ` · 下一步：${run.upNext}` : ''
    const line = `∞ Persistent ${statusLabel(run.status)} · ${detail}${upNext}`
    return (
      <Box>
        <Text color={run.status === 'working' ? 'claude' : undefined} dimColor={run.status !== 'working'}>
          {line.length > width ? line.slice(0, width - 1) + '…' : line}
        </Text>
      </Box>
    )
  })
}
