# Commit and push to their own repo

**Their words:**

> commit and push to the new repo

**What I did:**

- Before committing I listed every file that would go in, ran the tests (33 of 33 pass) and ran `./check` (no FAIL; one WARN, that the work log was not committed yet).
- I committed everything so far as one commit on `main`, `715bcd8` "Add once: a project memory plugin for Claude Code": the plugin in `solution/`, the README, the marketplace file, the test workflow and the five work log entries. I marked `solution/bin/once` as executable in git. I stayed on `main` because the brief scores the main branch and the new repo was empty.
- I pushed `main` to `https://github.com/irchriscott/once` with a normal push. The two starter commits went with it; I did not squash, rebase or force anything. I confirmed afterwards that the remote `main` is at `715bcd8` and that the repo is public.
- The push started the test workflow. I waited for it: all six jobs are marked failed, but none of them ran. GitHub's message on each job is "The job was not started because your account is locked due to a billing issue." So the tests have still not run on Linux or macOS. I cannot fix that; it is on their GitHub account.
- The README said the workflow "runs the same tests on Linux, macOS and Windows". That is not true yet, so I changed the line to say it is set up but has not completed a run.
- After writing this entry I commit it together with that README line, marked so it does not start the workflow again, and push. The result of that last step is not in this entry.

**Files changed:**

- `README.md`
- `.git/index` and the new commit (everything listed above went from uncommitted to committed)

**Where it stands:**

Not finished. The work is committed and public on their repo. Still open: the test workflow cannot run until the billing lock on their GitHub account is cleared (or the workflow is switched off); the plugin has not run in a real Claude Code session because the `claude` command on this machine is not signed in; the demo video is not recorded; nothing is submitted in the hackathons app. Waiting for them on all four.
