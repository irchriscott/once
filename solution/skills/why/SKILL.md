---
name: why
description: Use when the person asks why a rule exists, who decided something and when, whether a rule still applies, what once has kept for this project, or what happened to a rule that is gone.
---

# Why is that a rule?

Answer from what is written, not from memory.

1. Run `once why <word>` in the shell with the subject they asked about (for example `once why pricing`). It prints every kept record that mentions it, with the rule, the reason, who said it and when, and when it ends. It also prints matching lines from the retired log, with the reason each rule ended.
2. For an overview of everything kept, run `once list`.
3. If the `once` command is not found, read the files directly: `.claude/rules/once/*.md`, `.claude/once/*.md`, and `.claude/once/retired.log` for rules that have ended.

Then answer in a sentence or two: the rule, why, who said it and when, and whether it is still in force. If nothing is written about it, say so plainly and do not guess. If the person then tells you the reason, keep it with the once:keep skill.
