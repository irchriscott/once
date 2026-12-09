// Cheap pattern checks on what the person typed. They decide nothing: they only tell
// Claude "this message may hold something worth keeping", and Claude judges whether it does.

// Phrases that usually carry a lasting decision or rule.
const STRONG =
  /\b(from (now|here) on|going forward|in (the )?future|for future reference|for the record|remember (that|to|this|we|it|the)|remember[:,] \w+|note that|keep in mind|make a note|make sure (to|you|we|that|nobody|no one)|we(['’]re| are) (using|moving to|switching to|migrating to|sticking (to|with)|standardi[sz]ing on)|let['’]?s (use|keep|switch to|move to)\b(?! (it|this|that|them)\b)|never (deploy|merge|skip|bypass|force|mock|hard-?code|log|store|expose|install|remove|rename|rewrite|disable|ship|release|bump|upgrade|downgrade)|we(['’]ve| have)? (agreed|decided|settled)|we (always|never|use|prefer|don['’]?t use|no longer|switched|moved|migrated)|let['’]?s (stick (to|with)|go with|standardi[sz]e|always|never|not use|avoid)|(don['’]?t|do not|never) (ever |you )?(touch|use|edit|update|change|modify|run|commit|push|delete|add|import|call)|only (edit|update|change|touch|modify|regenerate|commit|merge|deploy|release) (?:[^.!?\n]|\.(?=\w)){1,80}? (after|once|when|if|unless)|(may|can|must|should) only be (edited|updated|changed|touched|modified|regenerated) (after|once|when|if)|always (use|run|add|write|check|put|keep|ask)|leave .{1,60} alone|hands off|off[- ]limits|until (the|we|it|i|they|after|that|this|\w+ (is|are|has|have|gets?))|stop (using|doing|adding|touching|running))\b/i;

// Softer hints: worth a nudge, not worth holding Claude back at the end of its turn.
const WEAK =
  /\b(prefer|instead of|rather than|(use|uses|using) [^.!?\n]{1,40}?,? (and )?not\b|shouldn['’]?t|should not|must not|convention|policy|deprecated|for now|temporar(y|ily)|by (monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|next week|end of)|the reason (is|was))\b/i;

// The person is correcting Claude, or saying it happened again.
const CORRECTION =
  /\b(i (told|asked) you|as i said|like i said|i already (said|told)|how many times|you (keep|kept|broke|forgot|ignored)|(did|done|doing|broke|broken|happened|touched|used|edited|ran) ((it|that|this|them) )?again|not again|not what i (said|asked|wanted)|that['’]?s (wrong|not right|not how))\b/i;

// The person is saying something is over or done, which may end a kept rule.
const ENDED =
  /((\bis|['’]s|\bwas|\bgot|\bhas been|\bhave been|\bare|\bwere) (now |finally |just |already )?(merged|done|shipped|released|finished|completed?|live|deployed|approved|signed off|landed)|\b(we|i|they)(['’]ve| have)? (just |finally |already )?(merged|shipped|released|deployed|landed|launched)|\byou can now|\bno longer (needs?|applies|relevant|true)|\bdoesn['’]?t apply (any ?more|now)|\blift(ed)? the)\b/i;

// A polite request ends in a question mark and is still an instruction.
const REQUEST = /^\s*(?:(?:ok|okay|also|and|so|oh|hey|btw|by the way)[, ]+)*(?:(?:can|could|would|will) (?:you|we)|please)\b/i;

export function readSignals(prompt) {
  const whole = String(prompt || '');
  if (!whole.trim() || whole.trimStart().startsWith('/')) return { any: false };
  // A question ("why do we never use npm?") asks about a rule; it does not state one.
  // A request worded as a question ("can you leave that page alone until…?") does.
  const text = whole
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => !/\?\s*$/.test(sentence) || REQUEST.test(sentence))
    .join(' ');
  const strong = STRONG.test(text);
  const correction = CORRECTION.test(text);
  const ended = ENDED.test(text);
  const weak = WEAK.test(text);
  return { any: strong || weak || correction || ended, strong: strong || correction, correction, ended };
}
