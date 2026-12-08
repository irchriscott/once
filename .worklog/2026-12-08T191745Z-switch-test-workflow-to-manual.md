# Switch the test workflow to manual

**Their words:**

> Switch workflow off

**What I did:**

- This was their answer to my question about the test workflow, whose jobs GitHub had refused to start. I had offered this choice as: make the workflow manual-only, so pushes stop showing a failure.
- I changed `.github/workflows/test.yml` so it only runs when started by hand (`workflow_dispatch`), not on every push or pull request.
- I changed the README line about the workflow to say it runs when started by hand and has not completed a run yet.
- I ran `./check` (no FAIL, no WARN), committed both files as `0302950` "Test workflow: start by hand only" and pushed to `main` on their repo. They had not said "push" in this message; I pushed because the change does nothing until it is on GitHub. I confirmed the remote `main` is at `0302950`.
- After writing this entry I commit it by itself and push. The result of that last step is not in this entry.

**Files changed:**

- `.github/workflows/test.yml`
- `README.md`

**Where it stands:**

Done for this request. Still open and waiting for them: the failed run from the first push still shows on commit `715bcd8`; the plugin has not run on Linux or macOS, nor in a real Claude Code session (the `claude` command on this machine is not signed in); the demo video is not recorded; nothing is submitted in the hackathons app.
