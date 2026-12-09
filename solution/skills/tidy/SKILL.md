---
name: tidy
description: Use when the person asks to clean up, shorten, deduplicate, audit or review the project's instructions (CLAUDE.md, .claude/rules, once records), or when once reports stale lines, duplicate lines or an over-long CLAUDE.md.
---

# Tidy the instructions

Goal: every instruction is true, written once, in the place where it will be seen at the right moment. Short files get followed; long ones don't.

## 1. Get the facts

Run `once check` in the shell. It lists, without guessing: rules whose end condition is met, lines that point at code that moved (with where it went), lines written twice, `CLAUDE.md` files over 200 lines, and records that need fixing.

If the `once` command is not found, read `CLAUDE.md`, every file in `.claude/rules/` and every file in `.claude/once/` yourself and look for the same things.

Then read the flagged files in full. A tool can find a moved path; only reading finds two lines that contradict each other.

## 2. Decide, line by line

| What you find | What to do |
|---|---|
| A line that points at a path or script that moved | Fix the path in place. |
| Two lines that say the same | Keep the better one, where it belongs. Delete the other. |
| Two lines that contradict | Ask the person which is true if the newer one is not obvious. Keep one. |
| A rule about certain files, sitting in `CLAUDE.md` | Move it into a record with `paths:` and delete the line. See the once:keep skill for the format. |
| A temporary remark that became permanent | Give it an `until:`, or delete it if its time has passed. |
| Something the code, a linter or a config file already says | Delete it. |
| A line that would cause no mistake if it were gone | Delete it. |

Never move a line to a new place and leave the old one behind.

Lines in `CLAUDE.md` you edit in place. Records under `.claude/` you never edit directly: to add, change or end one, write `.once/<slug>.md` as the once:keep skill describes, and once files it.

## 3. Propose, then edit

Show the person the list of changes first, grouped by file, one line each with the reason. Then make the edits they agree to: the smallest edit that does it, one file at a time. Do not rewrite a file to change a line.

Finish with the before and after line counts.
