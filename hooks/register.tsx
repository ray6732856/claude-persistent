import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { PersistentRun } from '../types'
import {
  DEFAULT_HOURS,
  DEFAULT_MAX_ROUNDS,
  MAX_SLEEP_MINUTES,
  MINUTE,
  TEXT,
  clamp,
  decideStop,
  fmtClock,
  fmtDuration,
  helpText,
  isLive,
  kickoffMessage,
  newRun,
  parseArgs,
  resumeMessage,
  statusLabel,
  statusText,
  tail,
  toLang,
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

/** A tool's input schema: shared shape, property descriptions in the chosen language. */
function schema(props: Record<string, string>, types: Record<string, 'string' | 'number'>, required: string[]) {
  const properties: Record<string, { type: string; description: string }> = {}
  for (const key of Object.keys(types)) properties[key] = { type: types[key] ?? 'string', description: props[key] ?? '' }
  return { type: 'object' as const, properties, required }
}

export const register: Register = (on, options) => {
  // The interface language, from the plugin's `language` setting (default English).
  const lang = toLang(options?.language)
  const t = TEXT[lang]
  const dur = (ms: number) => fmtDuration(ms, lang)
  const failed = (e: unknown) => answer(t.toolFailed(String((e as { tool?: string }).tool)))

  // ---------------------------------------------------------------- session

  on('session.start', async ($, e, next) => {
    const started = await next(e)

    await $.command.register({
      name: 'persistent',
      description: t.commandDescription,
      argumentHint: t.commandArgumentHint,
    })

    await $.tool.register({
      name: 'start',
      title: t.tools.start.title,
      isDeferred: false,
      description: t.tools.start.description,
      inputSchema: schema(
        t.tools.start.props,
        { goal: 'string', criteria: 'string', verify_command: 'string', hours: 'number', max_rounds: 'number' },
        ['goal', 'criteria'],
      ),
    })

    await $.tool.register({
      name: 'checkpoint',
      title: t.tools.checkpoint.title,
      isDeferred: false,
      description: t.tools.checkpoint.description,
      inputSchema: schema(
        t.tools.checkpoint.props,
        { progress: 'string', up_next: 'string', criteria: 'string' },
        ['progress', 'up_next'],
      ),
    })

    await $.tool.register({
      name: 'sleep',
      title: t.tools.sleep.title,
      isDeferred: false,
      description: t.tools.sleep.description,
      inputSchema: schema(t.tools.sleep.props, { minutes: 'number', waiting_for: 'string' }, ['minutes', 'waiting_for']),
    })

    await $.tool.register({
      name: 'wait_for_user',
      title: t.tools.wait_for_user.title,
      isDeferred: false,
      description: t.tools.wait_for_user.description,
      inputSchema: schema(t.tools.wait_for_user.props, { question: 'string' }, ['question']),
    })

    await $.tool.register({
      name: 'done',
      title: t.tools.done.title,
      isDeferred: false,
      description: t.tools.done.description,
      inputSchema: schema(t.tools.done.props, { summary: 'string', evidence: 'string' }, ['summary', 'evidence']),
    })

    await $.tool.register({
      name: 'status',
      title: t.tools.status.title,
      isDeferred: false,
      description: t.tools.status.description,
      inputSchema: schema(t.tools.status.props, {}, []),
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
            await $.prompt.submit({ text: wakeMessage(woke, now, lang) })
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
    const parsed = parseArgs(e.args, lang)
    const now = await $.clock.now()
    const current = (await read($, runRef)) ?? null

    if (parsed.kind === 'help') return { text: helpText(lang) }
    if (parsed.kind === 'error') return { text: parsed.message }

    if (parsed.kind === 'sub') {
      if (parsed.sub === 'status') return { text: statusText(current, now, lang) }

      if (parsed.sub === 'stop') {
        if (!isLive(current)) return { text: t.noLiveRun }
        await update($, runRef, patch({ status: 'ended', note: t.noteStopped }), { lasts: 'transcript' })
        return {
          text: t.stopped(dur(now - current.startedAt), current.rounds),
          context: [t.stoppedContext],
        }
      }

      if (parsed.sub === 'pause') {
        if (!isLive(current)) return { text: t.noLiveRun }
        await update($, runRef, patch({ status: 'paused', note: t.notePaused }), { lasts: 'transcript' })
        return { text: t.paused }
      }

      // resume
      if (!current || current.status === 'done' || current.status === 'ended') {
        return { text: t.nothingToResume }
      }
      if (now >= current.deadline) return { text: t.budgetUsedUp }
      const resumed = await update($, runRef, patch({ status: 'working', note: '', sleepUntil: 0 }), { lasts: 'transcript' })
      if (resumed) {
        await $.prompt.submit({ text: resumeMessage(resumed, now, lang), asUser: true, consent: 'Typed /persistent resume' })
      }
      return { text: t.continuing }
    }

    // start
    if (isLive(current)) {
      return {
        text: t.alreadyRunning(statusLabel(current.status, lang), current.goal),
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
    await $.prompt.submit({ text: kickoffMessage(run, now, lang), asUser: true, consent: 'Typed /persistent' })
    return {
      text: t.started(dur(run.deadline - now), fmtClock(run.deadline)),
    }
  })

  // ---------------------------------------------------------------- tools

  on('tool.run', { tool: 'mcp__persistent__start' }, async ($, e) => {
    const now = await $.clock.now()
    const current = (await read($, runRef)) ?? null
    if (isLive(current)) {
      return answer(
        t.toolAlready(statusLabel(current.status, lang), current.goal),
        { isStarted: false },
      )
    }
    const goal = str(e.goal)
    const criteria = str(e.criteria)
    if (!goal || !criteria) return answer(t.toolNeedsGoal, { isStarted: false })
    const hours = typeof e.hours === 'number' && e.hours > 0 ? e.hours : DEFAULT_HOURS
    const maxRounds =
      typeof e.max_rounds === 'number' && e.max_rounds >= 1
        ? clamp(Math.floor(e.max_rounds), 1, 5000)
        : DEFAULT_MAX_ROUNDS
    const run = newRun({ id: crypto.randomUUID(), goal, criteria, verify: str(e.verify_command), hours, maxRounds, now })
    await update($, runRef, () => run, { lasts: 'transcript' })
    $.ui.toast(t.toolStartToast(dur(run.deadline - now)))
    return answer(kickoffMessage(run, now, lang), { isStarted: true, deadline: run.deadline })
  }).catch(($, e, next) =>
    next.called ? next(e) : failed(e),
  )

  on('tool.run', { tool: 'mcp__persistent__checkpoint' }, async ($, e) => {
    const current = (await read($, runRef)) ?? null
    if (!isLive(current)) return answer(t.noActiveRun)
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
    return answer(t.checkpointSaved(dur((saved?.deadline ?? now) - now)))
  }).catch(($, e, next) =>
    next.called ? next(e) : failed(e),
  )

  on('tool.run', { tool: 'mcp__persistent__sleep' }, async ($, e) => {
    const current = (await read($, runRef)) ?? null
    if (!current || current.status !== 'working') return answer(t.noRunToSleep)
    const now = await $.clock.now()
    const asked = typeof e.minutes === 'number' && Number.isFinite(e.minutes) ? e.minutes : 5
    const minutes = clamp(asked, 1, MAX_SLEEP_MINUTES)
    const until = Math.min(now + minutes * MINUTE, current.deadline)
    await update($, runRef, patch({ status: 'sleeping', sleepUntil: until, sleepReason: str(e.waiting_for) }), { lasts: 'transcript' })
    return answer(t.sleepingUntil(fmtClock(until), dur(until - now)))
  }).catch(($, e, next) =>
    next.called ? next(e) : failed(e),
  )

  on('tool.run', { tool: 'mcp__persistent__wait_for_user' }, async ($, e) => {
    const current = (await read($, runRef)) ?? null
    if (!isLive(current)) return answer(t.noActiveRun)
    const question = str(e.question)
    await update($, runRef, patch({ status: 'waiting-user', note: question.slice(0, 200) }), { lasts: 'transcript' })
    await $.ui.notify(question || t.waitNotifyFallback, { title: t.waitNotifyTitle }).catch(() => undefined)
    return answer(t.waitAnswer)
  }).catch(($, e, next) =>
    next.called ? next(e) : failed(e),
  )

  on('tool.run', { tool: 'mcp__persistent__done' }, async ($, e) => {
    const current = (await read($, runRef)) ?? null
    if (!current || (current.status !== 'working' && current.status !== 'wrapping')) {
      return answer(t.noRunToComplete)
    }
    const evidence = str(e.evidence)
    if (!evidence) return answer(t.needEvidence, { isDone: false })

    if (current.verify) {
      const at = await $.clock.now()
      let isPassed = false
      let output = ''
      try {
        const ran = await $.process.run(['/bin/sh', '-c', current.verify], { timeoutMs: 600_000 })
        isPassed = ran.exitCode === 0
        output = `exit ${ran.exitCode}\n${ran.stdout}\n${ran.stderr}`
      } catch (err) {
        output = t.verifyCouldNotFinish(err instanceof Error ? err.message : String(err))
      }
      const lastVerify = { isPassed, at, tail: tail(output.trim()) }
      await update($, runRef, patch({ lastVerify }), { lasts: 'transcript' })
      if (!isPassed) {
        return answer(t.verifyRejected(current.verify, lastVerify.tail), { isDone: false })
      }
    }

    const now = await $.clock.now()
    await update($, runRef, patch({ status: 'done', note: str(e.summary).slice(0, 200) }), { lasts: 'transcript' })
    const text = t.doneToast(current.goal, dur(now - current.startedAt), current.rounds)
    $.ui.toast(text)
    await $.ui.notify(text, { title: 'Persistent' }).catch(() => undefined)
    return answer(t.accepted(!!current.verify), { isDone: true })
  }).catch(($, e, next) =>
    next.called ? next(e) : failed(e),
  )

  on('tool.run', { tool: 'mcp__persistent__status' }, async $ => {
    const now = await $.clock.now()
    return answer(statusText((await read($, runRef)) ?? null, now, lang), { now })
  }).catch(($, e, next) =>
    next.called ? next(e) : failed(e),
  )

  // ---------------------------------------------------------------- the loop

  on('classic.Stop', async ($, e, next) => {
    const base = await next(e)
    if (base.block) return base // another hook already sends the model back
    const run = (await read($, runRef)) ?? null
    if (!isLive(run)) return base
    const now = await $.clock.now()
    const waiting = (e.background_tasks?.length ?? 0) + (e.session_crons?.length ?? 0)
    const decision = decideStop(run, now, waiting, lang)
    const after = decision.next
    if (after) await update($, runRef, () => after, { lasts: 'transcript' })
    if (after?.status === 'ended') {
      const text = t.endedToast(after.note || run.goal)
      $.ui.toast(text)
      await $.ui.notify(text, { title: 'Persistent' }).catch(() => undefined)
    }
    return decision.block ? { ...base, block: decision.block } : base
  }).catch(($, e, next) => next(e))

  // Esc or Ctrl+C pauses the run, so the person always has the brakes.
  on('session.stop', async ($, e, next) => {
    const run = (await read($, runRef)) ?? null
    if (run && (run.status === 'working' || run.status === 'sleeping' || run.status === 'wrapping')) {
      await update($, runRef, patch({ status: 'paused', note: t.noteEsc }), { lasts: 'transcript' })
      $.ui.toast(t.escToast)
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
        t.resumedContext(dur(resumed.deadline - now), resumed.goal),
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
    let detail = t.bandRound(run.rounds, dur(run.deadline - now))
    if (run.status === 'sleeping') detail = t.bandSleeping(fmtClock(run.sleepUntil), run.sleepReason)
    if (run.status === 'waiting-user') detail = t.bandWaiting(run.note)
    if (run.status === 'paused') detail = t.bandPaused
    const upNext = run.status === 'working' && run.upNext ? t.bandNext(run.upNext) : ''
    const line = `∞ Persistent ${statusLabel(run.status, lang)} · ${detail}${upNext}`
    return (
      <Box>
        <Text color={run.status === 'working' ? 'claude' : undefined} dimColor={run.status !== 'working'}>
          {line.length > width ? line.slice(0, width - 1) + '…' : line}
        </Text>
      </Box>
    )
  })
}
