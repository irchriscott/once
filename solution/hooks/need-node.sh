#!/bin/sh
# once's hooks are Node scripts. Without Node they do nothing, quietly, so say so once at session start.
# Records in .claude/rules/once/ still load (Claude Code does that itself) and the once:keep skill still works.
if ! command -v node >/dev/null 2>&1; then
  echo "[once] Node.js was not found on PATH, so once's hooks are off: no lifespans, no guards, no secret check. Records in .claude/rules/once/ still load and the once:keep skill still works, but nothing files drafts from .once/: write a record straight to .claude/rules/once/<slug>.md instead. Tell the person once: install Node 18 or newer to switch the rest on. Until then, take extra care never to write a secret value into an instruction file."
fi
exit 0
