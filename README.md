# claude-persistent

**Persistent mode for Claude Code.** Give Claude one goal and a time budget. It keeps working across many turns, sleeps while it waits on CI or a deploy, wakes itself up, and stops only when an independent check says the goal is actually done.

Inspired by the Persistent mode that shipped in OpenAI Codex with GPT-6.3 Astra (December 2026), rebuilt as a Claude Code mod with one thing Codex does not have: **a verify gate the model cannot talk its way past.**

```
/persistent --hours 4 --verify "npm test" fix every failing test
```

```
∞ Persistent working · round 7 · 3h 12m left · next: fix the date parser edge case
```

## Why

Agents give up early. They write "should be fixed now", end the turn, and leave you to find out it is not. Persistent mode flips the default:

| | Normal turn | Persistent mode |
|---|---|---|
| Model tries to stop | Turn ends | Sent back with the goal, time left, last checkpoint and the last failure |
| Waiting on CI / deploy | Polls, or you come back later | `sleep` for N minutes, no tokens spent, wakes itself |
| "Done!" | Taken at its word | Your verify command runs. Non-zero exit sends it back to work |
| Needs a decision only you can make | Guesses, or stalls | `wait_for_user`: asks one question, notifies you, resumes when you reply |
| Long run hits compaction | Loses the thread | Checkpoints live with the transcript and are re-sent every round |
| You want to stop it | Esc | Esc pauses. Reply to steer, `/persistent stop` to end |

## Install

Requires a Claude Code build with function-hook mods (tested on Claude Code 2.1.345).

At the prompt of a terminal session:

```
/plugin install persistent --marketplace ray6732856/claude-persistent
```

From a shell:

```bash
claude plugin install persistent --marketplace ray6732856/claude-persistent
```

In the desktop app: click **+** next to the prompt box, **Plugins**, **Add marketplace** with `ray6732856/claude-persistent`, then **Add plugin**.

## Use

```
/persistent [--hours N] [--verify "cmd"] [--criteria "..."] [--max-rounds N] <goal>
/persistent status | pause | resume | stop | help
```

| Option | Default | |
|---|---|---|
| `--hours` | 8 (max 24) | Wall-clock budget. When it runs out Claude gets one wrap-up round to write a report, then stops. |
| `--verify` | none | Shell command run in the session folder when Claude calls `done`. Exit 0 means done. |
| `--criteria` | Claude writes them | What "done" means, in words. |
| `--max-rounds` | 300 | Hard cap on how many times Claude is sent back. |

You can also just ask: *"use persistent mode to get the build green, verify with `npm run build`"*. Claude calls the `start` tool itself, but only when you ask for it in your own words.

### Language

The interface is in English by default. Set the `language` option to `zh-TW` for Traditional Chinese. It switches everything the mod says: the messages Claude gets each round, the tool descriptions, `/persistent help`, `/persistent status`, toasts and the band above the prompt.

| Value | Language |
|---|---|
| `en` (default) | English |
| `zh-TW` | Traditional Chinese (繁體中文) |

Any of these works:

- **When installing**, the install screen asks for the plugin's options.
- **In a session**, open `/config` and pick a value on the `persistent` › Language row. The mod reloads with the new language.
- **From a shell**:

  ```bash
  echo '{"language":"zh-TW"}' | claude plugin configure persistent@claude-persistent --values-stdin
  ```

  `claude plugin configure persistent@claude-persistent` with no input shows the current value.

A run already in progress keeps the notes it already wrote (such as why it paused) in the language it wrote them in. Everything after the switch uses the new language.

### Good goals

Bounded and checkable. "Make `npm test` pass", "get p95 latency under 200 ms on `bench.sh`", "migrate every call site off `oldApi` and keep the build green". Persistent mode is a poor fit for open-ended product decisions: give an agent unlimited time and no finish line, and it keeps polishing.

## How it works

```
/persistent <goal>
      │
      ▼
 ┌──────────┐  tries to stop   ┌─────────────────────────────┐
 │ working  │ ───────────────▶ │ Stop hook: time left?       │
 │          │ ◀─────────────── │ rounds left? → send it back │
 └──────────┘   next round     └─────────────────────────────┘
   │   │   │
   │   │   └─ sleep(N min) ──▶ sleeping ── alarm / you write ──▶ working
   │   └───── wait_for_user ─▶ waiting ─── you reply ─────────▶ working
   └───────── done ──▶ verify command ── fail ──▶ back to work
                                      └─ pass ──▶ final report ──▶ done
```

The mod registers six tools Claude uses during a run:

| Tool | What it does |
|---|---|
| `start` | Begin a run (goal, criteria, verify command, budget) |
| `checkpoint` | Save progress and the next step. Survives compaction and resume |
| `sleep` | Rest 1 to 720 minutes waiting on something external |
| `wait_for_user` | Pause for a decision, approval or credential only you can give |
| `done` | Claim completion with evidence. Runs the verify command |
| `status` | Read the clock and the run state |

Under the hood it is a single Claude Code hooks module (`hooks/register.tsx`):

- `classic.Stop` sends the model back with a fresh briefing each round.
- A session-long `$.clock.every` ticker wakes sleeping runs, so a sleep survives mod reloads.
- Run state is kept with `lasts: "transcript"`, so it rides along through compaction, resume and fork.
- `session.stop` (Esc) pauses. `prompt.submit` resumes a paused, sleeping or waiting run when you write.
- An `AbovePrompt` band shows status on the terminal and the desktop app.

## Safety

- Persistent mode never widens permissions. Your permission mode, sandbox and deny rules apply as usual.
- Esc always pauses. `/persistent stop` always ends.
- Hard limits: the time budget (max 24 h) and the round cap.
- Background tasks and scheduled wakeups are respected: if something will wake the session anyway, a stop does not cost a round.
- It costs more tokens than a normal turn. Every round is a model call. Set a budget you are comfortable with.

## Honest limits

Codex's Persistent mode is partly a model feature: GPT-6.3 Astra is trained to plan against a 24-hour deadline inside a single turn. This mod is a harness. It keeps Claude going round after round and verifies the result, but each round thinks at the session's normal effort. In practice that covers most "keep going until it is green" work, and the verify gate makes the result easier to trust.

## Develop

```bash
claude plugin validate .
claude plugin test .
```

`hooks/logic.ts` is pure (parsing, the stop decision, the messages). `hooks/i18n.ts` holds every string in both languages. `register(on, options)` reads `options.language` once and passes it down. `tests/` covers the stop and wrap-up rules plus a full flow, run once in each language: start, sent back, checkpoint, sleep and wake on a mocked clock, verify fail, verify pass, Esc pause, resume on reply, deadline wrap-up. `tests/acceptance-english.test.ts` was written before the English interface existed and is pinned by `tests/acceptance-english.sha256`.

## 中文說明

Claude Code 版的 Persistent 模式。給一個目標和時間預算，Claude 會一直做下去：想停會被叫回，等 CI 時自己睡、自己醒，需要你決定時會停下來問，喊完成時系統會自己跑驗收指令，沒過就退回去繼續做。

```
/persistent --hours 4 --verify "npm test" 把失敗的測試全部修好
```

按 Esc 暫停，直接回覆會接著做，`/persistent stop` 結束。

介面預設是英文。要用繁體中文，把 `language` 設成 `zh-TW`：安裝時的選項畫面、session 裡的 `/config`，或在終端機執行

```bash
echo '{"language":"zh-TW"}' | claude plugin configure persistent@claude-persistent --values-stdin
```

切換後，給模型的提示、工具說明、`/persistent help`、狀態和提示框上方的狀態列都會變成中文。

## License

MIT
