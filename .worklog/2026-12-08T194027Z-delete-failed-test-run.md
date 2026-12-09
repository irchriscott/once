# Delete the failed test run

**Their words:**

> Yes, delete it

**What I did:**

- This was their answer to my question whether to delete the failed test run from the first push, so the red cross goes from commit `715bcd8`.
- I listed the runs on their repo first: there was one, the failed run for `715bcd8` whose jobs GitHub never started.
- I deleted that run with `gh run delete`. I checked afterwards: the repo has no runs left and commit `715bcd8` has no checks on it. Git history is untouched.
- I changed no code.

**Files changed:**

none (this entry only; it is not committed yet, because they have not asked me to commit or push this turn)

**Where it stands:**

Done for this request. Still open and waiting for them: the plugin has not run on Linux or macOS, nor in a real Claude Code session (the `claude` command on this machine is not signed in); the demo video is not recorded; nothing is submitted in the hackathons app.
