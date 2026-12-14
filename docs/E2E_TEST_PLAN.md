# End-to-end test plan (Playwright)

Adapted from the game-inventory plan. Vitest (PGlite, real migrations) covers the data layer;
Playwright covers what that cannot: server actions, forms and redirects in a real browser against a
real Postgres, render-time failures on every page for every role, and the visibility rules as a
person experiences them (URLs, image endpoints, forms, navigation, HTML and API responses).

## How it runs

- `pnpm e2e` (needs `docker compose up -d db`). `pnpm e2e:smoke` runs the `@smoke` subset.
- `e2e/start-app.mjs` drops and recreates `bricks_e2e`, builds, and starts the app on port 3100.
  `E2E_SKIP_BUILD=1` reuses the last build.
- One worker, one app, one database. Every test starts from an empty catalog (`resetCatalog`) but
  keeps the three role accounts and the seeded LEGO brand.
- `00-first-run.setup.ts` runs first, covers first-run, creates the member and kid accounts and
  saves a storage state per role. Other specs start signed in as admin and use `memberPage`,
  `kidPage` or `anonPage` for other identities.
- Each test fails on unexpected `pageerror` or `console.error` output.
- Mocks (Rebrickable downloads page, archives, images, UPC) arrive with Phase 5. BrickEconomy has
  its own mock (`e2e/support/brickeconomy-mock.ts`) on loopback, with the key and base URL set in
  `playwright.config.ts`; it counts quota like the real one and can be told to fail the next call.
  `E2E_DATABASE_URL` points the run at another Postgres (for example one on port 5433 when 5432 is
  taken by another project).
- `pnpm shots` regenerates reference screenshots into the gitignored `screenshots/` folder.

## Status

| Area                              | Spec                                                                       | Phase |
| --------------------------------- | -------------------------------------------------------------------------- | ----- |
| AUTH, PEOPLE (setup and roles)    | `00-first-run.setup.ts`                                                    | 2     |
| SET, COPY, VIS, PLACE, BRAND, ACT | `sets.spec.ts`                                                             | 3     |
| LIB (library, facets, paging)     | `library.spec.ts`                                                          | 4     |
| TRASH                             | covered inside `sets.spec.ts` for sets and copies; places and purge to add | 3     |
| CAT (catalog import, search)      | `catalog.spec.ts`                                                          | 5     |
| INS (instructions)                | `instructions.spec.ts`                                                     | 6     |
| MISS, SHOP                        | `missing.spec.ts`, `shopping.spec.ts`                                      | 7, 8  |
| VAL (value, collection)           | `value.spec.ts`                                                            | 9     |
| WISH (incl. private marks)        | `wishlist.spec.ts`                                                         | 10    |
| VIS (full leak audit)             | `visibility.spec.ts`                                                       | 11    |
| IMP (CSV import)                  | `import.spec.ts`                                                           | 12    |
| Accessibility (axe)               | `a11y.spec.ts`                                                             | 11    |
| BE (BrickEconomy)                 | `brickeconomy.spec.ts`                                                     | 13    |

## Scenario IDs

IDs are prefixed by area. Each spec names the ID in the test title so a failure points here.

**AUTH**: 01 every entry point redirects to `/setup` on an empty database; 02 setup creates the
household, admin and LEGO brand; 03 validation creates nothing; later: login errors, logout, expired
and deleted sessions, setup unavailable once a user exists.

**SET**: 01 add a LEGO set with N copies at once; 02 add an off-brand set with a new brand; 03
duplicate brand and number links to the existing set; 04 bad price keeps nothing; later: cover
upload (type, size, fake image), tags, theme, hide-from-kids, edit audit, catalog lookup (Phase 5).

**COPY**: 01 build-state menu changes a copy and is audited; 02 edit owner, place, money; 03 add
several copies from the set page; 04 delete guards and trash round trip; later: pieces-checked date.

**PLACE, BRAND**: nested places and delete guard; brands cannot be deleted while they have sets;
later: theme merge and rename.

**LIB**: 01 owned sets with badges and the no-copy toggle; 02 per-copy badge rows, three then "+N
more"; 03 facet links filter, counts, clear; 04 search and sort, natural set-number order; 05
paging; 06 hostile query strings; 07 phone two columns and filter sheet; 08 extra-small single
column. Later: has-instructions filter (Phase 6), completeness counts (Phase 7), value sort.

**VIS**: 01 kid cannot add or edit, sees no prices, hidden sets look unknown (HTML, cover, URL); 02
kid library leaks nothing through counts, tags, themes or brands; 03 admins see which sets are
hidden. Phase 11 adds: replaying captured server-action requests as the kid, every route and API
response checked for hidden data and purchase marks, for admin, member, requester and kid.

**VIS-04..09** (written, Phase 11): 04 no page a kid can open reveals a hidden set (HTML scans across filters, facets, search, sorts), 05 every page and API that would expose one answers like an unknown one (404/403), 06 catalog search never names wishers to a kid, 07 replayed write requests change nothing, 08 another household is invisible on every page and API, 09 every route needs a session. **A11Y-01/02** (axe, wcag2a/aa, light and dark, admin and kid).

**IMP** (written, Phase 12): 01 Rebrickable list previewed, unmatched row reported, failed-rows CSV, import; 02 Brickset wanted to wishlist; 03 generic column mapping, new brand, build state; 04 re-import adds copies to existing sets; 05 empty, oversized and nothing-importable files; 06 members import, kids have no page or link; 07 one failed write rolls everything back.

**WISH** (written, Phase 10): 01 add by hand; 02 catalog prefill and one cover download; 03 "on someone's wishlist" badge; 04 owner-or-admin edit and remove, trash round trip; 05 purchase marks private across requester, kid, activity and trash pages, no audit row; 06 removed-from-list notice for the buyer only; 07 "We got it" (set, copy, cover, marks deleted, hide from kids); 08 kid own-list only, no prices; 09 cover route visibility; 10 empty list.

**BE** (written, Phase 13, `brickeconomy.spec.ts`): 01 admins only, and the key never reaches a
page, the status route or the usage route; 02 the pending list, the not-sent list, filter and search,
and no call to BrickEconomy for any of it; 03 a sync sends only a set number, a quantity and a
condition, groups identical copies, reads the values back and shows them on the set page, and a
second sync spends nothing; 04 a build-state change becomes an update, a trashed copy a removal; 05
the reserve and the "tomorrow" markers; 06 write access off disables Sync; 07 an add that may have
worked is held, shown under Needs attention, and settled by the next sync; 08 copies Brick Bin did
not add are left alone, then deleted only after two confirmations, and the run keeps what it removed;
09 an empty collection is not an error; 10 Refresh now and Freeze this value on the set page; 11
members see values but no sync line, and kids see none of it.

**ACT, TRASH, MISS, SHOP, INS, VAL, IMP, CAT**: written with their phases. The wishlist
purchase-mark tests assert that only the marker ever sees a mark, including in the activity page,
exports, API responses and "last edited" lines.

## Deviations from game-inventory's plan

- No guest links, so no guest specs.
- No BGG mocks. The mock server will serve a trimmed Rebrickable downloads page, a tiny
  `all_downloads.zip`, two or three tiny LDraw ZIPs, the schema SVG, cover images and UPC results.
- Filters are links, so facet specs click links and assert the URL.
