/**
 * Sorting names while ignoring a leading article, so "The Milky Way Galaxy" files under M.
 * Pure: the data layer turns the same rule into SQL with `sortNamePattern`.
 */

export const DEFAULT_ARTICLES = ['a', 'an', 'the'];

/** The most words one household can list. A guard against a pasted paragraph, not a real limit. */
export const MAX_ARTICLES = 20;

/**
 * Words from what a person typed: split on commas and spaces, lowercased, letters only (an article
 * is a word, so "the" yes and "(the)" no), without repeats, in the order given.
 */
export function parseArticles(input: string): string[] {
  const out: string[] = [];
  for (const raw of input.split(/[\s,]+/)) {
    const word = raw.trim().toLowerCase();
    if (word === '' || out.includes(word)) continue;
    if (!/^\p{L}+$/u.test(word)) throw new Error(`“${raw}” is not a word. Use letters only.`);
    out.push(word);
  }
  if (out.length > MAX_ARTICLES) throw new Error(`List at most ${MAX_ARTICLES} words.`);
  return out;
}

/** The list as the settings field shows it. */
export const formatArticles = (words: string[]) => words.join(', ');

/**
 * What separates an article from the next word: the same explicit characters for JavaScript and
 * PostgreSQL, because `\s` follows each engine's own idea of whitespace (a no-break space, for one).
 * Both engines read the escapes inside a bracket expression.
 */
const NO_BREAK_SPACE = String.fromCharCode(0xa0);
const SPACE = String.raw` \t\n\r\f\v${NO_BREAK_SPACE}`;

/**
 * A POSIX regular expression for a name that starts with one of the words and a separator, with a
 * word after it ("A-Team" and a set called just "The" are left alone). Null when there are no
 * words. Used with `regexp_replace(name, pattern, '', 'i')`.
 */
export function sortNamePattern(words: string[]): string | null {
  const alt = words
    .filter((w) => w !== '')
    .map((w) => w.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
    .join('|');
  return alt === '' ? null : `^(?:${alt})[${SPACE}]+(?=[^${SPACE}])`;
}

/** The same rule in JS: the name a set sorts under. */
export function sortName(name: string, words: string[]): string {
  const pattern = sortNamePattern(words);
  const stripped = pattern ? name.replace(new RegExp(pattern, 'i'), '') : name;
  return stripped.toLowerCase();
}
