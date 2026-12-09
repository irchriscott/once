// Files that have to stay in step: `after: edit <glob> [text, …]` lets a guarded action through only
// once another file has been changed (and, when texts are given, on lines that mention each of them).
//
// "Changed" is a plain fact about the project, never a guess. It means one of:
//   - edited in this conversation (noted by the hooks, see marksOf),
//   - changed in the uncommitted work, so an edit the person made by hand counts too,
//   - changed in a commit made after the last commit of the file the rule guards.
import path from 'node:path';
import { git, readText, matchPath, hasWildcard, escapeRe } from './util.mjs';

const unwrap = (s) => s.trim().replace(/^(["'`])(.*)\1$/, '$2').trim();

/** Is this `after:` line about a file (`edit …`) and not a command? */
export const isAfterEdit = (line) => /^edit:?(\s|$)/i.test(String(line).trim());

/** Read one `after: edit …` line. Returns { error } when it is not understood. */
export function parseAfterEdit(line) {
  const m = /^edit\b:?\s+(\S+)(?:\s+(.+))?$/i.exec(String(line).trim());
  if (!m || !unwrap(m[1])) {
    return { error: `\`after: ${line}\` is not understood. Use \`edit <glob>\`, with the text a changed line has to mention after it if only a part of the file counts.` };
  }
  const pattern = unwrap(m[1]);
  const texts = (m[2] || '').split(',').map(unwrap).filter(Boolean);
  return { pattern, texts, text: `edit ${pattern}${texts.length ? ` ${texts.join(', ')}` : ''}` };
}

/** How a condition reads in a sentence: "`src/tax.js` has been changed on a line that mentions "VAT_RATE"". */
export function describeAfterEdit(cond) {
  const where = cond.texts.length ? ` on a line that mentions ${cond.texts.map((t) => `"${t}"`).join(' and ')}` : '';
  return `\`${cond.pattern}\` has been changed${where}`;
}

/** The lines that are in one text and not in the other: what a change added and what it took out. */
export function changedLines(before, after) {
  const left = new Map();
  for (const line of String(before ?? '').split('\n')) left.set(line, (left.get(line) || 0) + 1);
  const out = [];
  for (const line of String(after ?? '').split('\n')) {
    const n = left.get(line) || 0;
    if (n) left.set(line, n - 1);
    else out.push(line);
  }
  for (const [line, n] of left) for (let i = 0; i < n; i++) out.push(line);
  return out;
}

/** The name under which a settled condition is noted for the conversation (it holds nothing but the record's own words). */
export const markOf = (cond, text = null) => (text == null ? cond.pattern : `${cond.pattern}\n${text}`);

/**
 * What this edit settles, per record: for every `after: edit` condition whose file it changes,
 * the file itself and each text that is on one of the changed lines.
 */
export function marksOf(records, call) {
  const marks = {};
  if (call.kind !== 'edit' || !call.file) return marks;
  let lines = null;
  for (const rec of records) {
    for (const cond of rec.afterEdit) {
      if (cond.error || !matchPath(cond.pattern, call.file)) continue;
      lines ??= call.resultText == null ? changedLines(call.oldText, call.newText) : changedLines(call.before, call.resultText);
      if (!lines.length) continue; // the edit changes nothing
      const found = [markOf(cond), ...cond.texts.filter((t) => lines.some((l) => l.includes(t))).map((t) => markOf(cond, t))];
      marks[rec.slug] = [...new Set([...(marks[rec.slug] || []), ...found])];
    }
  }
  return marks;
}

/** The uncommitted work on the files under `glob`: is there any, and which lines changed. Null where git cannot say. */
function uncommitted(root, glob) {
  if (!git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).ok) return null;
  const mine = (file) => file && matchPath(glob, file);
  const changed = git(root, ['diff', '--relative', '--name-only', '-z', 'HEAD', '--']).out.split('\0').filter(mine).slice(0, 20);
  const fresh = git(root, ['ls-files', '-z', '--others', '--exclude-standard']).out.split('\0').filter(mine).slice(0, 20);
  const lines = [];
  for (const file of changed) {
    const diff = git(root, ['diff', '--relative', '--no-color', '--no-ext-diff', '-U0', 'HEAD', '--', file]).out;
    for (const line of diff.split('\n')) if (/^[+-](?![+-]{2} )/.test(line)) lines.push(line.slice(1));
  }
  for (const file of fresh) lines.push(...(readText(path.join(root, file)) || '').split('\n'));
  return { any: changed.length + fresh.length > 0, lines };
}

/** Was a file under `glob` changed (on a line that mentions `text`, when one is given) in a commit after the last commit of `target`? */
function committedSince(root, glob, text, target) {
  const last = git(root, ['log', '-1', '--format=%H', '--', target]).out;
  const spec = hasWildcard(glob) ? `:(glob)${glob}` : glob;
  const args = ['log', '-1', '--format=%H', ...(text == null ? [] : [`-G${escapeRe(text)}`]), last ? `${last}..HEAD` : 'HEAD', '--', spec];
  return Boolean(git(root, args).out);
}

/**
 * Is one of the record's `after: edit` conditions met? `marks` is what this conversation settled for the record,
 * `target` the guarded file that is about to be changed (null when the guarded action is a command).
 */
export function changedFirst(root, rec, { marks = [], target = null } = {}) {
  const work = new Map(); // looked up once per glob
  return rec.afterEdit.some((cond) => {
    if (cond.error) return false;
    return (cond.texts.length ? cond.texts : [null]).every((text) => {
      if (marks.includes(markOf(cond, text))) return true;
      if (!work.has(cond.pattern)) work.set(cond.pattern, uncommitted(root, cond.pattern));
      const mine = work.get(cond.pattern);
      if (!mine) return false; // no git history to ask: only this conversation counts
      if (text == null ? mine.any : mine.lines.some((l) => l.includes(text))) return true;
      return Boolean(target) && committedSince(root, cond.pattern, text, target);
    });
  });
}
