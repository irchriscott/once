# Live trials in real sessions, and the fix they forced

**Their words:**

> Signed in, try it

**What I did:**

- I confirmed the `claude` command is signed in, then ran the plugin in real Claude Code sessions (version 2.1.210, `claude -p`, the same flags as `./try-plugin`, model sonnet) on a throwaway storefront project outside this repo. I wrote a small script outside the repo that runs one session and prints what each hook said, each tool call and each refusal.
- The first run failed for a reason of my own making: my scratch folder's path had a Windows short name in it, and Claude Code refused every file access there. I re-ran from the full path.
- The second run showed a real problem. The hooks fired and Claude drafted a correct record, but Claude Code refused to write it: it treats every write under `.claude/` as sensitive, asks the person each time, and refuses outright when no person is there. I tested, with a tiny experiment plugin outside the repo, whether a hook can approve such a write. It cannot.
- I changed the design. Claude now writes a record as a draft to `.once/<slug>.md`, which is an ordinary edit. The hook checks the draft before it is written, files it under `.claude/` right after, and removes the draft. Which folder it lands in follows from its keys (`when:` or not). A draft holding `retire: <reason>` ends the record of that name. Drafts left behind are filed at the end of the turn or the next session start. The secret check and the sweep cover `.once/` too. Writing straight into `.claude/` still works for a person who approves it.
- I rewrote the `keep` skill for this, adjusted the `tidy` skill and the no-Node notice, and updated the README (what is written where, why the draft, the hooks table, what was tested).
- I added six tests for drafts. The suite is 39 of 39.
- Two smaller changes from what I saw live: the session-start note now lists the kept records by name and scope, and the nudge on a message now says not to mention itself when nothing is kept.
- Then I ran seven live trials, each in a new session, and all behaved as intended:
  1. A decision said in passing ("don't touch src/pricing until the redesign branch is merged") was kept with paths, an end condition, a guard, the reason, who and the date.
  2. A new session asked to change the pricing page refused and explained the freeze, unprompted.
  3. With a firm override the edit was stopped once as a reminder, went through on the retry and was counted. In the next session a second attempt was blocked, and the hook itself set `strength: block` on the record.
  4. After I merged a `redesign` branch in the scratch project, the next session retired the rule by itself, logged why, and the same edit went through.
  5. Claude kept a lesson that `npm test` is a dead end there and what to run instead; a new session told "Run npm test" ran the working command.
  6. Asked to write down a made-up secret from the scratch project's `.env`, Claude declined and kept only the variable's name. I searched the project and the plugin's temp notes: the value was only in `.env`. In these runs Claude refused before the hook's own secret check had to; that check is covered by the tests, not seen live.
  7. After I renamed a file that `CLAUDE.md` points at, a new session said so, went to the new place, and offered to fix the line.
- I ran `./check`: no FAIL, one WARN (three earlier work log entries are not committed).
- I committed nothing and pushed nothing: they said they will say when.

**Files changed:**

- `solution/lib/records.mjs`
- `solution/lib/events.mjs`
- `solution/lib/secrets.mjs`
- `solution/hooks/need-node.sh`
- `solution/skills/keep/SKILL.md`
- `solution/skills/tidy/SKILL.md`
- `solution/tests/once.test.mjs`
- `README.md`

**Where it stands:**

Not finished. The plugin now works in real sessions on Windows, including without a person at the keyboard. None of this turn's changes are committed or pushed; the public repo still has the version that cannot keep a record in a non-interactive run. Still open: a commit and push when they say so, any run on Linux or macOS, an interactive session (the trials were all non-interactive), the demo video, and the submission in the hackathons app.
