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
// Shell words that sit in front of a command without being one: `if npm test; then`, `{ npm test; }`.
const CONTROL = /^(?:\{|!|if|then|else|elif|do|while|until)\s+(?=\S)/;
// `bash -c "…"`: the quoted text is the command line that really runs.
const SHELL_C = /^(?:bash|sh|zsh|dash)\s+(?:-[a-zA-Z]+\s+)*?-[a-zA-Z]*c\s+(["'])([\s\S]*)\1\s*$/;

/**
 * Cut a shell line where one command ends and the next begins: `;`, `&&`, `||`, `|`, `&`, a new line,
 * and command substitution (`$(…)`, backticks). Text inside quotes is left whole, and the body of a
 * here-document is skipped, so words in a commit message or a pasted file are never taken for a command.
 */
function splitShell(command) {
  const text = String(command);
  const pieces = [];
  const heredocs = []; // end markers of here-documents opened on the current line
  let piece = '';
  let quote = null;
  const cut = () => {
    if (piece.trim()) pieces.push(piece.trim());
    piece = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (quote === "'") {
      piece += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '\\' && next !== undefined) {
      piece += ch + next;
      i++;
      continue;
    }
    if (ch === '`' || (ch === '$' && next === '(')) {
      cut(); // what is inside runs as a command, also between double quotes
      if (ch === '$') i++;
      continue;
    }
    if (quote === '"') {
      piece += ch;
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      piece += ch;
      continue;
    }
    if (ch === '<' && next === '<' && text[i + 2] !== '<') {
      const m = /^<<[-~]?\s*(["']?)([A-Za-z_][\w-]*)\1/.exec(text.slice(i));
      if (m) {
        heredocs.push(m[2]);
        piece += m[0];
        i += m[0].length - 1;
        continue;
      }
    }
    if (ch === '\n') {
      cut();
      while (heredocs.length) {
        const end = heredocs.shift();
        let j = i + 1;
        for (;;) {
          const nl = text.indexOf('\n', j);
          const line = text.slice(j, nl === -1 ? text.length : nl);
          j = nl === -1 ? text.length : nl + 1;
          if (nl === -1 || line.trim() === end) break;
        }
        i = j - 1;
      }
      continue;
    }
    if (ch === ';' || ch === '(' || ch === ')') {
      cut();
      continue;
    }
    if (ch === '|') {
      cut();
      if (next === '|') i++;
      continue;
    }
    if (ch === '&') {
      if (next === '&') {
        cut();
        i++;
      } else if (text[i - 1] === '>' || next === '>') piece += ch; // 2>&1, &>file
      else cut();
      continue;
    }
    piece += ch;
  }
  cut();
  return pieces;
}

/** Split a shell line into its commands (`a && b | c`), each also without `sudo`, `FOO=1` and the like in front. */
export function subCommands(command, depth = 0) {
  const out = [];
  for (const piece of splitShell(command)) {
    let plain = piece;
    let previous;
    do {
      previous = plain;
      plain = plain.replace(CONTROL, '');
    } while (plain !== previous);
    let stripped = plain;
    do {
      previous = stripped;
      stripped = stripped.replace(ENV_PREFIX, '').replace(WRAPPERS, '').replace(CONTROL, '');
    } while (stripped !== previous);
    out.push({ plain, stripped });
    const inner = depth < 3 ? SHELL_C.exec(stripped) : null;
    if (inner) out.push(...subCommands(inner[2], depth + 1));
  }
  return out;
}

/** Does the shell line run a command that starts like `pattern`? `*` stands for anything. */
export function matchRun(pattern, command) {
  const source = escapeRe(String(pattern).trim()).replace(/\\\*/g, '.*').replace(/\s+/g, '\\s+');
  const re = new RegExp(`^${source}(?=[\\s"'\`)]|$)`);
  return subCommands(command).some((c) => re.test(c.plain) || re.test(c.stripped));
}

/** Where in the line a command that starts like `pattern` runs: the position of its sub-command, or -1. */
function runIndex(pattern, command) {
  const source = escapeRe(String(pattern).trim()).replace(/\\\*/g, '.*').replace(/\s+/g, '\\s+');
  const re = new RegExp(`^${source}(?=[\\s"'\`)]|$)`);
  return subCommands(command).findIndex((c) => re.test(c.plain) || re.test(c.stripped));
}

// Programs that only read the files they are given.
const READ_ONLY = new Set(
  'cat head tail less more bat grep egrep fgrep rg ag ls ll dir wc file stat diff cmp find tree du nl sort uniq cut md5 md5sum sha1sum sha256sum shasum test cd pwd which type echo printf basename dirname realpath readlink jq yq awk sed xxd hexdump od strings'.split(' '),
);
// Programs that check the files they are given (tests, linters, type checkers) and change them only when told to fix.
const CHECKERS = new Set(
  'eslint tsc jest vitest mocha ava pytest phpunit rspec playwright cypress prettier stylelint ruff mypy flake8 pylint biome oxlint shellcheck'.split(' '),
);
const FIXES = /\s(?:--fix\S*|--write|-w|--update\S*|-u|--in-place|-i|format)(?=[\s=]|$)/;
// Programs that write only their last argument (the destination).
const LAST_ARG = new Set(['cp', 'ln', 'rsync', 'scp', 'install']);
const RUNNERS = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:exec|dlx|x)|uv\s+run|poetry\s+run|pipenv\s+run|bundle\s+exec)\s+(?:--\s+)?(?=\S)/;
const GIT_READS =
  /^git\s+(?:-[cC]\s+\S+\s+)*(?:diff|log|show|status|blame|grep|ls-files|ls-tree|cat-file|add|stage|commit|push|fetch|branch|tag|rev-parse|rev-list|describe|shortlog|reflog|remote|config|check-ignore|merge-base|for-each-ref)\b/;
const REDIRECT = /(?:\d|&)?>{1,2}\|?\s*(?:&\d|(["']?)([^\s"'<>|;&()]+)\1)/g;

/** Is this one command known to leave the files it names as they are? */
function onlyReads(text) {
  const verb = text.split(/\s+/)[0].replace(/^.*\//, '');
  if (verb === 'sed') return !/\s(?:-[a-zA-Z]*i|--in-place)/.test(text);
  if (verb === 'awk') return !/\s-i\s*inplace/.test(text);
  if (verb === 'find') return !/\s-(?:delete|exec|execdir|ok|okdir|fprint\w*|fls)\b/.test(text);
  if (verb === 'sort') return !/\s(?:-o|--output)\b/.test(text);
  if (READ_ONLY.has(verb) || GIT_READS.test(text)) return true;
  const checks = CHECKERS.has(verb) || /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|lint|typecheck|type-check|check)(?=[\s:]|$)/.test(text) || /^node\s+--test\b/.test(text);
  return checks && !FIXES.test(text);
}

/** The paths one command may change: where its output is redirected to, and the files it is given unless it only reads them. */
function writtenPaths(stripped) {
  const targets = [];
  for (const m of stripped.matchAll(REDIRECT)) if (m[2] && m[2] !== '/dev/null') targets.push(m[2]);
  const text = stripped.replace(REDIRECT, ' ').replace(RUNNERS, '').trim();
  if (!text || onlyReads(text)) return targets;
  const args = text
    .split(/[\s"'`=<>()]+/)
    .map((token) => token.replace(/[,;]+$/, ''))
    .filter((token) => token && !token.startsWith('-'));
  const verb = (args[0] || '').replace(/^.*\//, '');
  return targets.concat(LAST_ARG.has(verb) ? args.slice(-1) : args);
}

/** Does the shell line change a file under `glob`? Reading it (cat, grep, git diff) or testing it does not count. */
export function shellWrites(command, glob, ctx) {
  const prefix = globPrefix(glob);
  for (const { stripped } of subCommands(command)) {
    for (const token of writtenPaths(stripped)) {
      const rel = relPath(ctx.root, token, ctx.cwd);
      if (!rel || rel === '.') continue;
      // The file itself, or a folder that holds the guarded files (rm -rf src/pricing).
      if (matchPath(glob, rel) || (prefix && (prefix === rel || prefix.startsWith(`${rel}/`)))) return true;
    }
  }
  return false;
}

/** Does every command on the line only read? Then nothing it names can be changed by it. */
export function readsOnly(command) {
  return subCommands(command).every(({ stripped }) => writtenPaths(stripped).length === 0);
}

/**
 * For "do X before Y" written as one line (`npm run lint && git commit`): X runs earlier on the same line
 * than the guarded command, so the rule is being followed.
 */
export function runsFirstInLine(rec, command) {
  const guarded = rec.guard.filter((g) => !g.error && g.kind === 'run').map((g) => runIndex(g.pattern, command)).filter((i) => i >= 0);
  if (!guarded.length) return false;
  const first = Math.min(...guarded);
  return rec.after.some((pattern) => {
    const at = runIndex(pattern, command);
    return at >= 0 && at < first;
  });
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
