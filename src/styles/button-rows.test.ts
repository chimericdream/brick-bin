import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * A primary "brick" button has `margin-top: var(--stud-h)` so its studs never overlap what is above
 * it. In a flex row that margin makes it taller than a flat button, so `align-items: center` pushes
 * it a few pixels low and `stretch` makes the flat button too tall. A row of buttons has to align to
 * the bottom edge instead, where the two meet. These tests guard that rule; the real positions are
 * measured in e2e (BE-12).
 */
const root = join(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

/** The declarations of the first rule whose selector is exactly `selector`, at any nesting depth. */
function declarations(css: string, selector: string): string {
  const start = css.search(new RegExp(`(^|\\n)\\s*${selector.replace('.', '\\.')}\\s*\\{`));
  expect(start, `${selector} rule exists`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`${selector} is not closed`);
}

describe('button rows line up a brick button with flat ones', () => {
  it('the global brick button keeps its stud margin, which is why rows must bottom-align', () => {
    const css = read('app/globals.css');
    expect(css).toMatch(/margin-top:\s*var\(--stud-h\)/);
  });

  const rows: [string, string, string][] = [
    ['ui.actions', 'components/ui/ui.module.css', '.actions'],
    ['page head actions', 'components/layout/PageHead.module.css', '.actions'],
    ['empty state actions', 'components/ui/EmptyState.module.css', '.actions'],
    ['missing pieces actions', 'app/(app)/copies/[id]/missing/Missing.module.css', '.actions'],
    ['wishlist actions', 'app/(app)/wishlist/Wishlist.module.css', '.actions'],
    ['dialog foot', 'components/DialogFoot.module.css', '.foot'],
  ];

  it.each(rows)('%s aligns its buttons to the bottom edge', (_name, path, selector) => {
    const body = declarations(read(path), selector);
    expect(body).toMatch(/align-items:\s*flex-end/);
    expect(body).not.toMatch(/align-items:\s*(center|stretch|baseline)/);
  });
});
