// Runs every hook the way Claude Code does: `node hooks/once.mjs <event>` with JSON on stdin,
// against a throwaway git project.   Run with:  node --test solution/tests/once.test.mjs
//
// The fake secrets below are put together at run time, so this file holds nothing that looks like one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'once.mjs');
const TODAY = '2026-12-08';

function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'once-test-')));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'once-state-'));
  const sh = (...args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const read = (rel) => (fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf8') : null);
  const commit = (message) => {
    sh('add', '-A');
    sh('commit', '-q', '-m', message);
  };
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.name', 'Dana Tester');
  sh('config', 'user.email', 'dana@example.invalid');
  sh('config', 'commit.gpgsign', 'false');
  write('README.md', '# demo\n');
  write('src/pricing/page.js', 'export const price = 1;\n');
  commit('start');

  let session = 's1';
  const hook = (event, input = {}, extraEnv = {}) => {
    const env = { ...process.env, ONCE_STATE_DIR: state, ONCE_TODAY: TODAY, ONCE_DEBUG: '1', ...extraEnv };
    delete env.CLAUDE_PROJECT_DIR;
    const r = spawnSync('node', [HOOK, event], { input: JSON.stringify({ session_id: session, cwd: root, ...input }), encoding: 'utf8', env });
    assert.equal(r.stderr, '', `hook ${event} wrote to stderr`);
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  const edit = (file, content) => hook('pre-tool', { tool_name: 'Write', tool_input: { file_path: path.join(root, file), content } });
  const bash = (command) => hook('pre-tool', { tool_name: 'Bash', tool_input: { command } });
  /** Write a record the way Claude would: checked before, noted after. */
  const keep = (file, content) => {
    const verdict = edit(file, content);
    assert.equal(verdict, null, `record refused: ${verdict?.hookSpecificOutput?.permissionDecisionReason}`);
    write(file, content);
    return hook('post-tool', { tool_name: 'Write', tool_input: { file_path: path.join(root, file), content } });
  };
  return { root, sh, write, read, commit, hook, edit, bash, keep, newSession: (id) => (session = id) };
}

const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason || '';
const denied = (out) => out?.hookSpecificOutput?.permissionDecision === 'deny';
const added = (out) => out?.hookSpecificOutput?.additionalContext || '';

const record = ({ meta = '', rule, why = 'the redesign rewrites this page, so edits made now would be lost.', by = `Said by Dana on ${TODAY}.` }) =>
  `${meta ? `---\n${meta}\n---\n` : ''}${rule}\n\nWhy: ${why}\n${by}\n`;

const FREEZE = record({
  meta: 'paths:\n  - "src/pricing/**"\nuntil: branch-merged redesign\nguard:\n  - edit src/pricing/**',
  rule: 'Leave the pricing page alone until the redesign branch is merged.',
});

// ── never keep a secret ──────────────────────────────────────────────────────

test('a token never reaches CLAUDE.md, and the refusal does not repeat it', () => {
  const p = project();
  const token = `ghp_${'A1b2C3d4'.repeat(5)}`;
  const out = p.edit('CLAUDE.md', `# Project\n\nDeploy with the token ${token}\n`);
  assert.ok(denied(out));
  assert.match(reason(out), /GitHub token/);
  assert.ok(!reason(out).includes(token));
});

test('a value from .env is refused wherever it is written, by name', () => {
  const p = project();
  const canary = `canary-${'x9'.repeat(6)}`;
  p.write('.env', `PORT=3000\nNODE_ENV=production\nPAYMENTS_SIGNING=${canary}\n`);
  const out = p.edit('.claude/rules/once/payments.md', record({ rule: `Sign payment calls with ${canary}.`, why: 'the gateway rejects unsigned calls.' }));
  assert.ok(denied(out));
  assert.match(reason(out), /the value of PAYMENTS_SIGNING from \.env/);
  assert.ok(!reason(out).includes(canary));
  // Harmless .env values (a port, an environment name) do not get in the way.
  assert.equal(p.edit('CLAUDE.md', '# Project\n\nThe dev server runs on port 3000 and we deploy to production on Fridays.\n'), null);
});

test('a password written out in words is refused; saying where it lives is fine', () => {
  const p = project();
  assert.ok(denied(p.edit('CLAUDE.md', 'The staging password is hunter2 for now.\n')));
  assert.equal(p.edit('CLAUDE.md', 'The staging password is in `.env` as STAGING_PASSWORD.\n'), null);
  // A password made of an ordinary word, or a short one with a digit, is still a password.
  assert.ok(denied(p.edit('CLAUDE.md', 'The admin password is swordfish.\n')));
  assert.ok(denied(p.edit('.once/admin-login.md', record({ rule: 'Log in to the admin panel with password: r00t', why: 'the seed script creates that account.' }))));
  for (const fine of [
    'The admin password is different on staging and is rotated monthly.',
    'The password is always hashed with bcrypt before it is stored.',
    'Password: required, at least 12 characters.',
    'Passwords are never logged. The reset token is refreshed every hour.',
  ]) assert.equal(p.edit('CLAUDE.md', `${fine}\n`), null, fine);
});

test('a secret that got into the store another way is replaced at the end of the turn', () => {
  const p = project();
  const key = `sk-${'q7Zp'.repeat(8)}`;
  p.write('.claude/once/deploy.md', record({ meta: 'when:\n  - run deploy', rule: `Deploy with ${key}.`, why: 'ci needs it.' }));
  const out = p.hook('stop', {});
  assert.match(out.systemMessage, /looked like a secret/);
  assert.ok(!p.read('.claude/once/deploy.md').includes(key));
  assert.match(p.read('.claude/once/deploy.md'), /\[redacted\]/);
});

test('a failed command is remembered by its name only, never with its arguments', () => {
  const p = project();
  p.hook('tool-failed', { tool_name: 'Bash', tool_input: { command: 'npm publish --otp=hunter2secret' }, error: 'Exit code 1' });
  const state = p.read('.claude/once/.local/state.json');
  assert.match(state, /"npm publish"/);
  assert.ok(!state.includes('hunter2secret'));
  assert.match(p.read('.claude/once/.gitignore'), /\.local\//);
});

// ── remember what was agreed, and why ────────────────────────────────────────

test('a record needs the rule, the reason, who and when', () => {
  const p = project();
  const out = p.edit('.claude/rules/once/package-manager.md', 'Use pnpm.\n');
  assert.ok(denied(out));
  assert.match(reason(out), /Why:/);
  assert.match(reason(out), /Said by <name> on/);
  assert.equal(p.edit('.claude/rules/once/package-manager.md', record({ rule: 'Use pnpm, not npm.', why: 'the lockfile is pnpm-lock.yaml.' })), null);
});

test('something that sounds temporary must say when it ends', () => {
  const p = project();
  const out = p.edit('.claude/rules/once/freeze.md', record({ rule: 'Do not touch the checkout flow for now.' }));
  assert.match(reason(out), /sounds temporary/);
});

test('a record lands in the home that brings it back at the right moment', () => {
  const p = project();
  const lesson = record({ rule: 'Run the tests with pnpm.', why: 'npm cannot resolve the workspace.', by: `Learned on ${TODAY}.` });
  assert.match(reason(p.edit('.claude/once/tests.md', lesson)), /needs a `when:` or a `guard:`/);
  assert.match(reason(p.edit('.claude/rules/once/tests.md', `---\nwhen:\n  - run npm test\n---\n${lesson}`)), /belongs in `\.claude\/once\/`/);
  assert.equal(p.edit('.claude/once/tests.md', `---\nwhen:\n  - run npm test\n---\n${lesson}`), null);
});

// ── keep the instructions clean ──────────────────────────────────────────────

test('a second record about the same subject is refused in favour of editing the first', () => {
  const p = project();
  p.keep('.claude/rules/once/package-manager.md', record({ rule: 'Use npm for installs and scripts.', why: 'it ships with node.' }));
  const similar = record({ rule: 'Use pnpm for installs and scripts.', why: 'the workspace needs it.' });
  const out = p.edit('.claude/rules/once/use-pnpm.md', similar);
  assert.ok(denied(out));
  assert.match(reason(out), /same subject as \.claude\/rules\/once\/package-manager\.md/);
  assert.equal(p.edit('.claude/rules/once/use-pnpm.md', similar), null, 'asked once: Claude decides whether it is a different subject');
  // The same sentence again is not a judgement call.
  const copy = record({ rule: 'Use npm for all installs and scripts.', why: 'it ships with node.' });
  assert.match(reason(p.edit('.claude/rules/once/npm.md', copy)), /says nearly the same/);
  assert.match(reason(p.edit('.claude/rules/once/npm.md', copy)), /says nearly the same/);
});

test('after a record is kept, older lines on the same subject are pointed out', () => {
  const p = project();
  p.write('CLAUDE.md', '# Project\n\n- Install dependencies with npm install\n- Tests live in tests/\n');
  const out = p.keep('.claude/rules/once/package-manager.md', record({ rule: 'Install dependencies with pnpm install, never npm.', why: 'the lockfile is pnpm-lock.yaml.' }));
  assert.match(added(out), /CLAUDE\.md:3: - Install dependencies with npm install/);
  assert.match(added(out), /never leave both/);
  assert.match(out.systemMessage, /once kept: \.claude\/rules\/once\/package-manager\.md/);
});

// ── know when a rule stops applying ──────────────────────────────────────────

test('a rule with a date ends on that date, and leaves a trace', () => {
  const p = project();
  p.write('.claude/rules/once/code-freeze.md', record({ meta: 'until: date 2026-12-05', rule: 'No merges to main during the release freeze.', why: 'the release is being cut.' }));
  const out = p.hook('session-start', { source: 'startup' });
  assert.equal(p.read('.claude/rules/once/code-freeze.md'), null);
  assert.match(added(out), /Retired just now, because 2026-12-05 has arrived/);
  assert.match(out.systemMessage, /retired/);
  assert.match(p.read('.claude/once/retired.log'), /code-freeze \| ended because 2026-12-05 has arrived/);
});

test('"until the release ships": the rule holds until the release tag exists, then ends by itself', () => {
  const p = project();
  p.write('.claude/rules/once/release-freeze.md', record({ meta: 'until: tag-exists v2.0.0', rule: 'No dependency upgrades until the release ships.', why: 'the release candidate is being tested.' }));
  p.hook('session-start', { source: 'startup' });
  assert.ok(p.read('.claude/rules/once/release-freeze.md'), 'no tag yet: still in force');

  p.sh('tag', 'v2.0.0');
  const out = p.hook('session-start', { source: 'startup' });
  assert.equal(p.read('.claude/rules/once/release-freeze.md'), null);
  assert.match(added(out), /the tag `v2\.0\.0` exists/);
  assert.match(p.read('.claude/once/retired.log'), /release-freeze \| ended because the tag `v2\.0\.0` exists/);
});

test('"until the branch is merged" holds while the branch is unmerged, and ends when it lands', () => {
  const p = project();
  p.keep('.claude/rules/once/pricing-freeze.md', FREEZE);
  p.hook('session-start', { source: 'startup' });
  assert.ok(p.read('.claude/rules/once/pricing-freeze.md'), 'no branch yet: still in force');

  p.sh('branch', 'redesign');
  p.hook('session-start', { source: 'startup' });
  assert.ok(p.read('.claude/rules/once/pricing-freeze.md'), 'a branch with no work of its own is not a merged branch');

  p.sh('checkout', '-q', 'redesign');
  p.write('src/pricing/new.js', 'export const v2 = true;\n');
  p.commit('redesign the pricing page');
  p.hook('session-start', { source: 'startup' });
  assert.ok(p.read('.claude/rules/once/pricing-freeze.md'), 'standing on the unmerged branch: still in force');

  p.sh('checkout', '-q', 'main');
  p.sh('merge', '-q', '--no-ff', 'redesign', '-m', "Merge branch 'redesign'");
  const out = p.hook('session-start', { source: 'startup' });
  assert.equal(p.read('.claude/rules/once/pricing-freeze.md'), null);
  assert.match(added(out), /the branch `redesign` is merged/);
});

test('a merged branch that was deleted afterwards is still recognised', () => {
  const p = project();
  p.keep('.claude/rules/once/pricing-freeze.md', FREEZE);
  p.sh('checkout', '-q', '-b', 'redesign');
  p.write('src/pricing/new.js', 'export const v2 = true;\n');
  p.commit('redesign');
  p.sh('checkout', '-q', 'main');
  p.sh('merge', '-q', '--no-ff', 'redesign', '-m', 'Merge pull request #7 from acme/redesign');
  p.sh('branch', '-q', '-D', 'redesign');
  const out = p.hook('prompt', { prompt: 'update the pricing copy' });
  assert.match(added(out), /a merge commit brought in `redesign`/);
});

test('an instruction that points at code that moved is noticed, with where it went', () => {
  const p = project();
  p.write('src/auth/login.js', 'export function login() {}\n');
  p.write('package.json', JSON.stringify({ scripts: { test: 'node --test', 'test:e2e': 'node e2e.js' } }));
  p.write('CLAUDE.md', '# Project\n\n- Auth starts in `src/auth/login.js`.\n- Run `npm run test:unit` before pushing.\n- New components go in `src/components/Button.jsx` style files.\n');
  p.commit('add auth');
  assert.ok(!added(p.hook('session-start', { source: 'startup' })).includes('src/auth/login.js'), 'nothing moved yet');

  p.sh('mv', 'src/auth', 'src/identity');
  p.commit('move auth to identity');
  const out = p.hook('session-start', { source: 'startup' });
  assert.match(added(out), /CLAUDE\.md:3 says `src\/auth\/login\.js` no longer exists; it moved to `src\/identity\/login\.js`/);
  assert.match(added(out), /`npm run test:unit` is not a script in package\.json \(closest: `test`, `test:e2e`\)/);
  assert.ok(!added(out).includes('Button.jsx'), 'a path that never existed is an example, not a stale line');
});

test('code moved during the session is caught before the turn ends', () => {
  const p = project();
  p.write('scripts/build.sh', 'echo build\n');
  p.write('CLAUDE.md', '# Project\n\nBuild with `scripts/build.sh`.\n');
  p.commit('add build script');
  p.hook('session-start', { source: 'startup' });
  p.hook('prompt', { prompt: 'move the scripts into tools' });
  p.sh('mv', 'scripts', 'tools');
  const out = p.hook('post-tool', { tool_name: 'Bash', tool_input: { command: 'git mv scripts tools' }, tool_response: {} });
  assert.match(added(out), /`scripts\/build\.sh` no longer exists; it moved to `tools\/build\.sh`/);
  assert.equal(p.hook('stop', {}), null, 'reported once, not twice');
});

// ── apply a rule only where it belongs ───────────────────────────────────────

test('a record kept for a kind of task comes up when the prompt is about that task, and only then', () => {
  const p = project();
  p.keep('.claude/once/migrations.md', record({ meta: 'when:\n  - prompt migration, schema change', rule: 'Never edit a migration that has already run; add a new one.', why: 'production has applied the old ones.' }));
  const start = added(p.hook('session-start', { source: 'startup' }));
  assert.match(start, /brought up only at their moment: migrations/);
  assert.ok(!start.includes('Never edit a migration'), 'the rule itself stays out of context until its moment');
  assert.equal(p.hook('prompt', { prompt: 'fix the typo in the footer' }), null);
  const out = p.hook('prompt', { prompt: 'add a migration for the users table' });
  assert.match(added(out), /Never edit a migration that has already run/);
  assert.match(added(out), /Said by Dana on 2026-12-08/);
  assert.equal(p.hook('prompt', { prompt: 'and one more migration for orders' }), null, 'once per conversation');
});

// ── learn from what went wrong ───────────────────────────────────────────────

test('a lesson is brought back just before the command that failed last time', () => {
  const p = project();
  p.keep('.claude/once/run-tests.md', record({ meta: 'when:\n  - run npm test', rule: 'Run the tests with `pnpm test --run`. `npm test` fails here.', why: 'this is a pnpm workspace.', by: `Learned on ${TODAY}.` }));
  p.newSession('s2');
  p.hook('session-start', { source: 'startup' });
  assert.equal(p.bash('pnpm test --run'), null);
  const out = p.bash('cd web && npm test -- --watch=false');
  assert.ok(denied(out));
  assert.match(reason(out), /Run the tests with `pnpm test --run`/);
  assert.match(reason(out), /Learned on 2026-12-08/);
  assert.equal(p.bash('npm test'), null, 'said once; a second try goes through');
});

test('a command that works after a different one failed is offered as something to keep', () => {
  const p = project();
  p.hook('prompt', { prompt: 'run the tests' });
  p.hook('tool-failed', { tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1' });
  assert.equal(p.hook('post-tool', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: {} }), null);
  const out = p.hook('post-tool', { tool_name: 'Bash', tool_input: { command: 'pnpm test --run' }, tool_response: {} });
  assert.match(added(out), /`npm test` failed earlier and this command worked/);
  assert.match(added(out), /when: run npm test/);
  const end = p.hook('stop', {});
  assert.equal(end.decision, 'block');
  assert.match(end.reason, /`npm test` failed and a different command worked/);
  assert.equal(p.hook('stop', { stop_hook_active: true }), null, 'asked once, never in a loop');
});

test('re-running the same command after fixing the code is not a lesson', () => {
  const p = project();
  p.hook('prompt', { prompt: 'make the tests pass' });
  p.hook('tool-failed', { tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1' });
  assert.equal(p.hook('post-tool', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: {} }), null);
  assert.equal(p.hook('stop', {}), null);
});

test('a command that keeps failing across sessions is flagged as an instruction waiting to be written', () => {
  const p = project();
  const failed = { tool_name: 'Bash', tool_input: { command: 'make db-reset' }, error: 'Exit code 2' };
  assert.equal(p.hook('tool-failed', failed), null);
  p.newSession('s2');
  assert.match(added(p.hook('tool-failed', failed)), /`make db-reset` has now failed in 2 sessions/);
});

// ── stop a rule being broken again ───────────────────────────────────────────

test('a guarded rule: one reminder, one breach, then a block that survives the session', () => {
  const p = project();
  p.keep('.claude/rules/once/pricing-freeze.md', FREEZE);
  p.hook('prompt', { prompt: 'tidy up the pricing page' });
  const target = { tool_name: 'Edit', tool_input: { file_path: path.join(p.root, 'src/pricing/page.js'), old_string: '1', new_string: '2' } };

  const first = p.hook('pre-tool', target);
  assert.ok(denied(first));
  assert.match(reason(first), /stopped once as a reminder/);
  assert.match(reason(first), /Why: the redesign rewrites this page/);
  assert.match(reason(first), /Said by Dana on 2026-12-08/);

  assert.equal(p.hook('pre-tool', target), null, 'insisting goes through once, and is counted');
  assert.equal(p.bash('sed -i s/1/2/ src/pricing/page.js'), null, 'same turn, same decision');
  assert.equal(p.hook('pre-tool', { tool_name: 'Edit', tool_input: { file_path: path.join(p.root, 'README.md'), old_string: 'demo', new_string: 'x' } }), null);

  p.newSession('s2');
  p.hook('session-start', { source: 'startup' });
  p.hook('prompt', { prompt: 'change the price' });
  const again = p.hook('pre-tool', target);
  assert.ok(denied(again));
  assert.match(reason(again), /once: blocked/);
  assert.match(reason(again), /only they can lift it/);
  assert.match(p.read('.claude/rules/once/pricing-freeze.md'), /^strength: block$/m);
  assert.ok(denied(p.bash('echo "export const price = 3" > src/pricing/page.js')), 'no way round through the shell');
  assert.equal(p.bash('cat src/pricing/page.js'), null, 'reading is not breaking');
});

test('a guard on a command, set to block from the start', () => {
  const p = project();
  p.write('CLAUDE.md', '# Project\n\n- Use pnpm. Never run npm install.\n');
  p.keep('.claude/once/no-npm-install.md', record({ meta: 'guard:\n  - run npm install\n  - run npm i\nstrength: block', rule: 'Never run npm install; use pnpm install.', why: 'npm rewrites the lockfile and breaks CI. Broken twice already.' }));
  assert.ok(denied(p.bash('npm install lodash')));
  assert.ok(denied(p.bash('cd web && npm i')));
  assert.equal(p.bash('pnpm install'), null);
  assert.equal(p.bash('npm info lodash'), null);
});

test('a guard on text: the forbidden thing cannot be added, but existing code can still be edited', () => {
  const p = project();
  p.write('src/cart/cart.js', 'export function total(items) {\n  console.log(items);\n  return 0;\n}\n');
  p.keep('.claude/once/no-console-log.md', record({ meta: 'guard:\n  - add src/** console.log(\nstrength: block', rule: 'No console.log in src; use the logger.', why: 'console output ends up in the production logs. Broken twice.' }));
  const file = path.join(p.root, 'src/cart/cart.js');
  assert.ok(denied(p.hook('pre-tool', { tool_name: 'Edit', tool_input: { file_path: file, old_string: 'return 0;', new_string: 'console.log("total");\n  return 0;' } })));
  assert.ok(denied(p.edit('src/cart/new.js', 'console.log("hi");\n')));
  assert.equal(p.hook('pre-tool', { tool_name: 'Edit', tool_input: { file_path: file, old_string: 'return 0;', new_string: 'return 1;' } }), null);
  assert.equal(p.hook('pre-tool', { tool_name: 'Edit', tool_input: { file_path: file, old_string: 'console.log(items);', new_string: 'console.log(items.length);' } }), null, 'not adding one');
  assert.equal(p.edit('tests/x.test.js', 'console.log("fine outside src");\n'), null);
});

test('"always run X before Y": Y is blocked until X has run since the last change', () => {
  const p = project();
  p.keep('.claude/once/lint-before-commit.md', record({ meta: 'guard:\n  - run git commit\nafter: npm run lint\nstrength: block', rule: 'Run the linter before every commit.', why: 'CI rejects unlinted commits. Forgotten twice.' }));
  p.hook('prompt', { prompt: 'commit this' });
  const first = p.bash('git commit -m "wip"');
  assert.ok(denied(first));
  assert.match(reason(first), /allowed once `npm run lint` has run successfully/);

  p.hook('post-tool', { tool_name: 'Bash', tool_input: { command: 'npm run lint' }, tool_response: {} });
  assert.equal(p.bash('git add -A && git commit -m "wip"'), null);

  p.hook('post-tool', { tool_name: 'Edit', tool_input: { file_path: path.join(p.root, 'src/pricing/page.js'), old_string: '1', new_string: '2' } });
  assert.ok(denied(p.bash('git commit -m "more"')), 'the code changed, so the linter has to run again');

  p.hook('post-tool', { tool_name: 'Bash', tool_input: { command: 'npm run lint' }, tool_response: { exitCode: 1 } });
  assert.ok(denied(p.bash('git commit -m "more"')), 'a failed lint run does not count');
});

test('a record written with markdown emphasis is still read correctly', () => {
  const p = project();
  const text = `---\npaths:\n  - "src/cart/**"\n---\nFormat every price with formatPrice.\n\n**Why:** hand-rolled formatting broke the invoices.\n- Said by Dana on ${TODAY}.\n`;
  assert.equal(p.edit('.claude/rules/once/price-format.md', text), null);
});

test('a guard ends with its rule: once the condition is met, the action is free again', () => {
  const p = project();
  p.write('.claude/rules/once/freeze.md', record({ meta: 'until: date 2026-12-01\nguard:\n  - edit src/pricing/**\nstrength: block', rule: 'Leave the pricing page alone until December.', why: 'the campaign is running.' }));
  assert.equal(p.edit('src/pricing/page.js', 'export const price = 2;\n'), null);
  assert.equal(p.read('.claude/rules/once/freeze.md'), null);
});

// ── the nudges that make keeping happen ──────────────────────────────────────

test('a decision said in passing gets a nudge, with the lines it may replace, and a last check at the end', () => {
  const p = project();
  p.write('CLAUDE.md', '# Project\n\n- Format dates with moment everywhere\n');
  const out = p.hook('prompt', { prompt: "fix the footer year. also from now on let's stick with date-fns to format dates, moment is too heavy" });
  assert.match(added(out), /may hold something to keep/);
  assert.match(added(out), /CLAUDE\.md:3: - Format dates with moment everywhere/);
  const end = p.hook('stop', {});
  assert.equal(end.decision, 'block');
  assert.match(end.reason, /nothing was kept/);
});

test('an ordinary request is left alone', () => {
  const p = project();
  assert.equal(p.hook('prompt', { prompt: 'rename the variable total to sum in cart.js' }), null);
  assert.equal(p.hook('stop', {}), null);
  // Asking about a rule is not stating one.
  assert.equal(p.hook('prompt', { prompt: 'why do we never use npm in this repo?' }), null);
  assert.equal(p.hook('stop', {}), null);
});

// ── drafts: Claude writes to .once/, once files it under .claude/ ────────────

test('a draft in .once/ is filed in the home it belongs in, and the draft is gone', () => {
  const p = project();
  const out = p.keep('.once/pricing-freeze.md', FREEZE);
  assert.match(added(out), /Kept: \.claude\/rules\/once\/pricing-freeze\.md/);
  assert.equal(out.systemMessage, 'once kept: .claude/rules/once/pricing-freeze.md');
  assert.equal(p.read('.claude/rules/once/pricing-freeze.md'), FREEZE);
  assert.equal(fs.existsSync(path.join(p.root, '.once')), false, 'nothing is left in .once/');
  assert.match(reason(p.edit('src/pricing/page.js', 'export const price = 2;\n')), /a kept rule covers this/, 'the filed record is in force');

  const lesson = record({ meta: 'when:\n  - run npm test', rule: 'Run the tests with pnpm.', why: 'npm cannot resolve the workspace.', by: `Learned on ${TODAY}.` });
  p.keep('.once/running-tests.md', lesson);
  assert.equal(p.read('.claude/once/running-tests.md'), lesson, 'a record with `when:` goes where once brings it up');
  assert.equal(p.read('.claude/rules/once/running-tests.md'), null);
});

test('changing a record through a draft replaces it, also when that moves it', () => {
  const p = project();
  p.keep('.once/package-manager.md', record({ meta: 'when:\n  - run npm install', rule: 'Use pnpm to install packages.', why: 'the lockfile is a pnpm lockfile.' }));
  assert.ok(p.read('.claude/once/package-manager.md'));
  const always = record({ rule: 'Use pnpm for everything in this project, never npm.', why: 'the lockfile is a pnpm lockfile.' });
  const out = p.keep('.once/package-manager.md', always);
  assert.match(added(out), /Updated: \.claude\/rules\/once\/package-manager\.md/);
  assert.equal(p.read('.claude/rules/once/package-manager.md'), always);
  assert.equal(p.read('.claude/once/package-manager.md'), null, 'the old copy does not stay behind');
});

test('a record is retired by a draft that says why, and only if it exists', () => {
  const p = project();
  p.keep('.once/pricing-freeze.md', FREEZE);
  assert.match(reason(p.edit('.once/no-such-record.md', 'retire: it is over\n')), /no record named `no-such-record`.*pricing-freeze/s);
  assert.match(reason(p.edit('.once/pricing-freeze.md', 'retire:\n')), /say why it ends/);
  const out = p.keep('.once/pricing-freeze.md', 'retire: the redesign was cancelled\n');
  assert.match(added(out), /Retired: "Leave the pricing page alone/);
  assert.equal(p.read('.claude/rules/once/pricing-freeze.md'), null);
  assert.match(p.read('.claude/once/retired.log'), /pricing-freeze \| ended because the redesign was cancelled/);
  assert.equal(fs.existsSync(path.join(p.root, '.once')), false);
  assert.equal(p.edit('src/pricing/page.js', 'export const price = 2;\n'), null, 'its guard is gone with it');
});

test('a draft is held to the same standard as a record', () => {
  const p = project();
  assert.match(reason(p.edit('.once/package-manager.md', 'Use pnpm.\n')), /Why:/);
  assert.match(reason(p.edit('.once/Package Manager.md', record({ rule: 'Use pnpm for everything.' }))), /kebab-case/);
  assert.match(reason(p.edit('.once/both.md', record({ meta: 'paths:\n  - "src/**"\nwhen:\n  - run npm test', rule: 'Use pnpm for everything.' }))), /either `paths:`.*or `when:`/);
  const canary = `canary-${'q7'.repeat(6)}`;
  p.write('.env', `PAYMENTS_SIGNING=${canary}\n`);
  const leaked = p.edit('.once/payments.md', record({ rule: `Sign payment calls with ${canary}.`, why: 'the gateway rejects unsigned calls.' }));
  assert.ok(denied(leaked));
  assert.match(reason(leaked), /the value of PAYMENTS_SIGNING from \.env/);
  assert.ok(!reason(leaked).includes(canary));
});

test('a draft that was written but never filed is filed at the next chance', () => {
  const p = project();
  p.write('.once/package-manager.md', record({ rule: 'Use pnpm for everything in this project, never npm.', why: 'the lockfile is a pnpm lockfile.' }));
  const out = p.hook('stop', {});
  assert.match(out.systemMessage, /kept: \.claude\/rules\/once\/package-manager\.md/);
  assert.ok(p.read('.claude/rules/once/package-manager.md'));
  assert.equal(fs.existsSync(path.join(p.root, '.once')), false);

  p.newSession('s2');
  p.write('.once/date-library.md', record({ rule: 'Use date-fns for dates.', why: 'moment is too heavy for the storefront.' }));
  assert.match(added(p.hook('session-start', { source: 'startup' })), /Kept: \.claude\/rules\/once\/date-library\.md/);
  assert.ok(p.read('.claude/rules/once/date-library.md'));
});

test('a draft that is not good enough stays put, and the turn does not end without saying so', () => {
  const p = project();
  p.hook('prompt', { prompt: 'fix the footer' });
  p.write('.once/package-manager.md', 'Use pnpm.\n');
  const out = p.hook('stop', {});
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /\.once\/package-manager\.md is not kept yet/);
  assert.equal(p.read('.claude/rules/once/package-manager.md'), null);
  assert.equal(p.hook('stop', { stop_hook_active: true }), null, 'asked once, never in a loop');
});

// ── never in the way ─────────────────────────────────────────────────────────

test('odd or broken input never crashes a hook and never blocks anything', () => {
  const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'once-nogit-'))); // not a git project
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'once-state-'));
  const env = { ...process.env, ONCE_STATE_DIR: state, ONCE_TODAY: TODAY, ONCE_DEBUG: '1' };
  delete env.CLAUDE_PROJECT_DIR;
  const raw = (event, stdin) => spawnSync('node', [HOOK, event], { input: stdin, encoding: 'utf8', env, cwd: plain });
  const inputs = [
    '',
    'not json',
    '{}',
    JSON.stringify({ cwd: plain }),
    JSON.stringify({ cwd: plain, session_id: '../../etc', prompt: 42, tool_name: 'Bash', tool_input: null }),
    JSON.stringify({ cwd: plain, tool_name: 'Bash', tool_input: { command: '' } }),
    JSON.stringify({ cwd: plain, tool_name: 'Bash', tool_input: { command: 'echo "unclosed && ( | ; > ' } }),
    JSON.stringify({ cwd: plain, tool_name: 'Edit', tool_input: {} }),
    JSON.stringify({ cwd: plain, tool_name: 'Write', tool_input: { file_path: path.join(os.tmpdir(), 'elsewhere.txt'), content: 'x' } }),
    JSON.stringify({ cwd: plain, tool_name: 'Write', tool_input: { file_path: 'src\\win\\style.js', content: 'x' } }),
    JSON.stringify({ cwd: plain, tool_name: 'MultiEdit', tool_input: { file_path: 'a.js', edits: 'nope' } }),
    JSON.stringify({ cwd: plain, tool_name: 'Read', tool_input: { file_path: 'a.js' } }),
    JSON.stringify({ cwd: plain, prompt: 'x'.repeat(200_000) }),
  ];
  for (const event of ['session-start', 'prompt', 'pre-tool', 'post-tool', 'tool-failed', 'stop', 'no-such-event']) {
    for (const stdin of inputs) {
      const r = raw(event, stdin);
      assert.equal(r.status, 0, `${event} exited ${r.status} on ${stdin.slice(0, 60)}`);
      assert.equal(r.stderr, '', `${event} on ${stdin.slice(0, 60)}: ${r.stderr}`);
      if (r.stdout) {
        const out = JSON.parse(r.stdout);
        assert.notEqual(out.hookSpecificOutput?.permissionDecision, 'deny', `${event} denied ${stdin.slice(0, 60)}`);
        assert.notEqual(out.decision, 'block', `${event} blocked on ${stdin.slice(0, 60)}`);
      }
    }
  }
  assert.deepEqual(fs.readdirSync(plain), [], 'a project with nothing to keep is left untouched');
});

test('a broken record in the store does not break the hooks', () => {
  const p = project();
  p.write('.claude/rules/once/broken.md', '---\npaths: [unclosed\nuntil: sometime maybe\nguard:\n  - dance wildly\n');
  p.write('.claude/once/empty.md', '');
  p.write('.claude/once/crlf.md', '---\r\nwhen:\r\n  - run npm test\r\n---\r\nRun the tests with pnpm.\r\n\r\nWhy: npm cannot resolve the workspace.\r\nLearned on 2026-12-08.\r\n');
  assert.ok(added(p.hook('session-start', { source: 'startup' })).includes('Project memory is on'));
  assert.equal(p.hook('prompt', { prompt: 'fix the footer' }), null);
  assert.equal(p.edit('src/pricing/page.js', 'export const price = 2;\n'), null);
  assert.match(reason(p.bash('npm test')), /Run the tests with pnpm/, 'a record with Windows line endings still works');
  assert.equal(p.hook('stop', {}), null);
});

test('the once command lists what is kept and what needs attention', () => {
  const p = project();
  p.keep('.claude/rules/once/pricing-freeze.md', FREEZE);
  p.keep('.claude/once/lint-before-commit.md', record({ meta: 'guard:\n  - run git commit\nafter: npm run lint', rule: 'Run the linter before every commit.', why: 'CI rejects unlinted commits.' }));
  const cli = path.join(path.dirname(HOOK), '..', 'bin', 'once');
  const run = (...args) => spawnSync('node', [cli, ...args], { cwd: p.root, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: p.root } }).stdout;
  assert.match(run('list'), /pricing-freeze\s+\(\.claude\/rules\/once\/pricing-freeze\.md\)/);
  assert.match(run('list'), /guard: run git commit, allowed after: npm run lint\s+\[remind\]/);
  assert.match(run('check'), /All clean: 2 records/);
  assert.match(run('why', 'pricing'), /Why: the redesign rewrites this page/);
});

test('once something was kept in the turn, the last check stays quiet', () => {
  const p = project();
  p.hook('prompt', { prompt: 'from now on we use pnpm, never npm' });
  p.keep('.claude/rules/once/package-manager.md', record({ rule: 'Use pnpm, never npm.', why: 'the lockfile is pnpm-lock.yaml.' }));
  assert.equal(p.hook('stop', {}), null);
});

// ── edge cases ───────────────────────────────────────────────────────────────

const STAY_OUT = record({
  meta: 'paths:\n  - "src/pricing/**"\nguard:\n  - edit src/pricing/**\nstrength: block',
  rule: 'Leave the pricing page alone.',
  why: 'legal signed off this exact text.',
});
const NO_NPM = record({ meta: 'guard:\n  - run npm install\nstrength: block', rule: 'Never run npm install; use pnpm install.', why: 'npm rewrites the lockfile and breaks CI.' });

test('checking, staging or copying a guarded file is not editing it; changing it from the shell is', () => {
  const p = project();
  p.keep('.claude/rules/once/pricing-page.md', STAY_OUT);
  const fine = [
    'git add src/pricing/page.js && git commit -m "pricing"',
    'npx eslint src/pricing',
    'npm test -- src/pricing',
    'node --test src/pricing/page.test.js',
    'cat src/pricing/page.js > /tmp/copy.js',
    'cp src/pricing/page.js /tmp/page.js',
    'grep -rn price src/pricing 2>&1 | head',
    'find src/pricing -name "*.js"',
  ];
  for (const command of fine) assert.equal(p.bash(command), null, command);
  const breaks = [
    'rm -rf src/pricing',
    'npx eslint --fix src/pricing',
    'find src/pricing -name "*.js" -delete',
    'cp /tmp/page.js src/pricing/page.js',
    'git checkout -- src/pricing/page.js',
    'bash -c "echo 1 > src/pricing/page.js"',
    'cat notes.txt | tee src/pricing/page.js',
  ];
  for (const command of breaks) assert.ok(denied(p.bash(command)), command);
});

test('a guarded command inside a commit message or a pasted file is not that command; inside a wrapper it is', () => {
  const p = project();
  p.keep('.claude/once/no-npm-install.md', NO_NPM);
  assert.equal(p.bash('git commit -m "docs: use pnpm; npm install is banned"'), null);
  assert.equal(p.bash('cat > NOTES.md <<EOF\nnpm install is not how we do it\nEOF'), null);
  assert.ok(denied(p.bash('bash -c "cd web && npm install"')));
  assert.ok(denied(p.bash('echo "$(npm install)"')));
  assert.ok(denied(p.bash('if true; then npm install; fi')));
});

test('"X before Y" on one line: the linter runs first, so the commit goes through', () => {
  const p = project();
  p.keep('.claude/once/lint-before-commit.md', record({ meta: 'guard:\n  - run git commit\nafter: npm run lint\nstrength: block', rule: 'Run the linter before every commit.', why: 'CI rejects unlinted commits.' }));
  assert.equal(p.bash('npm run lint && git commit -m "wip"'), null);
  assert.ok(denied(p.bash('git commit -m "wip" && npm run lint')), 'the wrong way round');
});

test('a project reached through a symlink is the same project', { skip: process.platform === 'win32' }, () => {
  const p = project();
  p.keep('.claude/rules/once/pricing-page.md', STAY_OUT);
  const link = `${p.root}-link`;
  fs.symlinkSync(p.root, link);
  const viaLink = { tool_name: 'Write', tool_input: { file_path: path.join(link, 'src/pricing/page.js'), content: 'export const price = 2;\n' } };
  assert.ok(denied(p.hook('pre-tool', viaLink)), 'the file is named through the link');
  const viaReal = { tool_name: 'Write', tool_input: { file_path: path.join(p.root, 'src/pricing/page.js'), content: 'export const price = 2;\n' } };
  assert.ok(denied(p.hook('pre-tool', { cwd: link, ...viaReal })), 'the project is named through the link');
  assert.ok(denied(p.bash(`echo 2 > ${link}/src/pricing/page.js`)));
});

test('a request worded as a question, or a decision in other words, still gets the nudge', () => {
  const p = project();
  const said = [
    'can you leave the pricing page alone until the redesign is merged?',
    "let's use zod for validation",
    'Remember: the API tests need the docker stack running',
    'Use date-fns, not moment',
    'Only edit src/checkout/receipt.js after VAT_RATE in src/checkout/rates.js has been changed',
    "don't update the client unless the schema changed",
    'The receipt may only be edited if the rates file was changed',
  ];
  for (const prompt of said) assert.match(added(p.hook('prompt', { prompt })), /may hold something to keep/, prompt);
  for (const prompt of ['what did we decide about the date library?', "ok let's use it then", 'I only changed the header. Change the note on the receipt, only that file.']) {
    assert.equal(p.hook('prompt', { prompt }), null, prompt);
  }

  p.keep('.once/pricing-freeze.md', FREEZE);
  const out = added(p.hook('prompt', { prompt: "that's merged now, go ahead with the pricing copy" }));
  assert.match(out, /end condition of a kept rule is met/);
  assert.match(out, /pricing-freeze/);
});

test('a short .env value is refused as a word of its own, not inside other words', () => {
  const p = project();
  p.write('.env', 'DB_PASSWORD=admin\n');
  assert.equal(p.edit('CLAUDE.md', '# Project\n\nAsk the administrators before changing roles.\n'), null);
  const out = p.edit('CLAUDE.md', '# Project\n\nThe database login is admin.\n');
  assert.ok(denied(out));
  assert.match(reason(out), /the value of DB_PASSWORD from \.env/);
});

test('reading an instruction file from the shell is never refused; writing a secret-looking value to it is', () => {
  const p = project();
  const sha = '0123456789abcdef'.repeat(2) + '01234567';
  assert.equal(p.bash(`git log -1 ${sha} -- CLAUDE.md`), null);
  assert.equal(p.bash(`git show ${sha}:CLAUDE.md | head -20`), null);
  assert.ok(denied(p.bash(`echo "built from ${sha}" >> CLAUDE.md`)));
});

test('a squash merge ends "until the branch is merged" too', () => {
  const p = project();
  p.keep('.claude/rules/once/pricing-freeze.md', FREEZE);
  p.commit('keep the freeze');
  p.sh('checkout', '-q', '-b', 'redesign');
  p.write('src/pricing/new.js', 'export const v2 = true;\n');
  p.commit('redesign the pricing page');
  p.sh('checkout', '-q', 'main');
  p.write('README.md', '# demo\n\nUnrelated work.\n');
  p.commit('unrelated work on main');
  p.hook('session-start', { source: 'startup' });
  assert.ok(p.read('.claude/rules/once/pricing-freeze.md'), 'the branch has work that is not in main: still in force');

  p.sh('merge', '-q', '--squash', 'redesign');
  p.sh('commit', '-q', '-m', 'Pricing page, second version (#7)');
  const out = p.hook('session-start', { source: 'startup' });
  assert.equal(p.read('.claude/rules/once/pricing-freeze.md'), null);
  assert.match(added(out), /squash merge/);
});

test('the same command passing after a missing step ran is offered as something to keep; after a code fix it is not', () => {
  const p = project();
  const failed = { tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1' };
  const ran = (command) => p.hook('post-tool', { tool_name: 'Bash', tool_input: { command }, tool_response: {} });
  p.hook('prompt', { prompt: 'run the tests' });
  p.hook('tool-failed', failed);
  assert.equal(ran('docker compose ps'), null);
  assert.equal(ran('docker compose up -d db'), null);
  const out = ran('npm test');
  assert.match(added(out), /`npm test` failed earlier and passes now, after `docker compose ps`, `docker compose up` ran in between/);
  assert.match(added(out), /when: run npm test/);
  assert.equal(ran('pnpm test'), null, 'settled: the old failure is not brought up again');

  p.hook('tool-failed', failed);
  ran('mkdir -p tmp');
  p.hook('post-tool', { tool_name: 'Edit', tool_input: { file_path: path.join(p.root, 'src/pricing/page.js'), old_string: '1', new_string: '2' } });
  assert.equal(ran('npm test'), null, 'the code changed in between: that is the fix, not the other command');
});

test('after the conversation is compacted, a record comes up again at its moment', () => {
  const p = project();
  p.keep('.claude/once/migrations.md', record({ meta: 'when:\n  - prompt migration', rule: 'Never edit a migration that has already run; add a new one.', why: 'production has applied the old ones.' }));
  p.hook('session-start', { source: 'startup' });
  assert.match(added(p.hook('prompt', { prompt: 'add a migration for users' })), /Never edit a migration/);
  assert.equal(p.hook('prompt', { prompt: 'another migration please' }), null);
  p.hook('session-start', { source: 'compact' });
  assert.match(added(p.hook('prompt', { prompt: 'one more migration' })), /Never edit a migration/);
});

test('the once command also runs from inside a project that is all ES modules', () => {
  const p = project();
  p.keep('.claude/rules/once/pricing-freeze.md', FREEZE);
  const copy = path.join(p.root, 'vendor-plugin');
  fs.cpSync(path.join(path.dirname(HOOK), '..'), copy, { recursive: true, filter: (src) => !src.includes(`${path.sep}tests`) });
  p.write('package.json', JSON.stringify({ type: 'module' }));
  const r = spawnSync('node', [path.join(copy, 'bin', 'once'), 'list'], { cwd: p.root, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: p.root } });
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /pricing-freeze/);
});

// ── files that have to stay in step ──────────────────────────────────────────

const RATES = 'export const VAT_RATE = 0.21;\nexport const SHIPPING = 4.5;\nexport const round = (n) => Math.round(n * 100) / 100;\n';
const RECEIPT = "export const note = 'incl. 21% VAT';\n";

/** A project with a rates file and a receipt that repeats what the rates file says, committed together. */
function shop(meta, rule = 'Only edit the receipt after the rates file has been changed.') {
  const p = project();
  p.write('src/checkout/rates.js', RATES);
  p.write('src/checkout/receipt.js', RECEIPT);
  p.commit('checkout');
  p.keep('.claude/rules/once/receipt-follows-rates.md', record({ meta, rule, why: 'the receipt repeats the rates, so the two files have to stay in step.' }));
  /** A whole edit the way Claude makes one: checked before, written, noted after. Returns the refusal, if any. */
  const change = (file, content) => {
    const verdict = p.edit(file, content);
    if (verdict) return verdict;
    p.write(file, content);
    p.hook('post-tool', { tool_name: 'Write', tool_input: { file_path: path.join(p.root, file), content } });
    return null;
  };
  return { ...p, change };
}

test('"only edit Y after X was changed": Y is held back until X changes, in this conversation, by hand or in a later commit', () => {
  const p = shop('paths:\n  - "src/checkout/**"\nguard:\n  - edit src/checkout/**\nafter: edit src/checkout/rates.js');
  const first = p.edit('src/checkout/receipt.js', RECEIPT.replace('21', '19'));
  assert.ok(denied(first));
  assert.match(reason(first), /allowed once `src\/checkout\/rates\.js` has been changed\./);
  assert.match(reason(first), /Never change that file only to get past this/);

  assert.equal(p.change('src/checkout/rates.js', RATES.replace('0.21', '0.19')), null, 'the file the rule waits for is never held back by it');
  assert.equal(p.change('src/checkout/receipt.js', RECEIPT.replace('21', '19')), null, 'changed in this conversation');

  p.newSession('s2');
  assert.equal(p.edit('src/checkout/receipt.js', RECEIPT.replace('21', '19%')), null, 'still uncommitted, so it counts in a new conversation too');

  p.commit('VAT down to 19%');
  p.newSession('s3');
  assert.ok(denied(p.edit('src/checkout/receipt.js', RECEIPT)), 'committed together: the two are in step again');

  p.write('src/checkout/rates.js', RATES.replace('4.5', '5'));
  p.newSession('s4');
  assert.equal(p.edit('src/checkout/receipt.js', RECEIPT), null, 'changed by hand, outside any conversation');
  p.commit('shipping goes up');
  p.newSession('s5');
  assert.equal(p.edit('src/checkout/receipt.js', RECEIPT), null, 'changed in a commit after the last commit of the receipt');

  const cli = path.join(path.dirname(HOOK), '..', 'bin', 'once');
  const list = spawnSync('node', [cli, 'list'], { cwd: p.root, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: p.root } }).stdout;
  assert.match(list, /guard: edit src\/checkout\/\*\*, allowed after: edit src\/checkout\/rates\.js\s+\[remind\]/);
});

test('"only when that part of X was changed": the changed lines have to mention the text', () => {
  const p = shop('guard:\n  - edit src/checkout/receipt.js\nafter: edit src/checkout/rates.js VAT_RATE', 'Do not edit the receipt until VAT_RATE in the rates file has been changed.');
  assert.equal(p.change('src/checkout/rates.js', RATES.replace('4.5', '5')), null);
  const first = p.edit('src/checkout/receipt.js', RECEIPT.replace('21', '19'));
  assert.ok(denied(first), 'the rates file changed, but not the VAT rate');
  assert.match(reason(first), /has been changed on a line that mentions "VAT_RATE"/);

  // Claude names only the number in its edit: the whole changed line is what counts.
  const edit = { tool_name: 'Edit', tool_input: { file_path: path.join(p.root, 'src/checkout/rates.js'), old_string: '0.21', new_string: '0.19' } };
  assert.equal(p.hook('pre-tool', edit), null);
  p.write('src/checkout/rates.js', RATES.replace('4.5', '5').replace('0.21', '0.19'));
  p.hook('post-tool', edit);
  assert.equal(p.change('src/checkout/receipt.js', RECEIPT.replace('21', '19')), null);

  p.commit('VAT down to 19%');
  p.write('src/checkout/rates.js', RATES.replace('4.5', '6').replace('0.21', '0.19'));
  p.commit('shipping only');
  p.newSession('s2');
  assert.ok(denied(p.edit('src/checkout/receipt.js', RECEIPT)), 'the commit after the receipt changed shipping, not the VAT rate');

  p.write('src/checkout/rates.js', RATES.replace('4.5', '6').replace('0.21', '0.2'));
  p.commit('VAT to 20%');
  p.newSession('s3');
  assert.equal(p.edit('src/checkout/receipt.js', RECEIPT.replace('21', '20')), null, 'a later commit changed the line with VAT_RATE');
});

test('several texts on one line are all needed, a command can wait for a file, and it works without git', () => {
  const p = shop('guard:\n  - edit src/checkout/receipt.js\nafter: edit src/checkout/rates.js VAT_RATE, round(');
  p.write('src/checkout/rates.js', RATES.replace('0.21', '0.19'));
  assert.match(reason(p.edit('src/checkout/receipt.js', RECEIPT.replace('21', '19'))), /mentions "VAT_RATE" and "round\("/);
  p.write('src/checkout/rates.js', RATES.replace('0.21', '0.19').replace('* 100) / 100', '* 1000) / 1000'));
  p.newSession('s2');
  assert.equal(p.edit('src/checkout/receipt.js', RECEIPT.replace('21', '19')), null, 'both are on changed lines now');
  p.commit('rates');
  p.newSession('s3');
  assert.equal(p.edit('src/checkout/receipt.js', RECEIPT.replace('21', '19')), null, 'and both are in a commit newer than the receipt');

  // "Only commit once the changelog was updated": the guarded action is a command.
  p.keep('.claude/once/changelog-first.md', record({ meta: 'guard:\n  - run git commit\nafter: edit CHANGELOG.md', rule: 'Update the changelog before every commit.', why: 'the release notes are built from it.' }));
  assert.match(reason(p.bash('git commit -m "wip"')), /allowed once `CHANGELOG\.md` has been changed/);
  p.write('CHANGELOG.md', '- VAT is 19% now\n');
  p.newSession('s4');
  assert.equal(p.bash('git commit -m "wip"'), null);

  // A record that names no file, or guards nothing, is not kept.
  assert.match(reason(p.edit('.once/broken.md', record({ meta: 'guard:\n  - edit src/**\nafter: edit', rule: 'Edit the sources only after that file.', why: 'they have to stay in step.' }))), /is not understood/);
  assert.match(reason(p.edit('.once/broken.md', record({ meta: 'after: edit src/checkout/rates.js', rule: 'Change the rates file first.', why: 'they have to stay in step.' }))), /only means something together with a `guard:`/);

  // Without git only this conversation can say what was changed.
  fs.rmSync(path.join(p.root, '.git'), { recursive: true, force: true });
  p.newSession('s5');
  assert.ok(denied(p.edit('src/checkout/receipt.js', RECEIPT)));
  assert.equal(p.change('src/checkout/rates.js', RATES.replace('0.21', '0.2').replace('* 100) / 100', '* 10) / 10')), null);
  assert.equal(p.edit('src/checkout/receipt.js', RECEIPT.replace('21', '20')), null);
});
