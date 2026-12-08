#!/usr/bin/env node
// Entry point for every once hook. Claude Code runs:  node once.mjs <event>
// with the hook's JSON on stdin. The work is in ../lib/events.mjs.
//
// It fails open: if once itself breaks, the person's work is never held up by it.
import { handle } from '../lib/events.mjs';

const event = process.argv[2];
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (raw += chunk));
process.stdin.on('end', async () => {
  // Input that is not JSON is treated as no input: nothing to act on, nothing to complain about.
  let input = {};
  try {
    const parsed = raw.trim() ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed;
  } catch {}
  try {
    const out = await handle(event, input);
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (err) {
    if (process.env.ONCE_DEBUG) process.stderr.write(`once (${event}): ${err?.stack || err}\n`);
  }
  process.exit(0);
});
