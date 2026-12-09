---
name: keep
description: Use when the person states a decision, rule, preference or correction about this project, even in passing while you work on something else ("let's stick with X", "don't touch Y until Z", "we always…", "I told you…"); when they say a rule was broken again, or that a condition is now met; or when a failed command or a mistake shows how the project really works. Keeps it as one short record with who said it, when and why, stored where it comes back at the right moment and nowhere else.
---

# Keep it once

The person should never have to say it twice. When something is worth keeping, write **one short record**, then tell them in one line what you kept.

## 1. Is it worth keeping?

Keep it if it should change what a later session does: a decision, a rule, a preference, a correction, an instruction with an end date, or how the project really works (learned from a failure).

Do not keep what only matters for the task in hand, or what the code and git history already say.

**Never keep a secret.** No key, token, password or `.env` value, ever. Record where it lives ("the Stripe key is in `.env` as `STRIPE_KEY`"), never its value.

## 2. How a record is written

Write the record with the Write tool to **`.once/<slug>.md`**, where `<slug>` is the subject in kebab-case (`package-manager`, `pricing-page-freeze`). One file per subject.

That file is a draft. once checks it, files it under `.claude/` and removes the draft; you are told where it went. So:

- Do not create folders first, and do not use the shell for any of this.
- **Never write under `.claude/` yourself.** Claude Code asks the person about every write there.
- **To change a record**, read it, then write its whole new text to `.once/<same-slug>.md`. It replaces the old one.
- **To end a record** (the person says its condition is met, or it no longer applies), write `.once/<same-slug>.md` holding one line: `retire: <reason>`.

If session start said Node.js is missing, nothing files drafts: write the record straight to `.claude/rules/once/<slug>.md` instead.

## 3. Is it already written somewhere?

Look in `CLAUDE.md`, `.claude/rules/` and `.claude/once/` before you write (Read, Glob and Grep; no shell needed).

- The subject is already a record: **change that record** (see above). Never add a second one that contradicts or repeats the first.
- The subject is a line in `CLAUDE.md`: replace it in `CLAUDE.md`, still as one line, with the reason and who said it in brackets at the end: `- Use date-fns for dates (not moment: too heavy. Dana, 2026-12-08).`

## 4. When should it come back?

You don't choose a folder. What you put in the frontmatter decides when the record comes back:

| It applies… | Give it | Brought back by |
|---|---|---|
| to certain files or folders | `paths:` | Claude Code, when a matching file is read or edited |
| to a kind of task, or the moment before a command | `when:` | once, at that moment only |
| everywhere, every session | neither | Claude Code, every session |

Pick the narrowest one that is still true. Every-session records cost attention in every session: keep them rare and to two lines. Use `paths:` or `when:`, never both.

## 5. The record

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

- **First paragraph:** the rule as an instruction, in one or two sentences.
- **`Why:`** the reason, in the person's terms. If they gave none and it is not obvious, ask.
- **`Said by <name> on <YYYY-MM-DD>.`** Who told you, and today's date. Both are in the once note at the start of the session. For something learned from a failure write `Learned on <YYYY-MM-DD>.` and put what failed in `Why:`.
- Twelve lines of body at most. Leave out every frontmatter key you don't need. Put globs that start with `*` in quotes.

### `until:` when it ends

Anything temporary must say when it ends. once checks this by itself and retires the record.

| Write | It ends when |
|---|---|
| `until: date 2026-12-20` | that day arrives |
| `until: branch-merged redesign` | that branch is merged |
| `until: file-gone src/legacy/cart.js` | the file (or glob) no longer exists |
| `until: file-exists docs/v2-launch.md` | the file (or glob) exists |
| `until: file-lacks package.json moment` | the file no longer contains that text |
| `until: file-has package.json vitest` | the file contains that text |
| `until: tag-exists v2.0.0` | that git tag exists |
| `until: manual the client signs off` | a person says so (once cannot check it) |

### `when:` its moment

```yaml
when:
  - prompt migration, schema change
  - run npm test
```

`prompt` lists words or phrases; the record comes up when the person's message mentions one. `run` is the start of a command; the record comes up just before that command runs.

### `guard:` what breaks it

```yaml
guard:
  - edit src/generated/**
  - run npm install
strength: block
```

| Write | The rule is broken by |
|---|---|
| `- edit src/generated/**` | changing a file that matches the glob |
| `- run npm install` | running a command that starts like this |
| `- add src/** console.log(` | writing that text into a file that matches the glob |

For "always do X before Y", guard Y and name X in `after:`. Y is then allowed once X has run successfully since the last change to the code:

```yaml
guard:
  - run git commit
after: npm run lint
```

For "only change Y after X was changed" (two files that have to stay in step), guard Y and name X in `after: edit`:

```yaml
guard:
  - edit src/api/client.ts
after: edit api/schema.json refunds
```

Y is then allowed once X has been changed: in this conversation, in the uncommitted work, or in a commit newer than Y's last one. The text after the glob is optional. With it, only a change on a line that mentions that text counts (`refunds` above); several texts, separated by commas, are all needed. Such a rule stays for good, so it needs no `until:`.

Add a guard whenever breaking the rule is an action that can be checked.

With a guard, once stops the action once as a reminder. If the rule is broken anyway, the next attempt is blocked. Write `strength: block` yourself when the person says a rule was broken **again**: don't restate the rule, block it.

A rule about a command gets `when: run <command>` next to its guard, so it comes up at that command instead of loading in every session.

If the rule is already a line in `CLAUDE.md`, move it: keep it as a record with the guard and take the line out of `CLAUDE.md`, so it is written in one place only.

## 6. After a failure

When a command failed and you found what works, keep how the project really works, tied to the command that failed:

```markdown
---
when:
  - run npm test
  - prompt run the tests, test suite
---
Run the tests with `pnpm test --run`. `npm test` fails here.

Why: this is a pnpm workspace, and `npm test` cannot resolve the workspace packages.
Learned on 2026-12-08.
```

Keep the working way and the reason, not the error output.

## 7. Tell the person

One line: what you kept and when it ends. For example: "Kept: pricing page frozen until `redesign` is merged."

If once refuses a draft, it says exactly what to fix. Fix that and write it again.
