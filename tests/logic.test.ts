import { expect, test } from 'claude-code/testing'

import { HOUR, decideStop, newRun, parseArgs, tokenize } from '../hooks/logic'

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
  const d = decideStop(base(), 10 * 60_000, 0)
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
  const late = decideStop(base(), 2 * HOUR + 1, 0)
  expect(late.block).toContain('收尾')
  expect(late.next?.status).toBe('wrapping')
  const end = decideStop(late.next, 2 * HOUR + 2, 0)
  expect(end.block).toBeNull()
  expect(end.next?.status).toBe('ended')
})

test('the round cap wraps up the run', async () => {
  const capped = { ...base(), rounds: 3 }
  const d = decideStop(capped, 60_000, 0)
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
