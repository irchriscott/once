// The `once` command: a plain-text view of what is kept, for people and for the tidy and why skills.
//
//   once list     every record: where it applies, when it ends, how strongly it is held
//   once check    what needs attention: ended rules, stale lines, duplicates, long files
//   once why X    the full story of one record, or of a retired one
//
// It only reads. Nothing here changes a file.
import path from 'node:path';
import { projectRoot, readText } from './util.mjs';
import { loadRecords, describeRecord, validateRecord, RETIRED_LOG, RULES_DIR, ONCE_DIR } from './records.mjs';
import { endedReason } from './probes.mjs';
import { findStale, findDuplicates, overBudget, CLAUDE_MD_BUDGET } from './stale.mjs';
import { loadProject } from './state.mjs';
import { scan, kinds } from './secrets.mjs';

function scopeOf(rec) {
  const parts = [];
  if (rec.paths.length) parts.push(`files: ${rec.paths.join(', ')}`);
  for (const w of rec.when) if (!w.error) parts.push(w.kind === 'run' ? `before: ${w.pattern}` : `prompt mentions: ${w.words.join(', ')}`);
  if (!parts.length) parts.push(rec.home === 'rules' ? 'every session' : 'only when its guard is hit');
  return parts.join('; ');
}

function list(root) {
  const records = loadRecords(root);
  if (!records.length) return `Nothing kept yet. Records go in ${RULES_DIR}/ and ${ONCE_DIR}/.`;
  const project = loadProject(root);
  return records
    .map((rec) => {
      const lines = [`${rec.slug}  (${rec.file})`, `  ${rec.rule}`, `  applies: ${scopeOf(rec)}`];
      const ends = rec.until.filter((p) => !p.error).map((p) => p.text);
      if (ends.length) lines.push(`  ends: ${ends.join(' or ')}`);
      if (rec.guard.length) {
        const strikes = project.strikes[rec.slug] || 0;
        const guards = rec.guard.filter((g) => !g.error).map((g) => `${g.kind} ${g.pattern}${g.text ? ` ${g.text}` : ''}`);
        const first = [...rec.after, ...rec.afterEdit.filter((c) => !c.error).map((c) => c.text)];
        lines.push(`  guard: ${guards.join(', ')}${first.length ? `, allowed after: ${first.join(' or ')}` : ''}  [${rec.strength}${strikes ? `, broken ${strikes}x` : ''}]`);
      }
      lines.push(`  ${rec.saidBy ? `said by ${rec.saidBy} on ${rec.date}` : `learned on ${rec.date}`}`);
      return lines.join('\n');
    })
    .join('\n\n');
}

function check(root) {
  const records = loadRecords(root);
  const project = loadProject(root);
  const out = [];
  const section = (title, items) => {
    if (items.length) out.push(`${title}\n${items.map((i) => `  - ${i}`).join('\n')}`);
  };

  section('Rules whose end condition is met (once retires these at the next session start)', records.flatMap((rec) => {
    const reason = rec.until.length ? endedReason(root, rec, project) : null;
    return reason ? [`${rec.file}: ${reason}`] : [];
  }));
  section('Instructions that point at code that moved', findStale(root, records).map((s) => `${s.file}:${s.line}: ${s.note}`));
  section('The same line in two places', findDuplicates(root).map((d) => `${d.a} and ${d.b}: "${d.text}"`));
  section(`CLAUDE.md files over ${CLAUDE_MD_BUDGET} lines`, overBudget(root).map((b) => `${b.file}: ${b.lines} lines`));
  section('Records that need fixing', records.flatMap((rec) => {
    const problems = validateRecord(rec, { others: records.filter((r) => r.file !== rec.file) });
    return problems.map((p) => `${rec.file}: ${p}`);
  }));
  section('Possible secrets in kept files (values not shown)', records.flatMap((rec) => {
    const found = scan(readText(path.join(root, rec.file)) || '', root);
    return found.length ? [`${rec.file}: ${kinds(found).join(', ')}`] : [];
  }));

  return out.length ? out.join('\n\n') : `All clean: ${records.length} record${records.length === 1 ? '' : 's'}, nothing stale, nothing duplicated.`;
}

function why(root, query) {
  if (!query) return 'Usage: once why <slug or word>';
  const q = query.toLowerCase();
  const out = [];
  for (const rec of loadRecords(root)) {
    if (rec.slug.includes(q) || rec.body.toLowerCase().includes(q)) out.push(`${rec.file}\n${describeRecord(rec)}`);
  }
  const retired = (readText(path.join(root, RETIRED_LOG)) || '').split('\n').filter((l) => l.toLowerCase().includes(q));
  if (retired.length) out.push(`Retired:\n${retired.join('\n')}`);
  return out.length ? out.join('\n\n') : `Nothing kept or retired mentions "${query}".`;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const root = projectRoot({}, env);
  const [command, ...rest] = argv;
  if (command === 'list') return list(root);
  if (command === 'check') return check(root);
  if (command === 'why') return why(root, rest.join(' '));
  return 'once: project memory for Claude Code.\n\n  once list        what is kept, where it applies and when it ends\n  once check       what needs attention: ended rules, stale lines, duplicates\n  once why <word>  the story of a record, kept or retired';
}
