/**
 * Heuristic guard against catastrophic backtracking (ReDoS) in user-supplied regex filters.
 * Rejects nested quantifiers like `(a+)+`, `([a-z]*)*`, `(a|a)+`, and excessive repetition bounds.
 */
export function isSafeRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > 200) return false;

  // Reject huge numeric repetition bounds like {1000} or {1,9999}
  const boundMatches = pattern.matchAll(/\{(\d+)(?:,(\d*))?\}/g);
  for (const m of boundMatches) {
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a > 100 || b > 100) return false;
  }

  // Reject nested quantifiers and quantified alternation groups:
  // e.g. `(a+)+`, `([a-z]*)*`, `(a|a)+`, `(a|ab)*`
  // Skip escaped characters and character classes [...]
  let inClass = false;
  const groupHasQuantifier: boolean[] = [];
  const groupHasAlternation: boolean[] = [];

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\") {
      i++; // skip escaped char
      continue;
    }
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "]") {
      inClass = false;
      continue;
    }
    if (inClass) continue;

    if (ch === "(") {
      groupHasQuantifier.push(false);
      groupHasAlternation.push(false);
    } else if (ch === "|") {
      if (groupHasAlternation.length > 0) {
        groupHasAlternation[groupHasAlternation.length - 1] = true;
      }
    } else if (ch === ")") {
      const innerQuant = groupHasQuantifier.pop() ?? false;
      const innerAlt = groupHasAlternation.pop() ?? false;
      const next = pattern[i + 1] || "";
      const outerQuant =
        next === "+" || next === "*" || next === "?" || next === "{";
      // Allow single optional group `(...)?` without inner unbounded quantifier
      const isOptionalOnly = next === "?" && pattern[i + 2] !== "+";
      if ((innerQuant || innerAlt) && outerQuant && !isOptionalOnly) {
        return false;
      }
      if (groupHasQuantifier.length > 0 && (innerQuant || outerQuant)) {
        groupHasQuantifier[groupHasQuantifier.length - 1] = true;
      }
      if (groupHasAlternation.length > 0 && innerAlt) {
        groupHasAlternation[groupHasAlternation.length - 1] = true;
      }
    } else if (ch === "+" || ch === "*") {
      if (groupHasQuantifier.length > 0) {
        groupHasQuantifier[groupHasQuantifier.length - 1] = true;
      }
      // Reject adjacent unbounded quantifiers like `++`, `**`, `*+`, `+*`
      const next = pattern[i + 1] || "";
      if (next === "+" || next === "*") return false;
    } else if (ch === "{") {
      const closeBrace = pattern.indexOf("}", i + 1);
      if (closeBrace > i + 1 && groupHasQuantifier.length > 0) {
        const body = pattern.slice(i + 1, closeBrace);
        if (/^\d+,(?:\d*)?$/.test(body)) {
          groupHasQuantifier[groupHasQuantifier.length - 1] = true;
        }
      }
    }
  }

  // Reject backreferences combined with quantifiers (NP-complete matching risk)
  if (/\\[1-9]/.test(pattern)) return false;

  return true;
}
