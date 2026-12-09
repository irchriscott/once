// Helpers shared by every hook: paths, globs, git and small file operations.
// Node built-ins only, so the plugin needs no install step.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const toPosix = (p) => String(p).replace(/\\/g, '/');
export const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The folder Claude Code was started in: where CLAUDE.md and .claude/ live. */
export function projectRoot(input = {}, env = process.env) {
  return path.resolve(env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
}

/** Today's date as YYYY-MM-DD in local time. ONCE_TODAY overrides it in tests. */
export function today(env = process.env) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(env.ONCE_TODAY || '')) return env.ONCE_TODAY;
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A path with its symlinks resolved, as far as it exists: the rest (a file not written yet) is kept as it is. */
function realPath(p) {
  const rest = [];
  let current = p;
  for (let i = 0; i < 64; i++) {
    try {
      return path.join(fs.realpathSync(current), ...rest.reverse());
    } catch {}
    const parent = path.dirname(current);
    if (parent === current) break;
    rest.push(path.basename(current));
    current = parent;
  }
  return p;
}

const outside = (rel) => rel === '..' || rel.startsWith('../') || path.isAbsolute(rel);

/** A file's path relative to the project root, with forward slashes. Null when it is outside the project. */
export function relPath(root, file, cwd = root) {
  if (!file) return null;
  let f = String(file);
  // Git Bash on Windows writes C:\Users\me as /c/Users/me.
  if (process.platform === 'win32' && /^\/[a-zA-Z]\//.test(f)) f = `${f[1]}:${f.slice(2)}`;
  if (f === '~' || f.startsWith('~/')) return null; // the home folder, as the shell writes it
  const abs = path.resolve(cwd, f);
  let rel = toPosix(path.relative(root, abs));
  // The same folder can have two names (/tmp and /private/tmp on macOS, a symlinked checkout):
  // a file is only outside the project when it is outside under its real name too.
  if (outside(rel)) rel = toPosix(path.relative(realPath(root), realPath(abs)));
  if (rel === '') return '.';
  if (outside(rel)) return null;
  return rel;
}

export function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function exists(root, rel) {
  try {
    return fs.existsSync(path.join(root, rel));
  } catch {
    return false;
  }
}

/** Write a file in one step, so a hook that runs at the same time never reads half of it. */
export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    fs.writeFileSync(file, text);
  }
}

export function readJson(file, fallback) {
  const text = readText(file);
  if (text == null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/** Run git in the project. Never throws: a project without git just gets ok=false. */
export function git(root, args, { timeout = 4000 } = {}) {
  try {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout, windowsHide: true });
    return { ok: r.status === 0, out: (r.stdout || '').trim() };
  } catch {
    return { ok: false, out: '' };
  }
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'vendor', '.venv', 'venv', 'target', '.next', '__pycache__']);

function walk(root, limit = 20000) {
  const out = [];
  const queue = [''];
  while (queue.length && out.length < limit) {
    const dir = queue.shift();
    let entries = [];
    try {
      entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) queue.push(rel);
      } else out.push(rel);
    }
  }
  return out;
}

const fileLists = new Map();

/** Every file in the project that git tracks or would track. Falls back to walking the folder. */
export function listFiles(root) {
  if (fileLists.has(root)) return fileLists.get(root);
  let files;
  try {
    const r = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    files = r.status === 0 ? r.stdout.split('\0').filter(Boolean) : walk(root);
  } catch {
    files = walk(root);
  }
  fileLists.set(root, files);
  return files;
}

/** Turn a glob (`src/**`, `*.{ts,tsx}`, `docs/`) into a regular expression over forward-slash paths. */
export function globToRegExp(glob) {
  let g = toPosix(String(glob).trim()).replace(/^\.\//, '');
  if (g.endsWith('/')) g += '**';
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') {
        re += '(?:.*/)?'; // `**/` is zero or more folders
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{' && g.indexOf('}', i) > i) {
      const end = g.indexOf('}', i);
      re += `(?:${g.slice(i + 1, end).split(',').map(escapeRe).join('|')})`;
      i = end;
    } else re += escapeRe(c);
  }
  // Windows and macOS disks ignore case, so `SRC/Pricing` is the same folder as `src/pricing` there.
  return new RegExp(`^${re}$`, process.platform === 'win32' || process.platform === 'darwin' ? 'i' : '');
}

export const hasWildcard = (glob) => /[*?{]/.test(glob);

/** Does this project-relative path fall under the glob? A plain folder name covers everything inside it. */
export function matchPath(glob, rel) {
  const g = toPosix(String(glob).trim()).replace(/^\.\//, '').replace(/\/$/, '');
  if (!g || !rel) return false;
  if (globToRegExp(g).test(rel)) return true;
  if (!hasWildcard(g)) return globToRegExp(`${g}/**`).test(rel);
  // Like .gitignore: a pattern without a slash matches the file name at any depth.
  if (!g.includes('/')) return globToRegExp(g).test(rel.split('/').pop());
  return false;
}

/** The fixed folder part of a glob: `src/pricing/**` gives `src/pricing`. */
export function globPrefix(glob) {
  const g = toPosix(String(glob).trim()).replace(/^\.\//, '');
  const cut = g.search(/[*?{]/);
  if (cut === -1) return g.replace(/\/$/, '');
  return g.slice(0, cut).replace(/\/[^/]*$/, '').replace(/\/$/, '');
}

export const unique = (list) => [...new Set(list)];
