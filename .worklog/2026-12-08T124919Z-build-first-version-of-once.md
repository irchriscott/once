# Built the first version of the plugin, named `once`

- **Their words:**

  > Yes, start building

- **What I did:**
  - I wrote the plugin in `solution/`, in Node with no dependencies: a library (`lib/`) for the record store, the secret check, lifespans (`until:`), guards, the stale-reference scan and state; one entry point for all hooks (`hooks/once.mjs`) wired to six events in `hooks/hooks.json`; three skills (`keep`, `tidy`, `why`); and a read-only `once` command (`bin/once`).
  - I wrote 30 tests in `solution/tests/once.test.mjs`. Each one runs the real hook entry point with JSON on stdin against a throwaway git project. The first run had 2 failures out of 26: one was a real gap (two records on the same subject with different wording were not caught), which I fixed by asking Claude once before a similar record is kept; the other was a wrong expectation in my test. A later run failed completely because I declared a variable twice; I fixed that. All 30 pass now, on Windows.
  - After the first pass I added two guard kinds that were not in the brainstorm: `add <glob> <text>` (forbidden text such as `console.log`) and `after:` ("always run X before Y").
  - I renamed the plugin to `once` in both manifests and set the owner and author to the git user name. I replaced `README.md` with the plugin's own README. The install commands in it still say `<owner>/<repo>`, because there is no public repo yet.
  - I added `.github/workflows/test.yml` to run the tests on Linux, macOS and Windows, and `solution/.gitattributes` to keep Unix line endings. Neither has run: nothing is pushed.
  - I ran `claude plugin validate` (passes) and `./check` (no FAIL; one WARN, that the work log is not committed).
  - I tried to run the plugin in a live headless Claude session on a scratch project in a temp folder. It did not run: the `claude` command line on this machine answered "Not logged in". So no real Claude session has used the plugin yet.
  - I tried to get a Linux run of the tests. WSL's Ubuntu disk is missing and Docker is not running, so the plugin has only been run on Windows.
  - One of my shell commands for building the scratch project was stopped by a built-in safety check, because its syntax could not be verified. It deleted nothing. I built the scratch project with a small script instead.
  - I did not commit anything.

- **Files changed:**
  - `README.md`
  - `.claude-plugin/marketplace.json`
  - `.github/workflows/test.yml`
  - `solution/.claude-plugin/plugin.json`
  - `solution/.gitattributes`
  - `solution/bin/once`
  - `solution/hooks/hooks.json`, `solution/hooks/once.mjs`, `solution/hooks/need-node.sh`
  - `solution/lib/util.mjs`, `secrets.mjs`, `probes.mjs`, `records.mjs`, `guards.mjs`, `state.mjs`, `signals.mjs`, `stale.mjs`, `events.mjs`, `cli.mjs`
  - `solution/skills/keep/SKILL.md`, `solution/skills/tidy/SKILL.md`, `solution/skills/why/SKILL.md`
  - `solution/tests/once.test.mjs`

- **Where it stands:** not finished. The code is written and its tests pass, but it has never run inside a real Claude session or on macOS or Linux, and nothing is committed. Waiting for them to sign in to the `claude` command line so the live trial can run, and to say whether to commit. The demo video and the public repo are still to do. The deadline is Wed 9 Dec, 09:00 CET.
