/**
 * Prohibited-keyword matcher (P4-04 plan §3, COMPLIANCE §4). Pure and client-safe. A listing's title and description
 * are checked on create and on every edit; any returned term holds the listing for review and is stored as its
 * `held_terms` (the seller never sees which).
 *
 * Terms and allowed exceptions are normalised like the text (`./normalise`) and matched as whole-token sequences, so
 * "gun" never hits "begun" and "knife edge" can be allowed while "knife" is held. The last token of a term also
 * matches its plural and -ing forms (`vape` → `vapes`, `vaping`; `puppy` → `puppies`); nothing else is stemmed.
 * Compiled once per list into a map from first token to candidate terms, so a check is one pass over the tokens with
 * O(1) lookups: 1,000 terms against 1,000 characters stays well under the 5 ms p95 budget (unit timing).
 */
import { CONTACT_TERMS, type ContactTerm, findContactDetails } from "./contact";
import { normalise, tokens } from "./normalise";

export { CONTACT_TERMS, type ContactTerm };

export type Matcher = {
  /** Sorted unique matched terms (normalised form, plus `contact:*`); empty when the text is clean. */
  match(text: string): string[];
};

type Phrase = {
  readonly term: string;
  readonly head: readonly string[];
  readonly last: ReadonlySet<string>;
};

/** The forms the last token of a term or phrase matches: itself, plural and -ing. */
export function lastTokenForms(token: string): string[] {
  const forms = new Set([token, `${token}s`, `${token}es`, `${token}ing`]);
  if (token.endsWith("e") && token.length > 2) forms.add(`${token.slice(0, -1)}ing`);
  if (/[^aeiou]y$/.test(token)) forms.add(`${token.slice(0, -1)}ies`);
  return [...forms];
}

function compilePhrases(list: readonly string[]): Map<string, Phrase[]> {
  const byFirst = new Map<string, Phrase[]>();
  const seen = new Set<string>();
  for (const raw of list) {
    const term = normalise(raw);
    if (term === "" || seen.has(term)) continue;
    seen.add(term);
    const head = term.split(" ");
    const lastForms = lastTokenForms(head.pop() ?? term);
    const phrase: Phrase = { term, head, last: new Set(lastForms) };
    // a one-token phrase is found by any of its forms; a longer one by its exact first token
    for (const key of head.length === 0 ? lastForms : head.slice(0, 1)) {
      const bucket = byFirst.get(key);
      if (bucket) bucket.push(phrase);
      else byFirst.set(key, [phrase]);
    }
  }
  return byFirst;
}

/** Each occurrence of a phrase in the tokens: [start, end) index ranges. */
function occurrences(
  toks: readonly string[],
  byFirst: ReadonlyMap<string, readonly Phrase[]>,
  onHit: (phrase: Phrase, start: number, end: number) => void,
): void {
  for (let i = 0; i < toks.length; i++) {
    const bucket = byFirst.get(toks[i] ?? "");
    if (!bucket) continue;
    for (const p of bucket) {
      const len = p.head.length + 1;
      if (i + len > toks.length) continue;
      let ok = true;
      for (let k = 0; k < p.head.length; k++) {
        if (toks[i + k] !== p.head[k]) {
          ok = false;
          break;
        }
      }
      if (ok && p.last.has(toks[i + len - 1] ?? "")) onHit(p, i, i + len);
    }
  }
}

export function compileMatcher(terms: readonly string[], allowed: readonly string[]): Matcher {
  const termIndex = compilePhrases(terms);
  const allowedIndex = compilePhrases(allowed);
  return {
    match(text: string): string[] {
      const toks = tokens(text);
      const found = new Set<string>();
      if (termIndex.size > 0) {
        let covered: boolean[] | null = null;
        if (allowedIndex.size > 0) {
          const cov: boolean[] = new Array<boolean>(toks.length).fill(false);
          occurrences(toks, allowedIndex, (_p, s, e) => {
            for (let k = s; k < e; k++) cov[k] = true;
          });
          covered = cov;
        }
        occurrences(toks, termIndex, (p, s, e) => {
          if (covered) {
            let inside = true;
            for (let k = s; k < e; k++) {
              if (!covered[k]) {
                inside = false;
                break;
              }
            }
            if (inside) return;
          }
          found.add(p.term);
        });
      }
      for (const c of findContactDetails(text, toks)) found.add(c);
      return [...found].sort();
    },
  };
}

let last: {
  terms: readonly string[];
  allowed: readonly string[];
  key: string;
  matcher: Matcher;
} | null = null;

/**
 * The matcher for the lists in force, compiled once per distinct pair (the content settings are read per request,
 * so the same arrays or equal copies come back; equal copies are recognised by content).
 */
export function matcherFor(terms: readonly string[], allowed: readonly string[]): Matcher {
  if (last && last.terms === terms && last.allowed === allowed) return last.matcher;
  const key = `${terms.join("\u0000")}\u0001${allowed.join("\u0000")}`;
  if (last && last.key === key) {
    last = { ...last, terms, allowed };
    return last.matcher;
  }
  last = { terms, allowed, key, matcher: compileMatcher(terms, allowed) };
  return last.matcher;
}

/** The text a listing is checked on: title and description, kept as separate lines. */
export function listingText(title: string, description: string): string {
  return `${title}\n${description}`;
}
