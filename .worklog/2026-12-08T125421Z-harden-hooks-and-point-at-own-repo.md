# Harden the hooks against odd input, point the repo at their own

**Their words:**

> Not yet

> Please change the repository to be this one:
>
> https://github.com/irchriscott/once

**What I did:**

- "Not yet" was their answer to my question whether to commit the first version. I committed nothing.
- I added two tests to `solution/tests/once.test.mjs`: one feeds every hook empty, non-JSON and odd input in a folder that is not a git project and checks that nothing crashes, nothing is blocked and no file is written; one puts a malformed, an empty and a Windows-line-ending record in the store and checks the hooks still work.
- The first of those failed: with debugging on, the hook entry point wrote an error for input that was not JSON. I changed `solution/hooks/once.mjs` so input that is not a JSON object counts as no input. I ran the suite: 32 of 32 pass.
- I pointed the git remote `origin` at `https://github.com/irchriscott/once.git` (it was the organisers' starter repo). I looked at the new repo with `git ls-remote`: it answered and has no branches yet. I did not push.
- I put `irchriscott/once` into the two install lines of `README.md`, and added `homepage` and `repository` to `solution/.claude-plugin/plugin.json`.
- I ran `claude plugin validate` on both manifests (both pass) and `./check` (no FAIL, one WARN: the work log is not committed).

**Files changed:**

- `solution/hooks/once.mjs`
- `solution/tests/once.test.mjs`
- `README.md`
- `solution/.claude-plugin/plugin.json`
- `.git/config` (the `origin` URL; not a tracked file)

**Where it stands:**

Not finished. Nothing is committed and nothing is pushed: they said not yet, and the new repo is still empty. The plugin has still not run in a real Claude Code session, because the `claude` command on this machine is not signed in; and it has not run on macOS or Linux. Waiting for them on: the go-ahead to commit and push, signing in so I can try it live, and the demo video.
