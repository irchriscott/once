// What once has to remember besides the records themselves.
//
// Session notes live in the system temp folder and are thrown away: which reminders were
// already given in this conversation, what failed, what the current turn did.
//
// Project notes live in .claude/once/.local/state.json (ignored by git): how often a guarded
// rule was broken, where the project stood when a record was written, and which commands
// failed in more than one session. Commands are stored as short names without their
// arguments (see commandSignature), so nothing typed on a command line ends up here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { readJson, writeText } from './util.mjs';

export const newTurn = () => ({ signal: null, wrote: false, kept: [], passed: {}, fixed: null, asked: false });

function sessionFile(root, sessionId, env = process.env) {
  const base = env.ONCE_STATE_DIR || path.join(os.tmpdir(), 'once-plugin');
  const project = crypto.createHash('sha1').update(path.resolve(root)).digest('hex').slice(0, 12);
  const id = String(sessionId || 'no-session').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'no-session';
  return path.join(base, project, `${id}.json`);
}

export function loadSession(root, sessionId, env = process.env) {
  const saved = readJson(sessionFile(root, sessionId, env), {});
  return {
    surfaced: {}, // lessons already brought up in this conversation
    reminded: {}, // guarded rules already given their one reminder
    checked: {}, // new records already asked "is this the same subject as…?"
    flagged: {}, // commands already reported as failing session after session
    done: {}, // when a command some rule was waiting for last ran (`after:`)
    changed: {}, // per record: the files (and texts in them) some rule was waiting for that were changed (`after: edit`)
    pending: {}, // per file: what the edit that is under way will settle, once it has gone through
    lastEdit: 0, // when the code was last changed
    failures: [], // commands that failed: { signature, hash, nudged }
    staleKnown: [], // stale references already reported
    ...saved,
    turn: { ...newTurn(), ...(saved.turn || {}) },
  };
}

export function saveSession(root, sessionId, session, env = process.env) {
  try {
    writeText(sessionFile(root, sessionId, env), JSON.stringify(session));
  } catch {}
}

/** Session notes older than two days are of no use to anyone. */
export function pruneSessions(root, env = process.env) {
  const dir = path.dirname(sessionFile(root, 'x', env));
  try {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      if (Date.now() - fs.statSync(file).mtimeMs > 2 * 24 * 3600 * 1000) fs.rmSync(file, { force: true });
    }
  } catch {}
}

const projectFile = (root) => path.join(root, '.claude', 'once', '.local', 'state.json');

export function loadProject(root) {
  return { strikes: {}, baselines: {}, failures: {}, ...readJson(projectFile(root), {}) };
}

export function saveProject(root, project) {
  const file = projectFile(root);
  const empty = !Object.keys(project.strikes).length && !Object.keys(project.baselines).length && !Object.keys(project.failures).length;
  if (empty && !fs.existsSync(file)) return; // leave a project untouched until there is something to keep
  try {
    writeText(file, `${JSON.stringify(project, null, 2)}\n`);
    const ignore = path.join(root, '.claude', 'once', '.gitignore');
    if (!fs.existsSync(ignore)) writeText(ignore, '# once: notes for this machine only\n.local/\n');
  } catch {}
}
