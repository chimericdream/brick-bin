import { describe, expect, it } from 'vitest';

import { DEFAULT_ARTICLES, parseArticles, sortName, sortNamePattern } from './sort-name';

describe('parseArticles', () => {
  it('splits on commas and spaces, lowercases and drops repeats', () => {
    expect(parseArticles('The, an  A,the\nLe')).toEqual(['the', 'an', 'a', 'le']);
  });
  it('accepts an empty list', () => {
    expect(parseArticles('  ')).toEqual([]);
  });
  it('rejects anything that is not a word', () => {
    expect(() => parseArticles('the, (a)')).toThrow(/not a word/);
    expect(() => parseArticles('.*')).toThrow(/not a word/);
  });
  it('accepts accented letters', () => {
    expect(parseArticles('él, über')).toEqual(['él', 'über']);
  });
});

describe('sortName', () => {
  it('skips a leading article, whatever its case', () => {
    expect(sortName('The Milky Way Galaxy', DEFAULT_ARTICLES)).toBe('milky way galaxy');
    expect(sortName('AN Old Hotel', DEFAULT_ARTICLES)).toBe('old hotel');
    expect(sortName('a visit', DEFAULT_ARTICLES)).toBe('visit');
  });
  it('only skips a whole word at the start', () => {
    expect(sortName('Theatre', DEFAULT_ARTICLES)).toBe('theatre');
    expect(sortName('A-Team Van', DEFAULT_ARTICLES)).toBe('a-team van');
    expect(sortName('Beauty and the Beast', DEFAULT_ARTICLES)).toBe('beauty and the beast');
  });
  it('keeps a name that is only an article, and skips one article only', () => {
    expect(sortName('The', DEFAULT_ARTICLES)).toBe('the');
    expect(sortName('The A Team', DEFAULT_ARTICLES)).toBe('a team');
  });
  it('treats a no-break space as a separator, and a trailing one as no word', () => {
    const nb = String.fromCharCode(0xa0);
    expect(sortName(`The${nb}Apple`, DEFAULT_ARTICLES)).toBe('apple');
    expect(sortName(`The${nb}`, DEFAULT_ARTICLES)).toBe(`the${nb}`);
  });
  it('does nothing with no words', () => {
    expect(sortName('The Milky Way Galaxy', [])).toBe('the milky way galaxy');
    expect(sortNamePattern([])).toBeNull();
  });
});
