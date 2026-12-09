# once

**Say it once.** A Claude Code plugin that gives Claude a project memory: it keeps what was agreed and why, brings it back only where it belongs, ends it when its time is up, and blocks a rule that keeps being broken.

My entry for the Proxify "Never say it twice" challenge. The plugin is in [`solution/`](solution/).

## The idea

Every memory is one small record with four properties:

| Property | Question it answers | Example |
|---|---|---|
| **where** | In which folder, task or moment does it apply? | `paths: src/pricing/**` |
| **why** | What is the reason, who said it, and when? | `Why: the redesign rewrites this page.` `Said by Dana on 2026-12-08.` |
| **until** | When does it stop being true? | `until: branch-merged redesign` |
| **strength** | What happens when it is broken? | reminder first, then a block |

The split of work is strict. **Hooks decide when** something happens. **Claude decides what** is worth keeping, and writes it as a short draft with its normal edit tools, so you see every record like any other edit. **Code enforces it**: lifespans, guards and the secret check are plain Node, with no model call and no network call anywhere.

## Install

```
/plugin marketplace add irchriscott/once
/plugin install once@never-say-it-twice
```

or in one step: `/plugin install once --marketplace irchriscott/once`.

To try it without installing, from a clone of this repo: `./try-plugin ~/some-project`.

**Needs Node.js 18 or newer on your `PATH`.** The hooks are Node scripts with no dependencies, so there is nothing to `npm install`. Without Node the hooks switch themselves off and say so at session start; records in `.claude/rules/once/` still load, because Claude Code loads those itself.

## What it does

| The job | How once does it |
|---|---|
| **Remember what was agreed, and why** | When a message sounds like a decision ("from now on…", "leave X alone until…"), a hook nudges Claude to keep it with the `once:keep` skill. A record is refused unless it has the rule, a `Why:` line and `Said by <who> on <date>`. If Claude finishes the turn without keeping it, a Stop hook asks once more. |
| **Know when a rule stops applying** | A record can carry `until:` (a date, a branch merged, a file gone, a tag, text in a file). once checks it at session start, at every prompt and before a guarded action, and retires the record when it is met. It also scans the instruction files for paths and npm scripts that no longer exist, and uses git's rename history to say where they went. |
| **Apply a rule only where it belongs** | Folder rules become native path-scoped rule files, loaded by Claude Code only when a matching file is touched. Rules for a kind of task or a moment (`when: prompt migration` or `when: run npm test`) stay out of context until that prompt or command arrives. |
| **Learn from what went wrong** | A hook notes every failed shell command. When a different command for the same task then works, or the same command passes after a missing step ran (the database was started, packages were installed), Claude is asked to keep how the project really works, tied to the command that failed. Next session, that lesson is handed over just before the failing command would run again. |
| **Keep the instructions clean** | One record per subject: a second record that says the same is refused, and a similar one is questioned. After a record is kept, once points at older lines on the same subject in `CLAUDE.md` so Claude replaces them instead of leaving both. `/once:tidy` and `once check` report duplicates, stale lines and `CLAUDE.md` files over 200 lines. |
| **Stop a rule being broken again** | A record can carry a `guard:`: files that must not be edited, commands that must not be run, text that must not be added, a command that has to run first ("lint before you commit"), or another file that has to be changed first ("only edit the receipt after the rates file was changed"), for files that must stay in step. The first attempt is stopped once with the rule and its reason. If the rule is broken anyway, the next attempt is blocked, in this session and every later one, until a person lifts it. |

**Never keep a secret.** Every write to `CLAUDE.md`, `.claude/rules/`, `.claude/once/` or `.once/` is checked before it lands: known key and token formats, passwords written out in words, long random strings, and the exact values in the project's `.env` files (a short value, such as a password that is also an ordinary word, counts when it stands as a word of its own). A match is refused, and the refusal names the kind of secret without repeating it. At the end of every turn the store is swept again, and anything secret-looking that got in another way is replaced with `[redacted]`.

## What it writes, and where

Everything is plain text inside your project. Nothing is written anywhere else except short-lived session notes in the system temp folder.

| Path | What it is | Who writes it | Commit it? |
|---|---|---|---|
| `.once/<slug>.md` | A draft: a new or changed record on its way in. once checks it, files it in one of the two folders below and removes the draft straight away, so this folder is normally not there. | Claude, with its normal edit tools. | No (it is gone before you could) |
| `.claude/rules/once/<slug>.md` | Records that Claude Code loads itself: in every session, or only for the files in `paths:`. | once, from Claude's draft. | Yes |
| `.claude/once/<slug>.md` | Records that once brings up at their moment (`when:`). Never loaded into context otherwise. | once, from Claude's draft. | Yes |
| `.claude/once/retired.log` | One line per rule that ended: the date, the rule, the reason it ended, who said it. Never loaded into context. | once, when a rule's end condition is met. | Yes |
| `.claude/once/.local/state.json` | Notes for this machine: how often each guarded rule was broken, the commit a record was written at (short hash), and the names of commands that failed in more than one session. Command arguments are never stored. | once | No |
| `.claude/once/.gitignore` | Ignores `.local/`. | once, the first time it writes state. | Yes |
| `CLAUDE.md`, other `.claude/rules/` files | once never writes these itself. When a line is outdated, stale or duplicated, Claude proposes the edit and you accept it. | Claude | Yes |
| `<temp folder>/once-plugin/…` | Per-conversation notes (which reminders were already given, the short names of failed commands). Deleted after two days. | once | Not in the project |

**Why the draft?** Claude Code asks for your approval on every write under `.claude/`, whatever mode you are in, and refuses those writes outright when it runs without a person (`claude -p`). So Claude never writes there. It writes the record to `.once/`, which is an ordinary edit, and the hook moves it into place. In the default mode you still see and accept each record; with edits auto-accepted, or with nobody at the keyboard, the memory keeps working.

once changes files by itself in exactly four cases: it files a draft into its home (or retires the record, when the draft says `retire: <reason>`), it deletes a record whose end condition is met (and logs it), it sets `strength: block` on a guarded rule that was broken twice, and it replaces secret-looking text in its own store with `[redacted]`.

## A record

```markdown
---
paths:
  - "src/pricing/**"
until: branch-merged redesign
guard:
  - edit src/pricing/**
---
Leave the pricing page alone until the redesign branch is merged.

Why: the redesign rewrites this page, so edits made now would be lost.
Said by Dana on 2026-12-08.
```

| Key | Values |
|---|---|
| `paths:` | Globs. The record loads when a matching file is read or edited. Filed in `.claude/rules/once/`. |
| `when:` | `prompt word, a phrase` (the message mentions one) or `run command` (just before a command that starts like this). Filed in `.claude/once/`. Not together with `paths:`. |
| `until:` | `date 2026-12-20` · `branch-merged <branch>` · `file-gone <path>` · `file-exists <path>` · `file-has <file> <text>` · `file-lacks <file> <text>` · `tag-exists <tag>` · `manual <condition>` |
| `guard:` | The action that breaks the rule: `edit <glob>` (changing a matching file), `run <command>` (a command that starts like this) or `add <glob> <text>` (writing that text into a matching file). |
| `after:` | With a guard, for "always do X before Y". A command: the guarded action is allowed once it has run successfully since the last change to the code (`guard: run git commit` with `after: npm run lint`). Or `edit <glob>`, for two files that must stay in step: the guarded action is allowed once that file has been changed (`guard: edit src/checkout/receipt.js` with `after: edit src/checkout/rates.js`). Add text after the glob when only a part of the file counts: `after: edit src/checkout/rates.js VAT_RATE` needs a changed line that mentions `VAT_RATE`; several texts, separated by commas, are all needed. Several `after:` lines are alternatives. |
| `strength:` | `remind` (the default: one reminder, one counted breach, then a block) or `block`. |

A record with neither `paths:` nor `when:` loads in every session, so the skill keeps those rare and short. Which folder a record lands in follows from these keys; nobody has to choose it.

## Using it

You mostly don't. Work as usual, and say things once.

| Command | What it does |
|---|---|
| `/once:keep` | Keep something now. Claude also uses this skill on its own. |
| `/once:why <subject>` | Why is that a rule? Who said it, when, and is it still in force? Also finds retired rules. |
| `/once:tidy` | Audit `CLAUDE.md`, `.claude/rules/` and the records: stale, duplicated, contradicting or too long. Proposes the edits. |
| `once list`, `once check`, `once why <word>` | The same facts as plain text in the shell. Read-only. The plugin puts `once` on the `PATH` of Claude's shell. |

To lift a rule, ask Claude to change or retire its record, or delete the file yourself. It is only a markdown file.

## The hooks

| Event | What once does |
|---|---|
| `SessionStart` | Retires records whose end condition is met. Reports instruction lines that went stale. Tells Claude that the memory is on, what is kept, today's date and who is at the keyboard (`git config user.name`, or the system account name when git has none). |
| `UserPromptSubmit` | Brings up records kept for this kind of task. Nudges Claude when the message may hold a decision, a correction, or the end of a rule, and lists existing lines on the same subject. |
| `PreToolUse` (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Bash`) | Refuses secrets in instruction files. Checks a draft before it is written: the rule, the reason, who and when, and no second record on the same subject. Reminds or blocks on guarded rules. Hands over a lesson just before the command it is about. |
| `PostToolUse` (same tools) | Files a draft from `.once/` into its home and removes the draft. After a record is kept: points at older lines it may contradict. After a command works where another failed, or the same command passes once a missing step has run: offers to keep the lesson. After files move: reports instructions that still point at the old place. |
| `PostToolUseFailure` (`Bash`) | Notes the failed command by its short name (`npm test`, never its arguments). |
| `Stop` | Sweeps the store for secrets. Files any draft still waiting. Asks once, never in a loop, if a decision was stated and nothing was kept, or if code moved and an instruction still points at the old place. |

Every hook fails open: if once itself breaks, your work is not held up.

## Network calls and model calls

None. once makes no network request and starts no model call of its own. The only programs it runs are `git` (read-only commands: `log`, `diff`, `status`, `rev-parse`, `merge-base`, `ls-files`, `config user.name`) and Node itself. All the reasoning happens in your own Claude session.

It reads the project's `.env` files for one purpose: to refuse any text that contains one of their values. Those values are compared in memory and never written, printed or sent anywhere.

## Limits

- **Guards match patterns, not intent.** A guard on `edit src/pricing/**` also catches shell commands that write there (`sed -i`, `>`, `rm`, `cp` into it, `bash -c "…"`), and lets through commands that only read, stage or test those files (`cat`, `git add`, `eslint` without `--fix`, `npm test`). A determined script could still get past it. It is a locked door, not a sandbox.
- **`branch-merged` sees a merge, a fast-forward and a squash merge** (every file the branch changed is the same on the default branch). It cannot see a squash merge once the branch is deleted and the commit message does not name it. Say "the redesign is merged" and Claude retires the rule.
- **"Only after that file was changed" is about changed lines, not meaning.** With `after: edit <glob>`, a file counts as changed when it was edited in this conversation, has uncommitted changes, or was changed in a commit newer than the last commit of the guarded file. With a text, a changed line has to contain that text; once cannot tell whether the change was the right one. Outside a git project only edits made in the current conversation count.
- **Stale detection is about paths and npm scripts**, not renamed functions.
- **Capture depends on Claude's judgement.** The hooks make sure it is asked at the right moments; they do not decide what is worth keeping.
- **The secret check is pattern-based.** It errs on the side of refusing, and Claude then rewrites the line to name where the secret lives.
- **Tested live on Windows and macOS, not on Linux.** The test suite passes on Windows and on macOS (Node 25). On macOS it was also run in real Claude Code sessions (version 2.1.335, `claude -p`, the same flags as `./try-plugin`) on a small storefront project: keeping a decision said in passing, refusing the forbidden edit in a new session, one reminder and then a block, retiring the rule when its branch was merged, holding back a file until the right line of the file it depends on was changed, and not storing a secret. On Windows it was run in real Claude Code sessions (version 2.1.210, `claude -p`, the same flags as `./try-plugin`) on a scratch project: keeping a decision said in passing, refusing the forbidden edit in a new session, one reminder and then a block, retiring the rule when its branch was merged, keeping a lesson about a failing command, refusing a secret, and noticing a renamed file. A GitHub Actions workflow (`.github/workflows/test.yml`) can run the test suite on Linux, macOS and Windows when started by hand, but it has not completed a run yet, so the plugin is untested on Linux.

## Development

```
node --test solution/tests/once.test.mjs
```

The tests run every hook the way Claude Code does, with JSON on stdin, against a throwaway git project: one group of tests per job, plus the secret checks. `./check` validates the repo before hand-in.

```
solution/
  .claude-plugin/plugin.json   the manifest
  hooks/hooks.json             which events run what
  hooks/once.mjs               entry point for every hook
  lib/events.mjs               what happens at each event (start reading here)
  lib/records.mjs              the record format, validation, filing drafts, retiring
  lib/probes.mjs               lifespans: checking `until:`
  lib/guards.mjs               matching tool calls against guards and lessons
  lib/stale.mjs                stale paths, duplicates, related lines
  lib/secrets.mjs              the secret check
  lib/signals.mjs              the phrases that trigger a nudge
  lib/state.mjs                session and machine notes
  lib/cli.mjs, bin/once        the `once` command
  skills/keep, tidy, why       what Claude reads when it keeps, tidies or explains
  tests/                       node --test
```
