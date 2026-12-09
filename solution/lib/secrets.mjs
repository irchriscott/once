// Finds text that looks like a secret, so once never writes one to disk.
//
// Nothing in this file prints a matched value, returns it to the model or stores it.
// Callers get the kind of secret ("a GitHub token"), never the secret.
//
// It reads the project's .env files for one purpose only: to refuse any text that
// contains one of their values. Those values stay inside this process.
import fs from 'node:fs';
import path from 'node:path';
import { readText, writeText, escapeRe } from './util.mjs';

const TOKEN_PATTERNS = [
  ['an API key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g],
  ['a Stripe key', /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g],
  ['a GitHub token', /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{30,}/g],
  ['a GitHub token', /\bgithub_pat_[A-Za-z0-9_]{30,}/g],
  ['a GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ['an npm token', /\bnpm_[A-Za-z0-9]{30,}/g],
  ['an AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['a Slack token', /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g],
  ['a Slack webhook', /hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/g],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['a Hugging Face token', /\bhf_[A-Za-z0-9]{30,}/g],
  ['a SendGrid key', /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g],
  ['a JSON Web Token', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['a URL with a password in it', /\b[a-z][a-z0-9+.-]*:\/\/[^\/\s:@]+:[^\/\s@]+@/gi],
  ['a bearer token', /\b[Bb]earer\s+[A-Za-z0-9._~+\/-]{20,}=*/g],
  ['a long hex string', /\b[0-9a-fA-F]{32,}\b/g],
];

// "password is hunter2", "token: abc123", "api key = ..."
const KEYWORD_VALUE =
  /\b(pass(?:word|wd|phrase|code)?|pwd|secret|token|api[ _-]?key|access[ _-]?key|private[ _-]?key|client[ _-]?secret|credentials?)\b["'`]?\s*(?:is|was|are|=|:|=>|->)\s*["'`]?([^\s"'`,;]{4,})/gi;

const NOT_A_VALUE =
  /^(x{3,}|\*{3,}|\.{3,}|redacted|removed|changeme|example|placeholder|your[-_]?\w*|none|null|undefined|true|false|stored|kept|required|missing|invalid|expired|rotated|needed|optional|unknown)$/i;

/** Could this be a value at all, rather than a reference to one, a name, a path or a piece of code? */
function couldBeValue(v) {
  if (/^(\$|<|\[|\{|process\.env|os\.environ|env\.|import\.meta)/i.test(v)) return false; // a reference, not a value
  if (NOT_A_VALUE.test(v)) return false;
  if (/[()]/.test(v)) return false; // code, such as getToken()
  if (/^[A-Z][A-Z0-9_]*$/.test(v)) return false; // the name of an environment variable
  if (/^\.{0,2}\//.test(v) || /^\.\w/.test(v)) return false; // a path, such as .env
  return true;
}

// Words that follow "the password is …" in a sentence about a password, not as the password itself.
const SAID_ABOUT_IT =
  /^(not|never|always|only|also|still|being|already|different|unique|hashed|salted|encrypted|managed|generated|provided|supplied|injected|loaded|defined|declared|configured|available|handled|shared|secret|private|public|protected|hidden|sensitive|correct|incorrect|wrong|valid|empty|blank|unset|absent|checked|compared|verified|validated|entered|typed|prompted|requested|reset|changed|updated|passed|taken|pulled|fetched|retrieved|found|located|saved|written|printed|logged|leaked|exposed|committed|pushed|something|whatever|anything|nothing|there|where|which|because|supposed|going|listed|documented|described|mentioned|given|shown|displayed|masked|deleted|cleared|created|assigned|issued|granted|revoked|disabled|enabled|allowed|forbidden|blocked|ignored|skipped|mocked|stubbed|faked|hard-?coded|case-sensitive|mandatory|temporary|permanent|simple|strong|longer|shorter|between|inside|outside|under|within|usually|normally|typically|currently|probably|likely|automatically|manually|randomly|securely|safely|per-\w+|one-time|single-use|base64\S*|bcrypt\S*|argon2\S*|sha-?\d+\S*|md5\S*)$/i;

/** After "password is": any word that is not plainly part of the sentence is taken for the password (`swordfish`, `1234`). */
function looksLikePassword(v) {
  if (!couldBeValue(v) || SAID_ABOUT_IT.test(v)) return false;
  return v.length >= 6 || /\d/.test(v);
}

function looksLikeCredential(v) {
  if (v.length < 6 || !couldBeValue(v)) return false;
  const digitAndLetter = /\d/.test(v) && /[A-Za-z]/.test(v);
  const symbols = /[^A-Za-z0-9_.\/-]/.test(v) && v.length >= 8;
  const mixedCase = /[a-z][A-Z]/.test(v) && v.length >= 12;
  return digitAndLetter || symbols || mixedCase;
}

function looksRandom(token) {
  const digits = (token.match(/\d/g) || []).length;
  const letters = (token.match(/[A-Za-z]/g) || []).length;
  const separators = (token.match(/[_-]/g) || []).length;
  return token.length >= 32 && digits >= 4 && letters >= 8 && separators <= 3;
}

// Names in a .env file whose values are secrets even when they are short.
const SECRETISH_NAME = /(KEY|SECRET|TOKEN|PASS|PWD|AUTH(?!OR)|CRED|PRIVATE|SIGNATURE|SALT|DSN|WEBHOOK|SESSION|COOKIE|CERT|LICEN[SC]E)/i;
// Stricter for the process environment, which is full of harmless names such as GIT_AUTHOR_NAME.
const SECRET_ENV_NAME = /(API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY|CREDENTIAL)/i;
const BENIGN_VALUE =
  /^(true|false|yes|no|on|off|null|none|undefined|development|production|staging|test|testing|local|localhost|debug|info|warn|warning|error|verbose|silent|utf-?8|\d+(\.\d+)*|(https?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/[^@]*)?)$/i;

function worthGuarding(key, value) {
  if (!value || BENIGN_VALUE.test(value)) return false;
  if (SECRETISH_NAME.test(key)) return value.length >= 4;
  return value.length >= 12 || (value.length >= 8 && /\d/.test(value) && /[A-Za-z]/.test(value));
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'vendor', '.venv', 'venv', 'target', '.next']);

/** The .env files of a project: the root and two folders down. Example files hold placeholders, so they are left out. */
function envFiles(root) {
  const found = [];
  const visit = (dir, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (found.length >= 30) return;
      if (e.isDirectory()) {
        if (depth < 2 && !SKIP_DIRS.has(e.name)) visit(path.join(dir, e.name), depth + 1);
      } else if (/^\.env(\..+)?$/.test(e.name) && !/\.(example|sample|template|dist|defaults)$/.test(e.name)) {
        found.push(path.join(dir, e.name));
      }
    }
  };
  visit(root, 0);
  return found;
}

const knownCache = new Map();

/** Values that must never be written down: what the .env files hold, and secret-looking environment variables. */
function knownValues(root, env = process.env) {
  if (knownCache.has(root)) return knownCache.get(root);
  const values = [];
  for (const file of root ? envFiles(root) : []) {
    let text = '';
    try {
      if (fs.statSync(file).size > 200_000) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
      if (!m) continue;
      let value = m[2].trim();
      const quoted = /^(["'])(.*)\1$/.exec(value);
      value = quoted ? quoted[2] : value.replace(/\s+#.*$/, '');
      if (worthGuarding(m[1], value)) values.push({ value, kind: `the value of ${m[1]} from ${path.basename(file)}` });
    }
  }
  for (const [name, value] of Object.entries(env)) {
    if (SECRET_ENV_NAME.test(name) && value && value.length >= 8 && !BENIGN_VALUE.test(value) && !/^[A-Za-z]:\\|^\//.test(value)) {
      values.push({ value, kind: `the value of the environment variable ${name}` });
    }
  }
  knownCache.set(root, values);
  return values;
}

const wholeWord = (value, flags = '') => new RegExp(`(?<![A-Za-z0-9])${escapeRe(value)}(?![A-Za-z0-9])`, flags);

/** Everything in `text` that looks like a secret. `match` stays inside the plugin: use kinds() for messages. */
export function scan(text, root, env = process.env) {
  const found = [];
  if (!text) return found;
  for (const [kind, re] of TOKEN_PATTERNS) for (const m of text.matchAll(re)) found.push({ kind, match: m[0] });
  for (const m of text.matchAll(KEYWORD_VALUE)) {
    const word = m[1].toLowerCase();
    const value = m[2].replace(/[.,:;!?)\]]+$/, ''); // the full stop that ends the sentence is not part of it
    if (looksLikeCredential(value) || (/^(pass|pwd)/.test(word) && looksLikePassword(value))) found.push({ kind: `a ${word} written out`, match: value });
  }
  for (const token of text.match(/[A-Za-z0-9_=-]{32,}/g) || []) {
    if (looksRandom(token)) found.push({ kind: 'a long random-looking string', match: token });
  }
  for (const { value, kind } of knownValues(root, env)) {
    // A short value (`DB_PASSWORD=admin`) counts as a word of its own, not as part of a longer one ("administrators").
    const whole = value.length < 8;
    if (whole ? wholeWord(value).test(text) : text.includes(value)) found.push({ kind, match: value, whole });
  }
  return found;
}

/** What was found, without the values: safe to show to the model and the person. */
export const kinds = (findings) => [...new Set(findings.map((f) => f.kind))];

/** The same text with every secret-looking part replaced. */
export function redact(text, root, env = process.env) {
  let out = String(text ?? '');
  for (const f of scan(out, root, env)) out = f.whole ? out.replace(wholeWord(f.match, 'g'), '[redacted]') : out.split(f.match).join('[redacted]');
  return out;
}

/**
 * Last line of defence: look through everything once keeps in the project and
 * replace anything secret-looking that got in another way (a shell command, a hand edit).
 * Returns the files it had to clean.
 */
export function sweepStore(root, env = process.env) {
  const cleaned = [];
  const visit = (rel) => {
    let entries = [];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) visit(child);
      else if (/\.(md|log|json)$/.test(e.name)) {
        const file = path.join(root, child);
        const text = readText(file);
        if (text == null) continue;
        const safe = redact(text, root, env);
        if (safe !== text) {
          writeText(file, safe);
          cleaned.push(child);
        }
      }
    }
  };
  visit('.claude/once');
  visit('.claude/rules/once');
  visit('.once'); // drafts waiting to be filed
  return cleaned;
}
