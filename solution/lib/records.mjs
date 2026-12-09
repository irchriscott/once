// The store. A record is one small markdown file about one subject:
//
//   .claude/rules/once/<slug>.md   loaded by Claude Code itself (always, or by `paths:`)
//   .claude/once/<slug>.md         brought up by once at its moment (`when:`) or enforced (`guard:`)
//
// The body holds what Claude should read: the rule, `Why:` and `Said by <who> on <date>.`
// The frontmatter holds what once needs: where it applies, when it ends, what breaks it.
//
// Claude Code asks the person about every write under .claude/, and refuses it outright when nobody
// is there to ask. So Claude does not write there. It writes a draft:
//
//   .once/<slug>.md                checked by once, filed in one of the two homes above, then removed
import fs from 'node:fs';
import path from 'node:path';
import { readText, writeText, today } from './util.mjs';
import { parseProbe } from './probes.mjs';
import { parseAfterEdit, isAfterEdit } from './changed.mjs';
import { redact } from './secrets.mjs';

export const RULES_DIR = '.claude/rules/once';
export const ONCE_DIR = '.claude/once';
export const RETIRED_LOG = '.claude/once/retired.log';
export const DRAFT_DIR = '.once';
export const MAX_BODY_LINES = 12;
const KNOWN_KEYS = ['paths', 'when', 'until', 'guard', 'after', 'strength'];

/** Which store a path belongs to, and its slug. Null when it is not a record file. */
export function recordHome(rel) {
  const m = /^\.claude\/(rules\/once|once)\/([^/]+)\.md$/.exec(rel || '');
  return m ? { home: m[1] === 'once' ? 'once' : 'rules', slug: m[2] } : null;
}

/** The slug of a draft (`.once/<slug>.md`), or null when the path is not one. */
export function draftSlug(rel) {
  const m = /^\.once\/([^/]+)\.md$/.exec(rel || '');
  return m ? m[1] : null;
}

/** Files that carry instructions from one session to the next. Nothing secret may be written to these. */
export function isInstructionPath(rel) {
  if (!rel) return false;
  const base = rel.split('/').pop();
  return base === 'CLAUDE.md' || base === 'CLAUDE.local.md' || rel.startsWith('.claude/rules/') || rel.startsWith('.claude/once/') || rel.startsWith(`${DRAFT_DIR}/`);
}

export function splitFrontmatter(text) {
  const t = String(text ?? '').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  if (!t.startsWith('---\n')) return { has: false, raw: '', body: t };
  const close = /\n---[ \t]*(?:\n|$)/.exec(t.slice(3));
  if (!close) return { has: false, raw: '', body: t, unterminated: true };
  const start = 3 + close.index;
  return { has: true, raw: t.slice(4, start), body: t.slice(start + close[0].length) };
}

function unquote(s) {
  const t = s.trim();
  if (t.length >= 2 && ((t[0] === '"' && t.at(-1) === '"') || (t[0] === "'" && t.at(-1) === "'"))) return t.slice(1, -1);
  return t.replace(/\s+#.*$/, '').trim();
}

function splitInlineList(s) {
  const inner = s.trim().replace(/^\[/, '').replace(/\]\s*(#.*)?$/, '');
  const out = [];
  let current = '';
  let quote = null;
  for (const ch of inner) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      out.push(current);
      current = '';
    } else current += ch;
  }
  out.push(current);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** A small reader for the flat YAML these files use: `key: value`, `key: [a, b]` and `key:` followed by `- item` lines. */
export function parseMeta(raw) {
  const meta = {};
  const written = {}; // each value as it was typed, to check it is safe YAML
  const bad = [];
  let listKey = null;
  for (const line of String(raw).split('\n')) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && listKey) {
      written[listKey].push(item[1].trim());
      meta[listKey].push(unquote(item[1]));
      continue;
    }
    const pair = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!pair) {
      bad.push(line.trim());
      continue;
    }
    const key = pair[1].toLowerCase();
    const rest = pair[2].trim();
    if (rest === '') {
      listKey = key;
      meta[key] = [];
      written[key] = [];
    } else if (rest.startsWith('[')) {
      listKey = null;
      written[key] = splitInlineList(rest);
      meta[key] = written[key].map(unquote);
    } else {
      listKey = null;
      written[key] = [rest];
      meta[key] = unquote(rest);
    }
  }
  return { meta, written, bad };
}

const asList = (v) => (v == null || v === '' ? [] : Array.isArray(v) ? v : [v]);

function parseWhen(text) {
  const m = /^(prompt|run)\b:?\s+(.+)$/i.exec(String(text).trim());
  if (!m) return { error: `\`when: ${text}\` is not understood. Use \`prompt word, another phrase\` or \`run command\`.` };
  if (m[1].toLowerCase() === 'run') return { kind: 'run', pattern: m[2].trim() };
  return { kind: 'prompt', words: m[2].split(',').map((w) => w.trim().toLowerCase()).filter(Boolean) };
}

function parseGuard(text) {
  const m = /^(edit|run|add)\b:?\s+(.+)$/i.exec(String(text).trim());
  const help = `\`guard: ${text}\` is not understood. Use \`edit <glob>\`, \`run <command>\` or \`add <glob> <text>\`.`;
  if (!m) return { error: help };
  const kind = m[1].toLowerCase();
  if (kind !== 'add') return { kind, pattern: m[2].trim() };
  // add <glob> <text>: writing this text into a matching file
  const parts = /^(\S+)\s+(.+)$/.exec(m[2].trim());
  return parts ? { kind, pattern: parts[1], text: parts[2] } : { error: help };
}

/** A line without markdown emphasis or a list marker in front. */
const plain = (line) => line.replace(/\*\*|__/g, '').replace(/^\s*(?:[-*>]\s+)?/, '');

/** Read a record from its text. Never throws: validateRecord() says what is wrong with it. */
export function parseRecord(text, file) {
  const fm = splitFrontmatter(text);
  const { meta, written, bad } = parseMeta(fm.raw);
  const where = recordHome(file) || { home: null, slug: path.basename(String(file || ''), '.md') };
  const lines = fm.body.split('\n');

  // The rule is the first paragraph that is not a heading.
  const ruleLines = [];
  for (const line of lines) {
    const t = line.trim();
    if (!ruleLines.length && (!t || t.startsWith('#'))) continue;
    if (!t || /^(why\s*:|said by|learned on)/i.test(plain(t))) break;
    ruleLines.push(t);
  }
  // Claude sometimes writes "**Why:**" or "- Said by …": read the fields without the markdown.
  const fields = fm.body.split('\n').map(plain).join('\n');
  const why = /^why\s*:\s*(.+)$/im.exec(fields);
  const said = /^said by\s+(.+?)\s+on\s+(\d{4}-\d{2}-\d{2})\b/im.exec(fields);
  const learned = /^learned\s+on\s+(\d{4}-\d{2}-\d{2})\b/im.exec(fields);
  const afters = asList(meta.after).map((a) => String(a).trim()).filter(Boolean);

  return {
    file,
    slug: where.slug,
    home: where.home,
    hasFrontmatter: fm.has,
    unterminated: Boolean(fm.unterminated),
    meta,
    written,
    bad,
    body: fm.body.trim(),
    rule: ruleLines.join(' ').replace(/\s+/g, ' ').trim(),
    why: why ? why[1].trim() : '',
    saidBy: said ? said[1].trim() : '',
    date: said ? said[2] : learned ? learned[1] : '',
    learned: Boolean(learned && !said),
    paths: asList(meta.paths),
    when: asList(meta.when).map(parseWhen),
    until: asList(meta.until).map(parseProbe),
    guard: asList(meta.guard).map(parseGuard),
    // `after:` a command that makes the guarded action fine once it has run (lint before commit)
    after: afters.filter((a) => !isAfterEdit(a)).map((a) => a.replace(/^run\b:?\s+/i, '').trim()).filter(Boolean),
    // `after: edit <glob> [text, …]`: another file that has to be changed first (files that must stay in step)
    afterEdit: afters.filter(isAfterEdit).map(parseAfterEdit),
    strength: String(meta.strength || 'remind').toLowerCase(),
  };
}

/** Every record in the project. */
export function loadRecords(root) {
  const records = [];
  for (const dir of [RULES_DIR, ONCE_DIR]) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(root, dir));
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      if (!name.endsWith('.md')) continue;
      const text = readText(path.join(root, dir, name));
      if (text != null) records.push(parseRecord(text, `${dir}/${name}`));
    }
  }
  return records;
}

/** The home a record belongs in, going by what it carries. */
export function homeFor(rec) {
  // With `when:` once brings it up at its moment. Everything else Claude Code loads itself:
  // for matching files when it has `paths:`, in every session when it has neither.
  return rec.when.length ? 'once' : 'rules';
}

export const fileFor = (slug, home) => `${home === 'once' ? ONCE_DIR : RULES_DIR}/${slug}.md`;

/**
 * Read a draft as what it asks for: the record it will become, in the home it belongs in,
 * or the end of an existing record when all it says is `retire: <reason>`.
 */
export function parseDraft(text, slug) {
  const fm = splitFrontmatter(text);
  const first = fm.body.split('\n').find((l) => l.trim()) || '';
  const retire = !fm.has && /^\s*retire\s*:\s*(.*)$/i.exec(first);
  if (retire) return { slug, retire: retire[1].trim() };
  const home = homeFor(parseRecord(text, fileFor(slug, 'rules')));
  return { slug, record: parseRecord(text, fileFor(slug, home)) };
}

function draftNames(root) {
  try {
    return fs.readdirSync(path.join(root, DRAFT_DIR)).filter((n) => n.endsWith('.md')).sort();
  } catch {
    return [];
  }
}

/**
 * File every draft waiting in `.once/`: check it, write it to its home under .claude/ and remove the draft.
 * Returns what was kept, what was retired, and the drafts that are not good enough to keep (left where they are).
 */
export function fileDrafts(root, env = process.env) {
  const out = { kept: [], retired: [], problems: [] };
  for (const name of draftNames(root)) {
    const slug = name.slice(0, -3);
    const rel = `${DRAFT_DIR}/${name}`;
    const abs = path.join(root, rel);
    const text = readText(abs);
    if (text == null) continue;
    const records = loadRecords(root);
    const same = records.filter((r) => r.slug === slug);
    const draft = parseDraft(text, slug);
    const drop = () => {
      try {
        fs.rmSync(abs, { force: true });
      } catch {}
    };

    if (draft.retire != null) {
      if (same.length && draft.retire) {
        for (const rec of same) retireRecord(root, rec, draft.retire, env);
        out.retired.push({ rec: same[0], reason: draft.retire, draft: rel });
      } else {
        out.problems.push({ draft: rel, gone: true, problems: [same.length ? 'Say why it ends: `retire: <reason>`.' : `There is no record named \`${slug}\` to retire.`] });
      }
      drop();
      continue;
    }

    const rec = draft.record;
    const problems = validateRecord(rec, { others: records.filter((r) => r.slug !== slug) });
    if (problems.length) {
      out.problems.push({ draft: rel, problems });
      continue;
    }
    for (const old of same) {
      if (old.file === rec.file) continue;
      try {
        fs.rmSync(path.join(root, old.file), { force: true }); // it changed homes
      } catch {}
    }
    writeText(path.join(root, rec.file), redact(text.replace(/\r\n/g, '\n').replace(/\s*$/, '\n'), root, env));
    drop();
    out.kept.push({ file: rec.file, rec, isNew: !same.length, draft: rel });
  }
  try {
    fs.rmdirSync(path.join(root, DRAFT_DIR)); // only succeeds when nothing is left in it
  } catch {}
  return out;
}

const STOP_WORDS = new Set(
  'the a an and or but not for with without from into onto over under this that these those there here when then than them they you your our its it is are was were be been being has have had do does did done use uses used using can could should must may will would always never dont only all any each every one two new old now still just also very more most some such via per before after until while because why who how what which where'.split(' '),
);

/** The meaningful words of a sentence, roughly stemmed, for spotting two lines about the same thing. */
export function contentWords(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[`*_~"'’]/g, '')
    .split(/[^a-z0-9./@-]+/)
    .map((w) => w.replace(/^[./@-]+|[./@-]+$/g, ''))
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .map((w) => (w.length >= 4 ? w.replace(/^(.{3,}?)(ing|ed)$/, '$1').replace(/s$/, '').replace(/e$/, '') : w));
  return new Set(words);
}

export function overlap(a, b) {
  const A = contentWords(a);
  const B = contentWords(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  const jaccard = shared / (A.size + B.size - shared);
  const contained = Math.min(A.size, B.size) >= 4 ? shared / Math.min(A.size, B.size) : 0;
  return Math.max(jaccard, contained >= 0.8 ? contained : 0);
}

const NEEDS_QUOTES = /^[*{[!&%@`|>]/;

/** Everything that would stop this record from doing its job. An empty list means it is good to keep. */
export function validateRecord(rec, { others = [] } = {}) {
  const problems = [];

  if (!/^[a-z0-9][a-z0-9-]*$/.test(rec.slug)) {
    problems.push(`Name the file after its subject in kebab-case, such as \`${DRAFT_DIR}/package-manager.md\`.`);
  }
  if (rec.unterminated) problems.push('The frontmatter is not closed: it needs a second `---` line.');
  for (const line of rec.bad) problems.push(`This frontmatter line is not understood: \`${line}\`.`);
  for (const key of Object.keys(rec.meta)) {
    if (!KNOWN_KEYS.includes(key)) problems.push(`Unknown frontmatter key \`${key}\`. The keys are: ${KNOWN_KEYS.join(', ')}.`);
  }

  if (!rec.rule) problems.push('Start the body with the rule itself, in one or two sentences.');
  else if (rec.rule.length > 320) problems.push('The rule is too long. Say it in one or two sentences; the reason goes on the `Why:` line.');
  if (rec.why.length < 8) problems.push('Add a `Why:` line with the reason behind it. If the person gave none and it is not obvious, ask them.');
  if (!rec.date) {
    problems.push('Add a line `Said by <name> on <YYYY-MM-DD>.` (or `Learned on <YYYY-MM-DD>.` for something learned from a failure).');
  }
  const bodyLines = rec.body.split('\n').filter((l) => l.trim()).length;
  if (bodyLines > MAX_BODY_LINES) problems.push(`The body is ${bodyLines} lines; keep a record to ${MAX_BODY_LINES} or fewer.`);

  for (const item of [...rec.when, ...rec.until, ...rec.guard, ...rec.afterEdit]) if (item.error) problems.push(item.error);
  if (!['remind', 'block'].includes(rec.strength)) problems.push('`strength:` is either `remind` or `block`.');
  if (rec.meta.strength && !rec.guard.length) problems.push('`strength:` only means something together with a `guard:`.');
  if ((rec.after.length || rec.afterEdit.length) && !rec.guard.length) problems.push('`after:` only means something together with a `guard:` (the action that needs it first).');

  // Claude Code reads these files as YAML too, so every value has to be valid YAML.
  for (const [key, values] of Object.entries(rec.written)) {
    for (const value of values) {
      const quoted = /^(["']).*\1$/.test(value);
      if (quoted) continue;
      if (NEEDS_QUOTES.test(value)) problems.push(`Put quotes around \`${value}\` under \`${key}:\` (YAML cannot start a value with that character).`);
      else if (/: | #/.test(value)) problems.push(`Put single quotes around the whole value \`${value}\` under \`${key}:\` (it contains \`: \` or \` #\`).`);
    }
  }

  if (rec.when.length && rec.paths.length) {
    problems.push('Use either `paths:` (loaded when a matching file is touched) or `when:` (brought up for a kind of task or just before a command), not both. If both are needed, keep two records.');
  } else if (rec.home === 'rules' && rec.when.length) {
    problems.push(`A record with \`when:\` belongs in \`${ONCE_DIR}/\`. In \`${RULES_DIR}/\` Claude Code would load it every session, not only at its moment.`);
  } else if (rec.home === 'once') {
    if (rec.paths.length) {
      problems.push(`A record scoped by \`paths:\` belongs in \`${RULES_DIR}/\`, where Claude Code loads it when a matching file is touched.`);
    }
    if (!rec.when.length && !rec.guard.length) {
      problems.push(`A record in \`${ONCE_DIR}/\` needs a \`when:\` or a \`guard:\`, or nothing would ever bring it up. If it applies to certain files or everywhere, it belongs in \`${RULES_DIR}/\`.`);
    }
  }

  if (/\b(until|for now|temporar(y|ily)|this (week|sprint|month)|today|tomorrow|for the moment)\b/i.test(rec.rule) && !rec.until.length && !rec.afterEdit.length) {
    problems.push('This sounds temporary. Add `until:` so it ends by itself (`until: manual <condition>` when nothing can check it).');
  }

  for (const other of others) {
    if (other.slug === rec.slug) {
      problems.push(`\`${other.file}\` already holds the record \`${rec.slug}\`. To change it, write its new text to \`${DRAFT_DIR}/${rec.slug}.md\`.`);
    } else if (rec.rule && other.rule && overlap(rec.rule, other.rule) >= SAME) {
      problems.push(`This says nearly the same as \`${other.file}\` ("${other.rule}"). Change that record instead of adding a second one about the same subject: write its new text to \`${DRAFT_DIR}/${other.slug}.md\`.`);
    }
  }
  return problems;
}

const SAME = 0.75; // near-identical wording: certainly the same subject
const SIMILAR = 0.45; // enough shared words to ask Claude to look before adding

/** A record that may be about the same subject as this one. Only Claude can tell for sure, so this is asked once. */
export function similarRecord(rec, others) {
  if (!rec.rule) return null;
  return others.find((o) => o.slug !== rec.slug && o.rule && overlap(rec.rule, o.rule) >= SIMILAR) || null;
}

/** One line that carries a record's full story: what, why, who, when, and when it ends. */
export function describeRecord(rec) {
  const parts = [`Rule: ${rec.rule}`];
  if (rec.why) parts.push(`Why: ${rec.why}`);
  if (rec.saidBy) parts.push(`Said by ${rec.saidBy} on ${rec.date}.`);
  else if (rec.date) parts.push(`Learned on ${rec.date}.`);
  const ends = rec.until.filter((p) => !p.error).map((p) => p.text);
  if (ends.length) parts.push(`Ends: ${ends.join(' or ')}.`);
  return parts.join('\n');
}

/** End a record: note it in the retired log (which is never loaded into context) and remove the file. */
export function retireRecord(root, rec, reason, env = process.env) {
  const who = rec.saidBy ? `said by ${rec.saidBy} on ${rec.date}` : `learned on ${rec.date}`;
  const line = `${today(env)} | ${rec.slug} | ended because ${reason} | "${rec.rule}" | why: ${rec.why} | ${who}`;
  const log = path.join(root, RETIRED_LOG);
  const before = readText(log) || '';
  writeText(log, `${before}${redact(line, root, env)}\n`);
  try {
    fs.rmSync(path.join(root, rec.file), { force: true });
  } catch {}
}

/** Turn a reminder into a block (or back), by rewriting the record's `strength:` line. */
export function setStrength(root, rec, strength) {
  const file = path.join(root, rec.file);
  const fm = splitFrontmatter(readText(file) || '');
  if (!fm.has) return false;
  const raw = /^strength\s*:.*$/m.test(fm.raw)
    ? fm.raw.replace(/^strength\s*:.*$/m, `strength: ${strength}`)
    : `${fm.raw.replace(/\s+$/, '')}\nstrength: ${strength}`;
  writeText(file, `---\n${raw}\n---\n${fm.body}`);
  return true;
}
