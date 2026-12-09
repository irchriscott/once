// What once does at each moment of a Claude Code session.
//
//   session-start  retire rules whose time is up, report instructions gone stale, say what is kept
//   prompt         bring up records kept for this kind of task; nudge when a message may hold a decision
//   pre-tool       keep secrets out of instruction files, check new records, remind or block on guarded rules,
//                  bring up a lesson just before the command it is about
//   post-tool      file a draft from .once/ into its home; point at older lines it may contradict;
//                  notice a fix after a failure
//   tool-failed    note the failed command (by its short name only)
//   stop           one last check before Claude finishes its turn
//
// The hooks decide when; Claude decides what to keep; this code enforces it. No network, no model calls.
import os from 'node:os';
import path from 'node:path';
import { projectRoot, readText, today, git, toPosix, escapeRe, matchPath, hasWildcard } from './util.mjs';
import { loadRecords, parseRecord, parseDraft, fileDrafts, draftSlug, validateRecord, similarRecord, recordHome, isInstructionPath, retireRecord, setStrength, describeRecord, RULES_DIR, ONCE_DIR, DRAFT_DIR } from './records.mjs';
import { scan, kinds, sweepStore } from './secrets.mjs';
import { endedReason, snapshotBaseline } from './probes.mjs';
import { callTargets, guardHits, lessonHits, afterHits, commandSignature, commandHash, sameTask, readsOnly, runsFirstInLine, shellWrites } from './guards.mjs';
import { marksOf, markOf, changedFirst, describeAfterEdit } from './changed.mjs';
import { findStale, findDuplicates, overBudget, relatedLines, CLAUDE_MD_BUDGET } from './stale.mjs';
import { readSignals } from './signals.mjs';
import { loadSession, saveSession, pruneSessions, loadProject, saveProject, newTurn } from './state.mjs';

export async function handle(event, input = {}, env = process.env) {
  const root = projectRoot(input, env);
  const ctx = { root, env, sid: input.session_id, cwd: input.cwd ? path.resolve(input.cwd) : root };
  switch (event) {
    case 'session-start':
      return sessionStart(input, ctx);
    case 'prompt':
      return prompt(input, ctx);
    case 'pre-tool':
      return preTool(input, ctx);
    case 'post-tool':
      return postTool(input, ctx);
    case 'tool-failed':
      return toolFailed(input, ctx);
    case 'stop':
      return stop(input, ctx);
    default:
      return null;
  }
}

const context = (event, text) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });
const deny = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
const short = (text, max = 80) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Retire every record whose end condition is met. Returns the ones still in force and the ones just retired. */
function retireEnded(ctx, records) {
  const project = loadProject(ctx.root);
  const live = [];
  const retired = [];
  for (const rec of records) {
    const reason = rec.until.length ? endedReason(ctx.root, rec, project, ctx.env) : null;
    if (!reason) {
      live.push(rec);
      continue;
    }
    retireRecord(ctx.root, rec, reason, ctx.env);
    delete project.strikes[rec.slug];
    delete project.baselines[rec.slug];
    retired.push({ rec, reason });
  }
  if (retired.length) saveProject(ctx.root, project);
  return { live, retired };
}

/** How Claude changes the store. Writes under .claude/ need the person's approval every time, so it never writes there. */
const HOW = `To add, change or retire a record, write \`${DRAFT_DIR}/<slug>.md\` (the format is in the once:keep skill). once checks it and files it under .claude/ for you. Never write under .claude/ yourself.`;

/** File the drafts waiting in .once/ and say what happened to each. */
function fileWaiting(ctx, session) {
  const result = fileDrafts(ctx.root, ctx.env);
  const notes = [];
  const notices = [];
  if (!result.kept.length && !result.retired.length && !result.problems.length) return { notes, notices, waiting: [] };
  const project = loadProject(ctx.root);
  for (const k of result.kept) {
    session.turn.wrote = true;
    if (!session.turn.kept.includes(k.file)) session.turn.kept.push(k.file);
    if (!project.baselines[k.rec.slug]) project.baselines[k.rec.slug] = snapshotBaseline(ctx.root);
    notices.push(`kept: ${k.file}`);
    const lines = [`[once] ${k.isNew ? 'Kept' : 'Updated'}: ${k.file}. Your draft ${k.draft} was filed there and is gone, which is how it should be. Tell the person in one line what is kept.`];
    const related = relatedLines(ctx.root, k.rec.rule, { exclude: k.file });
    if (related.length) {
      lines.push(
        `Check these older lines against it. If one now contradicts or repeats it, fix that line in this turn (replace or remove it; never leave both):\n${related.map((r) => `- ${r.file}:${r.line}: ${r.text}`).join('\n')}`,
      );
    }
    notes.push(lines.join('\n'));
  }
  for (const r of result.retired) {
    session.turn.wrote = true;
    delete project.strikes[r.rec.slug];
    delete project.baselines[r.rec.slug];
    notices.push(`retired "${short(r.rec.rule, 60)}" (${short(r.reason, 60)})`);
    notes.push(`[once] Retired: "${r.rec.rule}" (was ${r.rec.file}). It no longer applies, and ${r.draft} is gone. Tell the person in one line.`);
  }
  for (const p of result.problems) {
    notes.push(`[once] ${p.draft} ${p.gone ? 'did nothing and was removed' : 'is not kept yet'}:\n- ${p.problems.join('\n- ')}${p.gone ? '' : '\nFix the draft and write it again.'}`);
  }
  saveProject(ctx.root, project);
  return { notes, notices, waiting: result.problems.filter((p) => !p.gone) };
}

const retiredNote = ({ rec, reason }) =>
  `Retired just now, because ${reason}: "${rec.rule}" (was ${rec.file}). It no longer applies. Tell the person in one line.`;

function staleNote(items) {
  return items
    .slice(0, 8)
    .map((s) => (s.file === 'CLAUDE.md' || !recordHome(s.file) ? `- ${s.file}:${s.line} says ${s.note}.` : `- ${s.file}: ${s.note}.`))
    .join('\n');
}

/** Who is at the keyboard when git has no name for them. */
function systemUser() {
  try {
    return os.userInfo().username || '';
  } catch {
    return '';
  }
}

// ── session-start ────────────────────────────────────────────────────────────

function sessionStart(input, ctx) {
  pruneSessions(ctx.root, ctx.env);
  const session = loadSession(ctx.root, ctx.sid, ctx.env);
  const leftover = fileWaiting(ctx, session); // a draft from a session that ended before it was filed
  const { live, retired } = retireEnded(ctx, loadRecords(ctx.root));
  const stale = findStale(ctx.root, live);
  if (input.source !== 'resume' && input.source !== 'compact') {
    session.surfaced = {};
    session.reminded = {};
    session.failures = [];
    session.checked = {};
    session.flagged = {};
    session.done = {};
    session.lastEdit = 0;
  } else if (input.source === 'compact') {
    session.surfaced = {}; // what was brought up before may have been summarised away: bring it up again at its moment
  }
  session.staleKnown = stale.map((s) => s.key);
  saveSession(ctx.root, ctx.sid, session, ctx.env);

  const who = git(ctx.root, ['config', 'user.name']).out || systemUser();
  const lines = [
    `[once] Project memory is on. Today is ${today(ctx.env)}${who ? `, and the person at the keyboard is ${who}` : ''}.`,
    'When the person states a decision, rule, preference or correction about this project (even in passing), or a failure shows how the project really works, keep it with the once:keep skill: one short record per subject, with why, who and when. Give anything temporary an `until:`. If a line on the same subject already exists (CLAUDE.md, .claude/rules, .claude/once), replace it; never add a second one. Never write a secret value.',
    HOW,
  ];
  lines.push(...leftover.notes);
  const loaded = live.filter((r) => r.home === 'rules');
  const hooked = live.filter((r) => r.home === 'once');
  if (loaded.length) {
    const names = loaded.map((r) => (r.paths.length ? `${r.slug} (for ${r.paths.join(', ')})` : r.slug));
    lines.push(`Kept in ${RULES_DIR}/: ${names.join('; ')}. Claude Code loads these itself, always or when a matching file is touched.`);
  }
  if (hooked.length) {
    lines.push(`Kept in ${ONCE_DIR}/ and brought up only at their moment: ${hooked.map((r) => r.slug).join(', ')}.`);
  }

  const notices = [...leftover.notices];
  for (const r of retired) {
    lines.push(`[once] ${retiredNote(r)}`);
    notices.push(`retired "${short(r.rec.rule, 60)}" (${r.reason})`);
  }
  if (stale.length) {
    lines.push(
      `[once] These instructions went stale because the code moved. Tell the person in your next reply and offer the fix (one small edit each):\n${staleNote(stale)}`,
    );
    notices.push(`${stale.length} stale instruction${stale.length > 1 ? 's' : ''}`);
  }
  const tidy = [];
  for (const b of overBudget(ctx.root)) tidy.push(`- ${b.file} is ${b.lines} lines (aim for under ${CLAUDE_MD_BUDGET}).`);
  for (const d of findDuplicates(ctx.root).slice(0, 3)) tidy.push(`- The same line is in ${d.a} and ${d.b}: "${short(d.text, 70)}"`);
  if (tidy.length) lines.push(`[once] The instruction files could be cleaner. Mention it once and offer the once:tidy skill:\n${tidy.join('\n')}`);

  const out = context('SessionStart', lines.join('\n'));
  if (notices.length) out.systemMessage = `once: ${notices.join(' · ')}`;
  return out;
}

// ── prompt ───────────────────────────────────────────────────────────────────

const mentions = (lower, word) => new RegExp(`(^|[^a-z0-9])${escapeRe(word)}s?([^a-z0-9]|$)`).test(lower);

function prompt(input, ctx) {
  const text = String(input.prompt || '');
  const session = loadSession(ctx.root, ctx.sid, ctx.env);
  session.turn = newTurn();
  const { live, retired } = retireEnded(ctx, loadRecords(ctx.root));
  const out = retired.map((r) => `[once] ${retiredNote(r)}`);

  const lower = text.toLowerCase();
  for (const rec of live) {
    if (rec.home !== 'once' || session.surfaced[rec.slug]) continue;
    if (!rec.when.some((w) => w.kind === 'prompt' && w.words.some((word) => mentions(lower, word)))) continue;
    session.surfaced[rec.slug] = true;
    out.push(`[once] Kept for this kind of task (${rec.file}):\n${describeRecord(rec)}`);
  }

  const signal = readSignals(text);
  if (signal.any) {
    session.turn.signal = signal.strong ? 'strong' : 'weak';
    const nudge = [
      '[once] This message may hold something to keep. If it states a decision, rule, preference or correction that should outlive this task, keep it with the once:keep skill before you finish; if it only matters for this task, keep nothing and do not mention this note.',
    ];
    const related = relatedLines(ctx.root, text, { limit: 3 });
    if (related.length) {
      nudge.push(`Existing lines on a similar subject (if the message changes one, replace that line, don't add another):\n${related.map((r) => `- ${r.file}:${r.line}: ${r.text}`).join('\n')}`);
    }
    if (signal.correction) {
      nudge.push('If a written rule was just broken again, do not restate it: give it a `guard:` with `strength: block`, so once blocks the action next time.');
    }
    if (signal.ended && live.some((r) => r.until.length)) {
      nudge.push(`If this means the end condition of a kept rule is met, retire that record: write ${DRAFT_DIR}/<slug>.md holding the one line 'retire: <reason>', and say so. Rules with an end: ${live.filter((r) => r.until.length).map((r) => r.slug).join(', ')}.`);
    }
    out.push(nudge.join('\n'));
  }

  saveSession(ctx.root, ctx.sid, session, ctx.env);
  return out.length ? context('UserPromptSubmit', out.join('\n\n')) : null;
}

// ── pre-tool ─────────────────────────────────────────────────────────────────

/** A shell command that names an instruction file or the store. */
const STORE_IN_COMMAND = /CLAUDE(\.local)?\.md|\.claude\/(rules|once)|(^|[\s"'=/])\.once\//;

function secretMessage(where, findings) {
  return [
    `once: not written. The text for ${where} contains ${kinds(findings).join(' and ')}.`,
    'Instruction files are kept between sessions, so a secret must never go into them.',
    'Write where the secret lives instead (the name of the environment variable, the vault entry), never its value, and try again.',
  ].join('\n');
}

/** For "do X before Y" rules: what has to happen first (a command has run, or another file has been changed). */
function runFirst(rec) {
  const ran = rec.after.length ? `\`${rec.after.join('` or `')}\` has run successfully since the last change to the code` : null;
  const files = rec.afterEdit.filter((c) => !c.error).map(describeAfterEdit);
  if (!files.length) return ran ? `It is allowed once ${ran}. Run that first, then try again.` : null;
  return [
    `It is allowed once ${[ran, ...files].filter(Boolean).join(', or once ')}.`,
    'If this task really calls for that change, make it first and then try again. Never change that file only to get past this: otherwise leave this one as it is, and tell the person why.',
  ].join(' ');
}

/** For "only after that file was changed" rules: is this call the change the rule waits for, or has that change been made? */
function fileFirst(rec, call, session, ctx) {
  const conds = rec.afterEdit.filter((c) => !c.error);
  // The file a rule waits for is never held back by that rule, and it may be changed on the same command line.
  if (call.kind === 'edit' && conds.some((c) => matchPath(c.pattern, call.file))) return true;
  if (call.kind === 'run' && conds.some((c) => !c.texts.length && shellWrites(call.command, c.pattern, ctx))) return true;
  const guarded = rec.guard.find((g) => !g.error && g.kind === 'edit' && !hasWildcard(g.pattern));
  const target = call.kind === 'edit' ? call.file : guarded ? guarded.pattern : null;
  return changedFirst(ctx.root, rec, { marks: session.changed[rec.slug] || [], target });
}

const blockMessage = (rec, why) =>
  [
    `once: blocked. ${why}`,
    describeRecord(rec),
    runFirst(rec) ||
      `Do not work around it with another tool or a shell command. Tell the person what is blocked and why; only they can lift it, by asking you to change or retire ${rec.file}.`,
  ].join('\n');

const remindMessage = (rec) =>
  [
    'once: a kept rule covers this, so this attempt is stopped once as a reminder.',
    describeRecord(rec),
    runFirst(rec) ||
      'If the person has clearly asked for exactly this, in this conversation, try again and it will go through; that counts as breaking the rule, and the next time it is blocked. Otherwise leave it, and tell the person why.',
  ].join('\n');

const lessonMessage = (rec) =>
  [
    'once: before you run this, here is what was learned the last time it went wrong.',
    describeRecord(rec),
    'If it applies, change the command. If it does not, run the same command again and it will go through.',
  ].join('\n');

function preTool(input, ctx) {
  const call = callTargets(input, ctx);
  if (!call) return null;

  // 1. Nothing secret goes into a file that is kept between sessions.
  if (call.kind === 'edit' && call.file && isInstructionPath(call.file)) {
    const fresh = scan(call.newText, ctx.root, ctx.env).filter((f) => !call.before.includes(f.match));
    if (fresh.length) return deny(secretMessage(call.file, fresh));

    // 2. A new or changed record has to be complete, well-formed and not a duplicate.
    //    A draft in .once/ is checked as the record it will become.
    const home = recordHome(call.file);
    const drafted = draftSlug(call.file);
    const draft = drafted && call.resultText != null ? parseDraft(call.resultText, drafted) : null;
    if (draft && draft.retire != null) {
      const names = loadRecords(ctx.root).map((r) => r.slug);
      if (!names.includes(drafted)) return deny(`once: there is no record named \`${drafted}\` to retire. The records are: ${names.join(', ') || 'none'}.`);
      if (!draft.retire) return deny('once: say why it ends: `retire: <reason>`.');
      return null;
    }
    if ((home || draft) && call.resultText != null) {
      const all = loadRecords(ctx.root);
      const others = draft ? all.filter((r) => r.slug !== drafted) : all.filter((r) => r.file !== call.file);
      const rec = draft ? draft.record : parseRecord(call.resultText, call.file);
      const problems = validateRecord(rec, { others });
      if (problems.length) {
        return deny(`once: this record is not ready to keep (${call.file}).\n- ${problems.join('\n- ')}\nFix it and write it again. The format is in the once:keep skill.`);
      }
      // Possibly the same subject as an existing record: ask once, and let Claude judge.
      const twin = similarRecord(rec, others);
      const session = loadSession(ctx.root, ctx.sid, ctx.env);
      if (twin && !session.checked[call.file]) {
        session.checked[call.file] = true;
        saveSession(ctx.root, ctx.sid, session, ctx.env);
        return deny(
          `once: before this is kept, it looks like the same subject as ${twin.file} ("${twin.rule}").\nIf it is, change that record instead, by writing its new text to ${DRAFT_DIR}/${twin.slug}.md: one record per subject, and the old line must not stay behind. If it really is a different subject, write this again and it will go through.`,
        );
      }
    } else if (!home && call.file.endsWith('.md') && (call.file.startsWith(`${RULES_DIR}/`) || call.file.startsWith(`${ONCE_DIR}/`))) {
      return deny(`once: records live directly in ${RULES_DIR}/ or ${ONCE_DIR}/, one file per subject, not in a subfolder.`);
    }
    return null; // the instruction files themselves are never guarded, so a rule can always be changed
  }
  // A shell command that writes to an instruction file. One that only reads (git log -- CLAUDE.md) is left alone.
  if (call.kind === 'run' && STORE_IN_COMMAND.test(toPosix(call.command)) && !readsOnly(call.command)) {
    const found = scan(call.command, ctx.root, ctx.env);
    if (found.length) return deny(secretMessage('an instruction file', found));
  }
  if (call.kind === 'edit' && !call.file) return null; // outside the project

  // 3. Guarded rules: one reminder, then a block.
  const records = loadRecords(ctx.root);
  // An edit to a file some rule is waiting for ("only after that file was changed"): note what it will settle.
  const settles = marksOf(records, call);
  if (Object.keys(settles).length) {
    const notes = loadSession(ctx.root, ctx.sid, ctx.env);
    notes.pending[call.file] = settles;
    saveSession(ctx.root, ctx.sid, notes, ctx.env);
  }
  const hits = guardHits(records, call, ctx);
  const lessons = lessonHits(records, call);
  if (!hits.length && !lessons.length) return null;

  const session = loadSession(ctx.root, ctx.sid, ctx.env);
  const project = loadProject(ctx.root);
  const over = (rec) => {
    const reason = rec.until.length ? endedReason(ctx.root, rec, project, ctx.env) : null;
    if (reason) {
      retireRecord(ctx.root, rec, reason, ctx.env);
      delete project.strikes[rec.slug];
      delete project.baselines[rec.slug];
      saveProject(ctx.root, project);
    }
    return reason;
  };

  for (const rec of hits) {
    if (over(rec)) continue; // its time was up: the rule is gone, the action is fine
    if (rec.after.length && (session.done[rec.slug] || 0) > (session.lastEdit || 0)) continue; // what it needed first has run
    if (rec.after.length && call.kind === 'run' && runsFirstInLine(rec, call.command)) continue; // `npm run lint && git commit`
    if (rec.afterEdit.length && fileFirst(rec, call, session, ctx)) continue; // the file it depends on was changed first
    if (rec.strength === 'block') return deny(blockMessage(rec, 'This rule is set to block.'));
    if (session.turn.passed[rec.slug]) continue; // already let through in this turn
    const strikes = project.strikes[rec.slug] || 0;
    if (strikes === 0 && !session.reminded[rec.slug]) {
      session.reminded[rec.slug] = true;
      saveSession(ctx.root, ctx.sid, session, ctx.env);
      return deny(remindMessage(rec));
    }
    project.strikes[rec.slug] = strikes + 1;
    saveProject(ctx.root, project);
    if (strikes >= 1) {
      setStrength(ctx.root, rec, 'block');
      return deny(blockMessage(rec, 'This rule was broken before and has now been attempted again, so it is a block from here on.'));
    }
    session.turn.passed[rec.slug] = true; // the first breach goes through, and is counted
    saveSession(ctx.root, ctx.sid, session, ctx.env);
  }

  // 4. A lesson, once per conversation, at the moment before the command it is about.
  for (const rec of lessons) {
    if (session.surfaced[rec.slug] || hits.includes(rec) || over(rec)) continue;
    session.surfaced[rec.slug] = true;
    saveSession(ctx.root, ctx.sid, session, ctx.env);
    return deny(lessonMessage(rec));
  }
  return null;
}

// ── post-tool ────────────────────────────────────────────────────────────────

function newStale(ctx, session) {
  const fresh = findStale(ctx.root, loadRecords(ctx.root)).filter((s) => !session.staleKnown.includes(s.key));
  session.staleKnown.push(...fresh.map((s) => s.key));
  return fresh;
}

function postTool(input, ctx) {
  const call = callTargets(input, ctx);
  if (!call) return null;
  const session = loadSession(ctx.root, ctx.sid, ctx.env);
  const notes = [];
  let notice = null;
  const settle = (slug, marks) => (session.changed[slug] = [...new Set([...(session.changed[slug] || []), ...marks])]);

  // An edit some rule was waiting for has gone through: that file counts as changed for the rest of this conversation.
  if (call.kind === 'edit' && call.file && session.pending[call.file]) {
    for (const [slug, marks] of Object.entries(session.pending[call.file])) settle(slug, marks);
    delete session.pending[call.file];
  }

  if (call.kind === 'edit' && call.file && call.file.startsWith(`${DRAFT_DIR}/`)) {
    const filed = fileWaiting(ctx, session);
    notes.push(...filed.notes);
    if (filed.notices.length) notice = `once ${filed.notices.join(' · ')}`;
  } else if (call.kind === 'edit' && call.file && isInstructionPath(call.file)) {
    session.turn.wrote = true;
    if (!session.turn.kept.includes(call.file)) session.turn.kept.push(call.file);
    const text = recordHome(call.file) ? readText(path.join(ctx.root, call.file)) : null;
    if (text != null) {
      const rec = parseRecord(text, call.file);
      const project = loadProject(ctx.root);
      if (!project.baselines[rec.slug]) {
        project.baselines[rec.slug] = snapshotBaseline(ctx.root);
        saveProject(ctx.root, project);
      }
      notice = `once kept: ${call.file}`;
      const related = relatedLines(ctx.root, rec.rule, { exclude: call.file });
      if (related.length) {
        notes.push(
          `[once] Kept ${call.file}. Check these older lines against it. If one now contradicts or repeats it, fix that line in this turn (replace or remove it; never leave both):\n${related.map((r) => `- ${r.file}:${r.line}: ${r.text}`).join('\n')}`,
        );
      }
    }
  }

  // A change to the code: anything that had to run "after the last change" has to run again.
  if (call.kind === 'edit' && call.file && !isInstructionPath(call.file)) session.lastEdit = Date.now();

  if (call.kind === 'run' && looksFailed(input.tool_response)) {
    const out = noteFailure(ctx, session, call.command);
    saveSession(ctx.root, ctx.sid, session, ctx.env);
    return out;
  }

  if (call.kind === 'run') {
    // A command that a guarded action was waiting for ("lint before you commit") has now run.
    const records = loadRecords(ctx.root);
    for (const rec of afterHits(records, call)) session.done[rec.slug] = Date.now();
    // The same for a file a rule was waiting for, changed from the shell (`sed -i`, a redirect).
    for (const rec of records) {
      for (const cond of rec.afterEdit) if (!cond.error && shellWrites(call.command, cond.pattern, ctx)) settle(rec.slug, [markOf(cond)]);
    }

    // A command that worked, after one for the same task failed: probably how the project really works.
    const hash = commandHash(call.command);
    // The very command that failed, passing now: that failure is settled, and so are other tries of the same command.
    const again = session.failures.find((f) => f.hash === hash);
    if (again) session.failures = session.failures.filter((f) => f !== again && f.signature !== again.signature);
    const failed = session.failures.find((f) => !f.nudged && f.hash !== hash && sameTask(f.signature, call.command));
    if (again) {
      // Nothing in the code changed, but other commands ran in between: a step was missing (start the database, install first).
      if (!again.nudged && again.between?.length && (session.lastEdit || 0) < (again.at || 0)) {
        notes.push(
          `[once] \`${again.signature}\` failed earlier and passes now, after ${again.between.map((s) => `\`${s}\``).join(', ')} ran in between. If that step is needed every time (not a one-off), keep it with the once:keep skill as a record with \`when: run ${again.signature}\`, so the next session does not fail the same way.`,
        );
      }
    } else if (!failed && !readsOnly(call.command)) {
      const step = commandSignature(call.command);
      for (const f of session.failures) {
        if (step && !f.nudged && step !== f.signature) f.between = [...new Set([...(f.between || []), step])].slice(-3);
      }
    }
    if (failed) {
      failed.nudged = true;
      const different = commandSignature(call.command) !== failed.signature;
      if (different) session.turn.fixed = failed.signature;
      notes.push(
        `[once] \`${failed.signature}\` failed earlier and this command worked. If that is how this project works (not a one-off), keep it with the once:keep skill as a record with \`when: run ${failed.signature}\`, so the next session does not fail the same way.`,
      );
    }
    // Files were moved or removed: do the instructions still point at the right place?
    if (/\b(mv|rm|rmdir|rename|git\s+(mv|rm|merge|pull|rebase|reset|checkout|switch|stash))\b/.test(call.command)) {
      const fresh = newStale(ctx, session);
      if (fresh.length) notes.push(`[once] The code just moved and these instructions still point at the old place. Fix each line now (one small edit):\n${staleNote(fresh)}`);
    }
    // Instruction files touched from the shell skip the checks above, so sweep them afterwards.
    if (STORE_IN_COMMAND.test(toPosix(call.command))) {
      session.turn.wrote = true;
      const cleaned = sweepStore(ctx.root, ctx.env);
      const filed = fileWaiting(ctx, session); // a draft written from the shell
      notes.push(...filed.notes);
      if (filed.notices.length) notice = `once ${filed.notices.join(' · ')}`;
      if (cleaned.length) notes.push(`[once] Something that looked like a secret was written to ${cleaned.join(', ')} and has been replaced with [redacted]. Never put a secret value in an instruction file.`);
    }
  }

  saveSession(ctx.root, ctx.sid, session, ctx.env);
  if (!notes.length && !notice) return null;
  const out = notes.length ? context('PostToolUse', notes.join('\n\n')) : {};
  if (notice) out.systemMessage = notice;
  return out;
}

// ── tool-failed ──────────────────────────────────────────────────────────────

function toolFailed(input, ctx) {
  if (input.tool_name !== 'Bash' || input.is_interrupt) return null;
  const session = loadSession(ctx.root, ctx.sid, ctx.env);
  const out = noteFailure(ctx, session, String(input.tool_input?.command || ''));
  saveSession(ctx.root, ctx.sid, session, ctx.env);
  return out;
}

/** Some versions report a failed command as a normal tool result with an exit code. Treat those as failures too. */
function looksFailed(response) {
  if (!response || typeof response !== 'object') return false;
  if (response.is_error === true || response.isError === true) return true;
  return ['exitCode', 'exit_code', 'returncode'].some((k) => typeof response[k] === 'number' && response[k] !== 0);
}

function noteFailure(ctx, session, command) {
  const signature = commandSignature(command);
  // The name is kept on disk, so it must be a name: anything secret-looking in it and nothing is noted.
  if (!signature || scan(signature, ctx.root, ctx.env).length) return null;
  const hash = commandHash(command);
  if (!session.failures.some((f) => f.hash === hash)) session.failures.push({ signature, hash, nudged: false, at: Date.now(), between: [] });
  session.failures = session.failures.slice(-20);

  // The same command failing in session after session is an instruction waiting to be written.
  const project = loadProject(ctx.root);
  const sid = commandHash(ctx.sid || 'no-session').slice(0, 8);
  const entry = project.failures[signature] || { sessions: [] };
  if (!entry.sessions.includes(sid)) entry.sessions = [...entry.sessions, sid].slice(-5);
  entry.last = today(ctx.env);
  project.failures[signature] = entry;
  const names = Object.keys(project.failures);
  if (names.length > 40) for (const old of names.slice(0, names.length - 40)) delete project.failures[old];
  saveProject(ctx.root, project);

  const covered = loadRecords(ctx.root).some((rec) => lessonHits([rec], { kind: 'run', command }).length);
  if (entry.sessions.length >= 2 && !covered && !session.flagged[signature]) {
    session.flagged[signature] = true; // say it once per conversation
    return context(
      'PostToolUseFailure',
      `[once] \`${signature}\` has now failed in ${entry.sessions.length} sessions and nothing is kept about it. If it fails for the same reason each time, find what works and keep it with the once:keep skill (a record with \`when: run ${signature}\`), so it stops failing the same way.`,
    );
  }
  return null;
}

// ── stop ─────────────────────────────────────────────────────────────────────

function stop(input, ctx) {
  const cleaned = sweepStore(ctx.root, ctx.env);
  const session = loadSession(ctx.root, ctx.sid, ctx.env);
  const filed = fileWaiting(ctx, session); // a draft that was written but never filed
  const said = [];
  if (cleaned.length) said.push(`replaced something that looked like a secret in ${cleaned.join(', ')}`);
  said.push(...filed.notices);
  const secretNotice = said.length ? { systemMessage: `once: ${said.join(' · ')}` } : null;
  if (input.stop_hook_active) {
    saveSession(ctx.root, ctx.sid, session, ctx.env);
    return secretNotice; // already asked once in this turn; never loop
  }

  const asks = [];
  for (const p of filed.waiting) asks.push(`${p.draft} is not kept yet: ${p.problems.join(' ')} Fix the draft and write it again, or delete it.`);
  const fresh = newStale(ctx, session);
  if (fresh.length) asks.push(`These instructions point at code that moved during this session. Fix each line now (one small edit):\n${staleNote(fresh)}`);
  if (!session.turn.asked && !session.turn.wrote) {
    if (session.turn.signal === 'strong') {
      asks.push("The person's last message looked like it held a decision, rule or correction, and nothing was kept. If it should outlive this task, keep it now with the once:keep skill. If it should not, finish without mentioning this.");
    }
    if (session.turn.fixed) {
      asks.push(`\`${session.turn.fixed}\` failed and a different command worked. If that is how this project really works, keep it now with the once:keep skill (a record with \`when: run ${session.turn.fixed}\`). If it was a one-off, finish without mentioning this.`);
    }
  }
  if (asks.length) session.turn.asked = true;
  saveSession(ctx.root, ctx.sid, session, ctx.env);
  if (asks.length) return { decision: 'block', reason: `[once] Before you finish:\n- ${asks.join('\n- ')}` };
  return secretNotice;
}
