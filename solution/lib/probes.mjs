// Lifespans: every record may say when it ends (`until:`), and once checks that by itself.
// The checks are plain facts about the project (a date, a branch, a file), never a guess.
import path from 'node:path';
import { git, today, exists, readText, listFiles, matchPath, hasWildcard, escapeRe, unique } from './util.mjs';

const KINDS = ['date', 'branch-merged', 'file-exists', 'file-gone', 'file-has', 'file-lacks', 'tag-exists', 'manual'];

/** Read one `until:` line, such as `branch-merged redesign`. Returns { error } when it is not understood. */
export function parseProbe(text) {
  const m = /^([a-z-]+)\s+(.+)$/i.exec(String(text || '').trim());
  if (!m || !KINDS.includes(m[1].toLowerCase())) {
    return { error: `\`until: ${text}\` is not understood. Use one of: ${KINDS.map((k) => `\`${k} …\``).join(', ')}.` };
  }
  const kind = m[1].toLowerCase();
  const arg = m[2].trim();
  if (kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(arg)) return { error: `\`until: date\` needs a date as YYYY-MM-DD, not "${arg}".` };
  if (kind === 'file-has' || kind === 'file-lacks') {
    const parts = /^(\S+)\s+(.+)$/.exec(arg);
    if (!parts) return { error: `\`until: ${kind}\` needs a file and the text to look for, such as \`${kind} package.json moment\`.` };
    return { kind, file: parts[1], needle: parts[2], text: String(text).trim() };
  }
  return { kind, arg, text: String(text).trim() };
}

const refExists = (root, ref) => git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).ok;
const tipOf = (root, ref) => git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).out;
const isAncestor = (root, a, b) => git(root, ['merge-base', '--is-ancestor', a, b]).ok;
const short = (sha) => String(sha).slice(0, 7);

/** The branch work gets merged into: origin's default, else main or master. */
export function defaultBranch(root) {
  const head = git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (head.ok && head.out) {
    const name = head.out.replace(/^origin\//, '');
    return refExists(root, `refs/heads/${name}`) ? name : head.out;
  }
  for (const name of ['main', 'master', 'develop', 'trunk']) if (refExists(root, `refs/heads/${name}`)) return name;
  return null;
}

/**
 * Where the project stood when a record was written. `branch-merged` compares against this,
 * so a branch that simply has not moved yet is not mistaken for a merged one.
 * Short hashes only: nothing here is secret, and nothing else is stored.
 */
export function snapshotBaseline(root) {
  const base = {};
  const def = defaultBranch(root);
  if (def) base.default = tipOf(root, def).slice(0, 12);
  const head = tipOf(root, 'HEAD');
  if (head) base.head = head.slice(0, 12);
  return base;
}

/** Is every file the branch changed the same in the target as on the branch? Then its work landed there, as one squashed commit. */
function squashedInto(root, tip, target) {
  const fork = git(root, ['merge-base', tip, target]).out;
  if (!fork || fork === tip) return false; // no work of its own
  const files = git(root, ['diff', '--name-only', '-z', fork, tip]).out.split('\0').filter(Boolean);
  if (!files.length || files.length > 300) return false;
  return git(root, ['diff', '--quiet', tip, target, '--', ...files]).ok;
}

function branchMerged(root, name, rec, baseline = {}) {
  const def = defaultBranch(root);
  const current = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).out;
  // Merged means: reachable from the default branch, or from where we stand now (unless we stand on that branch).
  const targets = unique([def && def !== name ? def : null, current && current !== name ? 'HEAD' : null].filter(Boolean));
  const tips = [`refs/heads/${name}`, `refs/remotes/origin/${name}`].filter((r) => refExists(root, r)).map((r) => tipOf(root, r));
  const mention = new RegExp(`(^|[^\\w-])${escapeRe(name)}([^\\w-]|$)`, 'i');

  for (const target of targets) {
    let base = target === 'HEAD' ? baseline.head : baseline.default;
    if (base && !refExists(root, base)) base = null;
    if (!base && rec.date) base = git(root, ['rev-list', '-1', `--before=${rec.date}T00:00:00`, target]).out || null;
    const targetTip = tipOf(root, target);

    for (const tip of tips) {
      if (!isAncestor(root, tip, target)) {
        // A squash merge: git does not call the branch merged, but everything it changed is in the target.
        if (squashedInto(root, tip, target)) return `the changes of the branch \`${name}\` are all in \`${target === 'HEAD' ? current : target}\` (squash merge)`;
        continue;
      }
      // Already reachable when the rule was written: the branch has no work of its own yet.
      const fresh = base ? !isAncestor(root, tip, base) : tip !== targetTip;
      if (fresh) return `the branch \`${name}\` is merged (${short(tip)})`;
    }

    // The branch may be gone after the merge: look for the merge commit instead.
    const range = base ? [`${base}..${target}`] : rec.date ? [`--since=${rec.date}T00:00:00`, target] : null;
    if (range) {
      const log = git(root, ['log', '--merges', '--format=%h%x09%s', '-n', '200', ...range]);
      for (const line of log.out.split('\n')) {
        const [sha, subject = ''] = line.split('\t');
        if (sha && mention.test(subject)) return `a merge commit brought in \`${name}\` (${sha})`;
      }
    }
  }
  return null;
}

function anyFile(root, pattern) {
  if (!hasWildcard(pattern)) return exists(root, pattern);
  return listFiles(root).some((f) => matchPath(pattern, f) && exists(root, f));
}

/** Check one `until:` line. Returns the reason it is met, or null while the rule still holds. */
export function probeMet(root, probe, rec, baseline, env = process.env) {
  switch (probe.kind) {
    case 'date':
      return today(env) >= probe.arg ? `${probe.arg} has arrived` : null;
    case 'branch-merged':
      return branchMerged(root, probe.arg, rec, baseline);
    case 'file-exists':
      return anyFile(root, probe.arg) ? `\`${probe.arg}\` now exists` : null;
    case 'file-gone':
      return anyFile(root, probe.arg) ? null : `\`${probe.arg}\` no longer exists`;
    case 'file-has': {
      const text = readText(path.join(root, probe.file));
      return text != null && text.includes(probe.needle) ? `\`${probe.file}\` now contains "${probe.needle}"` : null;
    }
    case 'file-lacks': {
      const text = readText(path.join(root, probe.file));
      return text == null || !text.includes(probe.needle) ? `\`${probe.file}\` no longer contains "${probe.needle}"` : null;
    }
    case 'tag-exists':
      return git(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${probe.arg}`]).ok ? `the tag \`${probe.arg}\` exists` : null;
    default:
      return null; // `manual`: only a person can end it
  }
}

/** Has this record's end condition been met? Returns why, or null. */
export function endedReason(root, rec, project, env = process.env) {
  for (const probe of rec.until) {
    if (probe.error) continue;
    const reason = probeMet(root, probe, rec, project?.baselines?.[rec.slug], env);
    if (reason) return reason;
  }
  return null;
}
