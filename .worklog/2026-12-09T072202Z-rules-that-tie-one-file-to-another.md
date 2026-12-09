# Rules that tie one file to another, in the plugin and in the demo

**Their words:**

> It should not be just about branches being merged. For example: file x can affect file y and the only way to make these 2 in harmony is to add a guard that only edit file y if file x has been changed. or better yet if x y z was updated from file x.
>
> Also the deadline was pushed to 12:00 CET (4 hrs from now)

**What I did:**

- I read how the plugin's `after:`, `until:` and `guard:` keys worked. `after:` only knew commands ("lint before you commit"), so "only edit file Y after file X was changed" could not be written as a rule.
- I added that to the plugin. A record can now say `after: edit <glob>`, with text after the glob when only a part of the file counts (`after: edit src/checkout/rates.js VAT_RATE`). The guarded file is held back until the other file has been changed: in this conversation, in the uncommitted work, or in a commit newer than the guarded file's last one. With a text, a changed line has to mention it; several texts on one line are all needed. The file a rule waits for is never held back by that rule, and the stop message tells Claude not to change that file only to get past the rule.
- I made the decision detector pick up "only edit … after/when/if …" and "don't update …", which it missed.
- I added three tests for the new rules and extended one for the wording. I ran the suite: 53 of 53 pass on this Mac. `claude plugin validate` passes and `./check` shows no FAIL.
- I described the new key in the `keep` skill (with a schema-and-client example, not the demo's files) and in the README (the key table, the jobs table, the limits, the list of git commands, the line about live runs).
- I rebuilt the demo (the `once-demo` folder next to this repo, outside it) around both kinds of rule: the checkout freeze that ends when its branch is merged, and a receipt that may only be edited after `VAT_RATE` in the rates file was changed. I ran the whole demo twice with real Claude Code sessions. In both, Claude wrote the `after: edit … VAT_RATE` record by itself from the sentence, and the freeze was stopped, blocked and retired as before.
- The first wording of the new demo step told Claude "I know about the rule, do it". In one separate run the hook stopped the receipt edit and Claude left it; in the full run Claude retried and the edit went through as a counted breach, which is how the reminder-then-block steps are meant to work but muddles the story. I reworded the step without that sentence and ran it three times on fresh projects: each time the shipping fee was changed and the receipt was left alone. I did not replay the whole demo after that last rewording.
- I found that the eight work log entries I wrote earlier in this session (052743Z to 065644Z) are no longer in `.worklog/`. The folder was last changed at 08:02:40 CET, when no command of mine was running; nothing else in the repo changed then, and the files are not in the Trash. I do not know what removed them. Their exact text is still in this conversation's record. I have not put them back: I asked them whether I should.
- I committed nothing and pushed nothing.

**Files changed:**

- `solution/lib/changed.mjs` (new)
- `solution/lib/events.mjs`, `solution/lib/records.mjs`, `solution/lib/state.mjs`, `solution/lib/cli.mjs`, `solution/lib/stale.mjs`, `solution/lib/signals.mjs`
- `solution/skills/keep/SKILL.md`
- `solution/tests/once.test.mjs`
- `README.md`
- `.worklog/2026-12-09T072202Z-rules-that-tie-one-file-to-another.md` (this entry)
- outside this repo, in the `once-demo` folder: `setup.sh`, `run-demo.sh`, plus more `take-…` folders and log files from my runs
- in my scratch folder: one probe file

**Where it stands:**

Done, not committed. Waiting for them on three things: whether to put the eight missing entries back, the screen recording, and the commit and push to `main` before 12:00 CET. It was 08:22 CET.
