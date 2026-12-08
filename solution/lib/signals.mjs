// Cheap pattern checks on what the person typed. They decide nothing: they only tell
// Claude "this message may hold something worth keeping", and Claude judges whether it does.

// Phrases that usually carry a lasting decision or rule.
const STRONG =
  /\b(from now on|going forward|in (the )?future|for future reference|remember (that|to|this)|keep in mind|make a note|we(['’]ve| have)? (agreed|decided|settled)|we (always|never|use|prefer|don['’]?t use|no longer|switched|moved|migrated)|let['’]?s (stick (to|with)|go with|standardi[sz]e|always|never|not use|avoid)|(don['’]?t|do not|never) (ever |you )?(touch|use|edit|change|modify|run|commit|push|delete|add|import|call)|always (use|run|add|write|check|put|keep|ask)|leave .{1,60} alone|hands off|off[- ]limits|until (the|we|it|i|they|after|that|this|\w+ (is|are|has|have|gets?))|stop (using|doing|adding|touching|running))\b/i;

// Softer hints: worth a nudge, not worth holding Claude back at the end of its turn.
const WEAK =
  /\b(prefer|instead of|rather than|shouldn['’]?t|should not|must not|convention|policy|deprecated|for now|temporar(y|ily)|by (monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|next week|end of)|the reason (is|was))\b/i;

// The person is correcting Claude, or saying it happened again.
const CORRECTION =
  /\b(i (told|asked) you|as i said|like i said|i already (said|told)|how many times|you (keep|kept|broke|forgot|ignored)|(did|done|doing|broke|broken|happened|touched|used|edited|ran) ((it|that|this|them) )?again|not again|not what i (said|asked|wanted)|that['’]?s (wrong|not right|not how))\b/i;

// The person is saying something is over or done, which may end a kept rule.
const ENDED =
  /\b((is|was|got|has been|have been|are|were) (now |finally |just )?(merged|done|shipped|released|finished|completed?|live|deployed|approved|signed off|landed)|you can now|no longer (needs?|applies|relevant|true)|doesn['’]?t apply (any ?more|now)|lift(ed)? the)\b/i;

export function readSignals(prompt) {
  const whole = String(prompt || '');
  if (!whole.trim() || whole.trimStart().startsWith('/')) return { any: false };
  // A question ("why do we never use npm?") asks about a rule; it does not state one.
  const text = whole
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => !/\?\s*$/.test(sentence))
    .join(' ');
  const strong = STRONG.test(text);
  const correction = CORRECTION.test(text);
  const ended = ENDED.test(text);
  const weak = WEAK.test(text);
  return { any: strong || weak || correction || ended, strong: strong || correction, correction, ended };
}
