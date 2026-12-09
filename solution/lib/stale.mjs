// Keeping the instruction files honest: lines that point at code that moved, lines that
// say the same thing twice, files that grew too long, and lines related to a new record.
import fs from 'node:fs';
import path from 'node:path';
import { readText, readJson, exists, git, listFiles, globPrefix, hasWildcard, toPosix } from './util.mjs';
import { splitFrontmatter, contentWords } from './records.mjs';

export const CLAUDE_MD_BUDGET = 200;

function markdownFilesIn(root, dir, deep) {
  const out = [];
  const visit = (rel) => {
    let entries = [];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (deep && !e.name.startsWith('.')) visit(`${rel}/${e.name}`);
      } else if (e.name.endsWith('.md')) out.push(`${rel}/${e.name}`);
    }
  };
  visit(dir);
  return out;
}

/** The files that tell Claude how to work here: CLAUDE.md files, .claude/rules and once's own records. */
export function instructionFiles(root) {
  const files = new Set();
  for (const f of ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md']) if (exists(root, f)) files.add(f);
  for (const f of markdownFilesIn(root, '.claude/rules', true)) files.add(f);
  for (const f of markdownFilesIn(root, '.claude/once', false)) files.add(f);
  for (const f of listFiles(root)) {
    if (files.size >= 60) break;
    if (/(^|\/)CLAUDE(\.local)?\.md$/.test(f) && exists(root, f)) files.add(toPosix(f));
  }
  return [...files];
}

/** The lines of an instruction file that carry instructions: no frontmatter, no fenced code. */
function instructionLines(root, file) {
  const text = readText(path.join(root, file));
  if (text == null) return [];
  const normal = text.replace(/\r\n/g, '\n');
  const fm = splitFrontmatter(normal);
  const offset = normal.split('\n').length - fm.body.split('\n').length;
  const out = [];
  let fenced = false;
  fm.body.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else out.push({ file, line: offset + i + 1, text: line, fenced });
  });
  return out;
}

const SOURCE_EXT =
  /\.(md|mdx|json|jsonc|ya?ml|toml|js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|kt|swift|sh|bash|sql|css|scss|less|html|vue|svelte|txt|cfg|ini|xml|gradle|c|h|cc|cpp|hpp|cs|php|ex|exs|scala|dart|lua|tf|proto|graphql|prisma|lock|conf)$/i;

function cleanToken(token) {
  return token
    .trim()
    .replace(/^["'(<[]+/, '')
    .replace(/["')>\],.;:!?]+$/, '')
    .replace(/:\d+(-\d+)?(:\d+)?$/, '') // file.ts:42
    .replace(/^\.\//, '');
}

function pathLike(t) {
  if (!t || t.length < 3 || t.length > 200) return false;
  if (/^[-$~@#/\\]/.test(t) || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('../')) return false; // flags, variables, packages, URLs, outside the project
  if (/[\s*?{}[\]|<>=`'"]/.test(t) || !/[A-Za-z]/.test(t)) return false; // globs, code, dates
  return t.includes('/') || SOURCE_EXT.test(t);
}

/** Every file path a line mentions, in backticks, links, @imports or plain text. */
function pathsIn(line) {
  const found = new Set();
  const spans = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  for (const span of spans) for (const token of span.split(/\s+/)) found.add(cleanToken(token));
  for (const m of line.matchAll(/\]\(([^)#\s]+)\)/g)) found.add(cleanToken(m[1]));
  for (const m of line.matchAll(/(?:^|\s)@([\w./-]+)/g)) found.add(cleanToken(m[1]));
  const prose = line.replace(/`[^`]*`/g, ' ');
  for (const m of prose.matchAll(/(?:^|[\s(])((?:[\w.@-]+\/)+[\w.-]+)/g)) found.add(cleanToken(m[1]));
  return [...found].filter(pathLike);
}

function gitRenames(root) {
  const map = new Map();
  const log = git(root, ['log', '-M', '--diff-filter=R', '--name-status', '--format=', '-n', '500'], { timeout: 8000 });
  for (const line of log.out.split('\n')) {
    const m = /^R\d*\t([^\t]+)\t([^\t]+)$/.exec(line);
    if (m && !map.has(m[1])) map.set(m[1], m[2]); // newest rename of each path wins
  }
  const status = git(root, ['status', '--porcelain', '-M']);
  for (const line of status.out.split('\n')) {
    const m = /^R.\s+(.+?) -> (.+)$/.exec(line);
    if (m) map.set(m[1].replace(/^"|"$/g, ''), m[2].replace(/^"|"$/g, ''));
  }
  return map;
}

/** Where a path that no longer exists went, when git or the file names can tell. */
function whereDidItGo(root, ref, renames) {
  let current = ref;
  for (let i = 0; i < 10 && renames.has(current); i++) current = renames.get(current);
  if (current !== ref && exists(root, current)) return current;

  // A folder: see where the files inside it went.
  const targets = new Set();
  for (const [from, to] of renames) {
    if (!from.startsWith(`${ref}/`)) continue;
    const rest = from.slice(ref.length);
    if (to.endsWith(rest)) targets.add(to.slice(0, -rest.length));
  }
  if (targets.size === 1 && exists(root, [...targets][0])) return [...targets][0];

  // Moved without git knowing: the same file name in exactly one other place.
  const name = ref.split('/').pop();
  if (name.includes('.')) {
    const same = listFiles(root).filter((f) => f.split('/').pop() === name && exists(root, f));
    if (same.length === 1) return same[0];
  }
  return null;
}

/** Did this path ever exist here? Only then is "it no longer exists" worth saying. */
function existedOnce(root, ref, inGit) {
  if (inGit) return Boolean(git(root, ['log', '-1', '--format=%h', '--', ref], { timeout: 2000 }).out);
  return ref.includes('/') && exists(root, ref.split('/')[0]);
}

/**
 * Instruction lines that have gone stale because the code moved:
 * paths that no longer exist, npm scripts that are gone, and record scopes that match nothing.
 */
export function findStale(root, records = [], { budgetMs = 5000 } = {}) {
  const stale = [];
  const deadline = Date.now() + budgetMs; // asking git about a path walks its history: slow in a large repository
  const inGit = git(root, ['rev-parse', '--is-inside-work-tree']).ok;
  let renames = null;
  const seen = new Set();
  const scripts = readJson(path.join(root, 'package.json'), null)?.scripts || null;
  let checked = 0;

  for (const file of instructionFiles(root)) {
    const dir = path.posix.dirname(file);
    for (const { line, text } of instructionLines(root, file)) {
      for (const ref of pathsIn(text)) {
        const key = `${file}|${ref}`;
        if (seen.has(key) || checked > 150 || Date.now() > deadline) continue;
        seen.add(key);
        if (exists(root, ref) || (dir !== '.' && exists(root, `${dir}/${ref}`))) continue;
        checked++;
        if (!existedOnce(root, ref, inGit)) continue;
        renames ||= inGit ? gitRenames(root) : new Map();
        const movedTo = whereDidItGo(root, ref, renames);
        stale.push({
          key,
          file,
          line,
          ref,
          movedTo,
          note: movedTo ? `\`${ref}\` no longer exists; it moved to \`${movedTo}\`` : `\`${ref}\` no longer exists`,
        });
      }
      if (scripts) {
        for (const m of text.matchAll(/`((?:npm|pnpm|yarn|bun) run ([\w:.-]+))[^`]*`/g)) {
          const key = `${file}|${m[1]}`;
          if (seen.has(key) || scripts[m[2]]) continue;
          seen.add(key);
          const close = Object.keys(scripts).filter((s) => s.includes(m[2].split(/[:.-]/)[0])).slice(0, 3);
          stale.push({
            key,
            file,
            line,
            ref: m[1],
            movedTo: null,
            note: `\`${m[1]}\` is not a script in package.json${close.length ? ` (closest: ${close.map((s) => `\`${s}\``).join(', ')})` : ''}`,
          });
        }
      }
    }
  }

  // A record whose scope or guard points at a folder that is gone can never apply again.
  for (const rec of records) {
    const globs = [...rec.paths, ...rec.guard.filter((g) => g.kind === 'edit').map((g) => g.pattern), ...(rec.afterEdit || []).filter((c) => !c.error).map((c) => c.pattern)];
    for (const glob of globs) {
      const prefix = globPrefix(glob);
      const key = `${rec.file}|${glob}`;
      if (!prefix || seen.has(key) || exists(root, prefix) || Date.now() > deadline) continue;
      if (!hasWildcard(glob) && exists(root, glob)) continue;
      seen.add(key);
      renames ||= inGit ? gitRenames(root) : new Map();
      const movedTo = whereDidItGo(root, prefix, renames);
      stale.push({
        key,
        file: rec.file,
        line: 1,
        ref: glob,
        movedTo,
        note: movedTo ? `its scope \`${glob}\` matches nothing now; \`${prefix}\` moved to \`${movedTo}\`` : `its scope \`${glob}\` matches nothing now`,
      });
    }
  }
  return stale;
}

const normalise = (line) =>
  line
    .toLowerCase()
    .replace(/^[\s>*+#-]+|^\s*\d+[.)]\s+/g, '')
    .replace(/[`*_~]/g, '')
    .replace(/[.;:!]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The same instruction written in two places. */
export function findDuplicates(root) {
  const first = new Map();
  const dups = [];
  for (const file of instructionFiles(root)) {
    for (const { line, text, fenced } of instructionLines(root, file)) {
      if (fenced || /^\s*(why:|said by|learned on)/i.test(text)) continue;
      const key = normalise(text);
      if (key.length < 30 || key.split(' ').length < 6) continue;
      const before = first.get(key);
      if (before) dups.push({ text: text.trim(), a: before, b: `${file}:${line}` });
      else first.set(key, `${file}:${line}`);
    }
  }
  return dups.slice(0, 5);
}

/** CLAUDE.md files that are longer than a session can be expected to follow. */
export function overBudget(root) {
  const out = [];
  for (const file of instructionFiles(root)) {
    if (!/CLAUDE(\.local)?\.md$/.test(file)) continue;
    const text = readText(path.join(root, file)) || '';
    const lines = text.split('\n').length;
    if (lines > CLAUDE_MD_BUDGET) out.push({ file, lines });
  }
  return out;
}

/**
 * Existing instruction lines about the same subject as `text`: candidates for
 * "replace this line" rather than "add another one". At least two meaningful words in common.
 */
export function relatedLines(root, text, { exclude = null, limit = 4 } = {}) {
  const wanted = contentWords(text);
  if (wanted.size < 2) return [];
  const scored = [];
  for (const file of instructionFiles(root)) {
    if (file === exclude) continue;
    for (const { line, text: lineText, fenced } of instructionLines(root, file)) {
      if (fenced || lineText.trim().length < 12 || /^\s*(#|why:|said by|learned on)/i.test(lineText)) continue;
      let shared = 0;
      for (const w of contentWords(lineText)) if (wanted.has(w)) shared++;
      if (shared >= 2) scored.push({ file, line, text: lineText.trim().slice(0, 160), shared });
    }
  }
  return scored.sort((a, b) => b.shared - a.shared).slice(0, limit);
}
