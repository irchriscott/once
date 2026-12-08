// Matching a tool call against what records say: which files it touches, which command it runs.
import path from 'node:path';
import crypto from 'node:crypto';
import { relPath, readText, matchPath, globPrefix, escapeRe } from './util.mjs';

const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];

function applyEdit(before, { old_string: from, new_string: to, replace_all: all }) {
  if (before == null || from == null || !before.includes(from)) return null;
  return all ? before.split(from).join(to ?? '') : before.replace(from, () => to ?? '');
}

/**
 * What a tool call is about to do, in the terms once cares about.
 * For edits: the file, the text being added, and the whole file as it would be afterwards.
 */
export function callTargets(input, ctx) {
  const tool = input.tool_name;
  const ti = input.tool_input || {};
  if (tool === 'Bash') return ti.command ? { tool, kind: 'run', command: String(ti.command) } : null;
  if (!EDIT_TOOLS.includes(tool)) return null;

  const file = relPath(ctx.root, ti.file_path || ti.notebook_path, ctx.cwd);
  const before = file ? readText(path.join(ctx.root, file)) : null;
  let newText = ''; // what is being written
  let oldText = ''; // what it replaces
  let resultText = null; // the whole file afterwards, when that can be worked out
  if (tool === 'Write') {
    newText = String(ti.content ?? '');
    oldText = before ?? '';
    resultText = newText;
  } else if (tool === 'Edit') {
    newText = String(ti.new_string ?? '');
    oldText = String(ti.old_string ?? '');
    resultText = applyEdit(before, ti);
  } else if (tool === 'MultiEdit') {
    const edits = Array.isArray(ti.edits) ? ti.edits : [];
    newText = edits.map((e) => String(e.new_string ?? '')).join('\n');
    oldText = edits.map((e) => String(e.old_string ?? '')).join('\n');
    resultText = before;
    for (const e of edits) resultText = resultText == null ? null : applyEdit(resultText, e);
  } else {
    newText = String(ti.new_source ?? '');
  }
  return { tool, kind: 'edit', file, before: before ?? '', newText, oldText, resultText };
}

const countOf = (text, needle) => (needle ? String(text).split(needle).length - 1 : 0);

const WRAPPERS = /^(?:sudo|time|nohup|command|exec|env|npx|bunx)\s+(?=\S)/;
const ENV_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/;

/** Split a shell line into its commands (`a && b | c`), each also without `sudo`, `FOO=1` and the like in front. */
export function subCommands(command) {
  const out = [];
  for (const piece of String(command).split(/\n|&&|\|\||;|\|/)) {
    const plain = piece.trim().replace(/^\(+\s*/, '');
    if (!plain) continue;
    let stripped = plain;
    let previous;
    do {
      previous = stripped;
      stripped = stripped.replace(ENV_PREFIX, '').replace(WRAPPERS, '');
    } while (stripped !== previous);
    out.push({ plain, stripped });
  }
  return out;
}

/** Does the shell line run a command that starts like `pattern`? `*` stands for anything. */
export function matchRun(pattern, command) {
  const source = escapeRe(String(pattern).trim()).replace(/\\\*/g, '.*').replace(/\s+/g, '\\s+');
  const re = new RegExp(`^${source}(?=\\s|$)`);
  return subCommands(command).some((c) => re.test(c.plain) || re.test(c.stripped));
}

const READ_ONLY = new Set(
  'cat head tail less more bat grep egrep fgrep rg ag ls ll dir wc file stat diff cmp find tree du nl sort uniq cut md5sum sha1sum sha256sum test cd pwd which type'.split(' '),
);

/** Does the shell line change a file under `glob`? Reading it (cat, grep, git diff) does not count. */
export function shellWrites(command, glob, ctx) {
  const prefix = globPrefix(glob);
  for (const { stripped } of subCommands(command)) {
    const verb = stripped.split(/\s+/)[0];
    const redirects = />/.test(stripped.replace(/[012]?>&[012]|2>\s*\/dev\/null/g, ''));
    const readOnly =
      READ_ONLY.has(verb) ||
      /^git\s+(diff|log|show|status|blame|grep|ls-files|ls-tree|cat-file)\b/.test(stripped) ||
      (verb === 'sed' && !/\s-[a-zA-Z]*i/.test(stripped));
    if (readOnly && !redirects) continue;
    for (const token of stripped.split(/[\s"'`=<>()]+/)) {
      const clean = token.replace(/[,;]+$/, '');
      if (!clean || clean.startsWith('-')) continue;
      const rel = relPath(ctx.root, clean, ctx.cwd);
      if (!rel || rel === '.') continue;
      // The file itself, or a folder that holds the guarded files (rm -rf src/pricing).
      if (matchPath(glob, rel) || (prefix && (prefix === rel || prefix.startsWith(`${rel}/`)))) return true;
    }
  }
  return false;
}

/** The records whose guard this call would break. */
export function guardHits(records, call, ctx) {
  return records.filter((rec) =>
    rec.guard.some((g) => {
      if (g.error) return false;
      if (call.kind === 'edit') {
        if (!call.file || !matchPath(g.pattern, call.file)) return false;
        if (g.kind === 'edit') return true;
        // `add`: only when this edit brings in more of the text than it takes out
        return g.kind === 'add' && countOf(call.newText, g.text) > countOf(call.oldText, g.text);
      }
      if (g.kind === 'run') return matchRun(g.pattern, call.command);
      return g.kind === 'edit' && shellWrites(call.command, g.pattern, ctx);
    }),
  );
}

/** The records whose `after:` this command satisfies (`npm run lint` for "lint before you commit"). */
export function afterHits(records, call) {
  if (call.kind !== 'run') return [];
  return records.filter((rec) => rec.after.some((pattern) => matchRun(pattern, call.command)));
}

/** The records kept for the moment before this command (`when: run …`). */
export function lessonHits(records, call) {
  if (call.kind !== 'run') return [];
  return records.filter((rec) => rec.when.some((w) => w.kind === 'run' && matchRun(w.pattern, call.command)));
}

// Tools whose first word after the name says what they do: `npm test`, `git push`.
const MULTI = new Set(
  'npm pnpm yarn bun git docker docker-compose make cargo go pip pip3 poetry uv dotnet gradle mvn rake bundle composer php deno kubectl terraform just task nx turbo rails'.split(' '),
);
const SKIPPED = new Set(['cd', 'echo', 'export', 'set', 'source', '.', 'pushd', 'popd', 'true', ':']);
const PLAIN_WORD = /^[a-z][a-z0-9:_.-]{0,30}$/i;

/**
 * A short, safe name for a command: the program and what it was asked to do (`npm run build`, `pytest`).
 * Arguments are dropped on purpose. They can hold passwords, and this name is kept on disk.
 */
export function commandSignature(command) {
  for (const { stripped } of subCommands(command)) {
    const tokens = stripped.split(/\s+/);
    const program = tokens[0];
    if (!program || SKIPPED.has(program)) continue;
    if (!/^[\w./-]+$/.test(program)) continue;
    const words = [program];
    if (/^python3?$/.test(program) && tokens[1] === '-m' && PLAIN_WORD.test(tokens[2] || '')) words.push('-m', tokens[2]);
    else if (MULTI.has(program)) {
      for (const t of tokens.slice(1, 3)) {
        if (!PLAIN_WORD.test(t)) break;
        words.push(t);
        if (t !== 'run' && t !== 'exec' && t !== 'compose') break;
      }
    }
    return words.join(' ');
  }
  return '';
}

export const commandHash = (command) => crypto.createHash('sha256').update(String(command).trim()).digest('hex').slice(0, 16);

const GENERIC = new Set([...MULTI, 'run', 'exec', 'sudo', 'sh', 'bash', 'node', 'npx', 'python', 'python3', 'env', 'time', 'compose', '-m']);

/** Could `command` be the working way to do what the failed `signature` tried? They share a task word (`test`, `pytest`). */
export function sameTask(signature, command) {
  const wanted = signature.split(/\s+/).map((w) => w.replace(/^.*\//, '')).filter((w) => w && !GENERIC.has(w));
  if (!wanted.length) return false;
  const words = new Set();
  for (const { stripped } of subCommands(command)) {
    for (const t of stripped.split(/[\s=:/]+/)) if (PLAIN_WORD.test(t)) words.add(t);
  }
  return wanted.some((w) => words.has(w));
}
