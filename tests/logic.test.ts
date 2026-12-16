import { expect, test } from 'claude-code/testing'

import { HOUR, LANGS, TEXT, decideStop, fmtDuration, helpText, newRun, parseArgs, statusText, tokenize, toLang } from '../hooks/logic'

const base = () =>
  newRun({ id: 'r1', goal: '修好測試', criteria: 'npm test 全過', verify: 'npm test', hours: 2, maxRounds: 3, now: 0 })

test('tokenize keeps quoted parts together', async () => {
  expect(tokenize('--verify "npm test" 修好 \'a b\'')).toEqual(['--verify', 'npm test', '修好', 'a b'])
})

test('parseArgs reads options and the goal', async () => {
  const p = parseArgs('--hours 4 --verify "npm run build" --criteria "build 過" 把 build 修好')
  expect(p).toEqual({ kind: 'start', goal: '把 build 修好', hours: 4, verify: 'npm run build', criteria: 'build 過', maxRounds: 300 })
  expect(parseArgs('')).toEqual({ kind: 'sub', sub: 'status' })
  expect(parseArgs('stop')).toEqual({ kind: 'sub', sub: 'stop' })
  expect(parseArgs('stop the server crashing')).toEqual({ kind: 'start', goal: 'stop the server crashing', hours: 8, verify: '', criteria: '', maxRounds: 300 })
  expect(parseArgs('--hours 99 x').kind === 'start' && (parseArgs('--hours 99 x') as { hours: number }).hours).toBe(24)
  expect(parseArgs('--hours').kind).toBe('error')
  expect(parseArgs('--hours 3').kind).toBe('error')
})

test('a working run is sent back and counts a round', async () => {
  const d = decideStop(base(), 10 * 60_000, 0, 'zh-TW')
  expect(d.block).toContain('第 1 輪')
  expect(d.block).toContain('目標：修好測試')
  expect(d.next?.rounds).toBe(1)
  expect(d.next?.status).toBe('working')
})

test('background work lets the turn end without spending a round', async () => {
  const d = decideStop(base(), 60_000, 1)
  expect(d.block).toBeNull()
  expect(d.next).toBeNull()
})

test('the deadline turns into one wrap-up round, then the run ends', async () => {
  const late = decideStop(base(), 2 * HOUR + 1, 0, 'zh-TW')
  expect(late.block).toContain('收尾')
  expect(late.next?.status).toBe('wrapping')
  const end = decideStop(late.next, 2 * HOUR + 2, 0)
  expect(end.block).toBeNull()
  expect(end.next?.status).toBe('ended')
})

test('the round cap wraps up the run', async () => {
  const capped = { ...base(), rounds: 3 }
  const d = decideStop(capped, 60_000, 0, 'zh-TW')
  expect(d.next?.status).toBe('wrapping')
  expect(d.block).toContain('3 輪上限')
})

test('sleeping, paused, waiting and finished runs never block', async () => {
  for (const status of ['sleeping', 'paused', 'waiting-user', 'done', 'ended'] as const) {
    const d = decideStop({ ...base(), status }, 60_000, 0)
    expect(d.block).toBeNull()
  }
  expect(decideStop(null, 0, 0).block).toBeNull()
})

const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/

test('the language option: en by default, zh-TW on request, anything else is English', async () => {
  expect(toLang(undefined)).toBe('en')
  expect(toLang('zh-TW')).toBe('zh-TW')
  expect(toLang('fr')).toBe('en')
  expect(LANGS).toEqual(['en', 'zh-TW'])
})

test('English messages: round, wrap-up and round cap, with no CJK text of their own', async () => {
  const run = newRun({ id: 'r1', goal: 'fix the tests', criteria: 'npm test passes', verify: 'npm test', hours: 2, maxRounds: 3, now: 0 })
  const d = decideStop(run, 10 * 60_000, 0)
  expect(d.block).toContain('[Persistent round 1 · 10m in · 1h 50m left]')
  expect(d.block).toContain('Goal: fix the tests')
  expect(CJK.test(d.block ?? '')).toBe(false)
  const late = decideStop(run, 2 * HOUR + 1, 0, 'en')
  expect(late.block).toContain('wrap-up: time budget used up')
  expect(late.next?.note).toBe('time budget used up')
  expect(decideStop({ ...run, rounds: 3 }, 60_000, 0).block).toContain('3-round limit')
  expect(fmtDuration(90 * 60_000)).toBe('1h 30m')
  expect(fmtDuration(90 * 60_000, 'zh-TW')).toBe('1 小時 30 分')
  expect(parseArgs('--hours').kind === 'error' && CJK.test((parseArgs('--hours') as { message: string }).message)).toBe(false)
})

test('every text exists in both languages, and only zh-TW uses CJK', async () => {
  const run = { ...newRun({ id: 'r', goal: 'g', criteria: 'c', verify: 'v', hours: 1, maxRounds: 5, now: 0 }), status: 'sleeping' as const }
  for (const lang of LANGS) {
    const t = TEXT[lang]
    const samples = [
      helpText(lang),
      statusText(null, 0, lang),
      statusText({ ...run, progress: 'p', upNext: 'n', lastVerify: { isPassed: false, at: 0, tail: 'x' } }, 0, lang),
      t.commandDescription,
      t.commandArgumentHint,
      t.rules,
      ...Object.values(t.statusLabel),
      ...Object.values(t.tools).flatMap(x => [x.title, x.description, ...Object.values(x.props)]),
      t.bandPaused,
      t.escToast,
    ]
    for (const text of samples) {
      expect(text.length > 0).toBe(true)
      if (lang === 'en') expect(CJK.test(text)).toBe(false)
    }
    // Ray's style rule for the Chinese UI
    if (lang === 'zh-TW') for (const text of samples) expect(/；|——|一鍵/.test(text)).toBe(false)
  }
})
