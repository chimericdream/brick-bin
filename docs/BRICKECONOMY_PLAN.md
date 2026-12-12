# BrickEconomy value integration: plan

Status: proposal, revised 2026-12-11 after reading both the API reference and the Terms of Service
(updated 10/11/2026 on their site). Not started. Both pages return 403 to automated fetches, so they
were saved from a browser and read from those copies.

Goal: show what a household's sets are worth, using BrickEconomy's numbers where we have them,
within a hard limit of 100 API calls a day, and without breaking `docs/PLAN.md` rule 6 ("No
background downloading"). Everything stays in Brick Bin: nothing is sent to BrickEconomy except a set
number.

## 1. What the API gives us

Base URL `https://www.brickeconomy.com/api/v1/`. Every request needs three headers: `x-apikey`,
`Accept: application/json` and a `User-Agent` (a request without a User-Agent "can be refused
before it reaches the API"). Responses are `{ "data": ... }`; errors are
`{ "error": "<Code>", "message"?: "..." }`. Nodes are often missing, so every field is optional in
the zod schema.

**Quota.** 100 requests a day per API key, reset at 00:00 UTC. At the limit every request returns
`429 QuotaExceededError`. `GET /usage` returns `{ quota, used_today, remaining, resets_at,
writes_enabled }`, **does not count toward the quota and still answers when the quota is used up**.
So we never need to keep our own call counter: ask `/usage`.

**Per-minute limits.** Set lookups fall under "all other endpoints": 30 a minute. Going over
returns `429 TooManyRequestsError` with `Retry-After: 60`, and that does not count toward the daily
quota. A 100-call run therefore needs at least 2 s between calls (about 4 minutes).

**Caching.** Set responses are cached by BrickEconomy for 24 hours, and "each call still counts
toward your daily quota". Asking again for the same set inside 24 hours returns the same data and
wastes a call, so 24 hours is our minimum refetch age.

| Endpoint                                                                                      | Returns                                                                                          | Costs quota  | Use here                                          |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------ | ------------------------------------------------- |
| `GET usage`                                                                                   | quota, used, remaining, reset time                                                               | no           | **yes**, the budget                               |
| `GET set/{number}`                                                                            | one set: values, retail prices, retired state, forecast, growth, price events, "market momentum" | yes          | **yes**, the whole feature                        |
| `GET minifig/{number}`, `GET search/sets`, `GET search/minifigs`                              | minifig value; search results with no values (sets can be found by UPC/EAN)                      | presumably   | no (section 6)                                    |
| `GET collection/sets`, `collection/minifigs`, `collection/summary`, `wanted/*`, `salesledger` | the BrickEconomy **account's own** collection, wanted lists and sales                            | yes (1 each) | no: the household's collection lives in Brick Bin |
| `POST collection/*`, `POST wanted/*`                                                          | change the BrickEconomy account; write access must be switched on; one object per request        | yes          | **never** (section 6)                             |

"Presumably" means the page only says that `usage` is free. Confirm in the spike (section 8).

`GET set/{number}` accepts `10236` or `10236-1`, but "when a set has more than one variation, the
variation number is required". The fields we use, all optional except `retired`:

- `current_value_new`: sealed. For a retired set the estimated market value; for a set still at
  retail the market price if there is one, else the retail price.
- `current_value_used`, `current_value_used_low`, `current_value_used_high`: a complete used set.
  **Retired sets only**, and only when known.
- `retired`, `retired_date`, `retail_price_us`.

We read but do **not** store the forecasts, growth, `price_events_new` or `market_momentum` (section
9 says why). Values are decimals (`604.61`); we store integer cents (`Math.round(value * 100)`). Brick
Bin is USD-only (PLAN.md 6.6), so we never send `?currency=`.

Errors that matter: `400 UnknownObject` (set number not found, and the likely answer for an
off-brand number), `401 WrongCredentialsError` / `AuthenticationRequiredError`, `403`, `429` (two
kinds), and 5xx.

**Scope.** LEGO sets only. Off-brand sets (Mould King, CaDA and so on) cannot be valued here and
stay manual (or fall back to the retail-price rule below).

## 2. Decisions

1. **Button-driven, not scheduled.** An admin presses **Refresh values**; the server spends today's
   remaining calls on the stalest sets and stops. Nothing runs on a timer, so rule 6 stands and no
   exception is needed.
2. **`/usage` is the source of truth for the budget.** No local call ledger.
3. **BrickEconomy values live on the set** (`set_values`), because BrickEconomy values a set.
   **Nothing is written into a copy.** A copy's value shown on screen is _derived at read time_
   (section 5). Your own number always wins, and nothing is ever overwritten.
4. **Every copy that is not sealed is worth `0.67 ×` the new-in-box price** when neither you nor
   BrickEconomy has given a used value (decided 2026-12-11). The new-in-box price is BrickEconomy's
   `current_value_new` (the market value, so Ewok Village is $604.61 and the fallback is $405), or,
   when we have none, the set's retail price. The ratio is one constant in code
   (`USED_FALLBACK_RATIO` in `src/lib/value.ts`), easy to turn into a household setting later. Without
   an API key or a refresh the rule still works from the retail price.
5. **API key from the environment** (`BRICKECONOMY_API_KEY`). It is the household's own Premium
   key: never in the database, never in `audit_log` (add to `NEVER_LOG`), never in the image or the
   repo, never sent to the browser.
6. **USD and cents only.**
7. **LEGO-brand sets only** (`brands.is_lego`). Anything else is skipped, not counted as an error.
8. **Store only what we show.** Latest new / used values, retired state and retail price. No
   forecasts, growth, price events or history for now (section 9).

## 3. Data model (one new migration; never edit `drizzle/`)

**`set_values`**: one row per (`household_id`, `set_id`), household-scoped like every domain table.

| Column                                                                                 | Notes                                                                                        |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `household_id`, `set_id`                                                               | unique together                                                                              |
| `be_set_number`                                                                        | the number we asked for (`rb_set_num` if linked, else `set_number`, with `-1` added if bare) |
| `status`                                                                               | `ok`, `not_found`, `error`                                                                   |
| `fetched_at`                                                                           | last successful fetch                                                                        |
| `last_attempt_at`, `last_error`                                                        | last try and its error code, for backoff                                                     |
| `value_new_cents`, `value_used_cents`, `value_used_low_cents`, `value_used_high_cents` | null when BrickEconomy left them out                                                         |
| `retired`, `retired_date`                                                              | drives a "Retired" / "At retail" label                                                       |
| `retail_price_us_cents`                                                                | the fallback retail price when the set has no RRP of its own (section 5)                     |

**`value_runs`**: like `catalog_runs`: `id`, `started_at`, `finished_at`, `status`
(`running | succeeded | failed | stopped_quota`), `started_by_user_id`, counts (requested, fetched,
not found, errors), `quota_before`, `quota_after`, `error`. A partial unique index on
`status = 'running'` allows one run at a time. Startup marks leftovers failed (the
`markInterruptedRuns` pattern in `src/instrumentation.ts`).

**`copies` and `sets` do not change.** (An earlier draft added `copies.value_source` and an
auto-apply setting; deriving values at read time makes both unnecessary.)

Audit: one `value_run` row per run with the counts. No per-set or per-copy rows, because a refresh
changes no copy.

## 4. Rotation

Pure, clock-injected, unit-tested (`src/server/values/rules.ts`, in the style of
`src/server/catalog/rules.ts`).

```
planRefresh({ candidates, usage, requested, now }) -> { toFetch, skipped }
```

1. **Budget** = `min(requested ?? Infinity, usage.remaining - RESERVE)`, never below 0. `RESERVE`
   is 10 calls, kept back so a one-off "Refresh this set" still works after a bulk run.
2. **Candidates** = sets with at least one live copy, in an `is_lego` brand, with a set number.
3. **Skip** a candidate when:
   - it was fetched less than `MIN_AGE` ago (24 h floor; the "Refresh stale" button uses 7 days,
     so a small collection does not burn calls re-fetching the same sets),
   - `status = not_found` and the last attempt was under 30 days ago (so one unknown set cannot eat
     a call every day),
   - `status = error` and the last attempt was under 1 hour ago.
4. **Order**: never fetched first, then oldest `fetched_at`, then name. Take `budget` of them.
5. A 300-set collection is covered in three days of pressing the button, a 1,000-set one in ten.
   Because the order is oldest-first, skipping a day just delays the cycle; nothing is lost.

**The run** (outside the request, like the catalog import; the page polls a status route):

- `GET /usage` first. If `remaining - RESERVE <= 0`, refuse with "Resets at <time>".
- One request at a time, 2.5 s apart, 20 s timeout, `User-Agent: BrickBin/<version>
  (+https://brick-bin.app)`.
- Each result is written in its own transaction, so a crash keeps the progress.
- `QuotaExceededError`: stop, mark `stopped_quota`. `TooManyRequestsError`: wait `Retry-After`
  once, then stop. `WrongCredentialsError` / `AuthenticationRequiredError`: stop, say the key is
  wrong. `UnknownObject`: record `not_found`, continue. Three 5xx or timeouts in a row: stop.
- Read `/usage` again at the end for `quota_after`.

## 5. Showing a value: one derivation, used everywhere

A single pure function, `effectiveCopyValue(copy, set, setValue)` in `src/lib/value.ts`, returns
`{ cents, source } | null`. Order of precedence:

The **new-in-box price** `N` is `set_values.value_new_cents` when BrickEconomy gave one, else the
set's retail price (`sets.retail_price_cents`, the RRP you entered, else
`set_values.retail_price_us_cents`), else nothing.

| #   | Condition                                                      | Value              | `source` label shown beside it                                  |
| --- | -------------------------------------------------------------- | ------------------ | --------------------------------------------------------------- |
| 1   | The copy has its own `estimated_value_cents`                   | that number        | "Your value" (with the existing date)                           |
| 2   | Sealed, and `N` is known                                       | `N`                | "BrickEconomy, new", or "Retail price" when `N` fell back to it |
| 3   | Not sealed, and BrickEconomy gave `value_used`                 | `value_used_cents` | "BrickEconomy, used"                                            |
| 4   | Not sealed, row 3 does not apply, and `N` is known             | `round(0.67 × N)`  | "Estimated at 67% of new"                                       |
| 5   | Anything else (no `N`: no BrickEconomy value, no retail price) | none               | "Not valued"                                                    |

A sealed copy of a set BrickEconomy does not know (an off-brand set, say) is valued at its retail
price if one is specified, and is otherwise "Not valued" (decided 2026-12-11).

The one function feeds every surface, so they cannot disagree. Today's touch points are
`src/app/(app)/sets/[id]/page.tsx` (copy cards), `src/server/data/collection.ts` (totals and
breakdowns), `src/server/data/library.ts:206` (sort by value), and `src/server/data/visibility.ts`
(redaction):

- **Set page**: each copy card shows its value and the source label. A "Market value" block shows
  new, used (with the low-high range), retired or at retail, and "as of 3 days ago", with a
  "Refresh now" button. A copy form button "Freeze this value" copies the displayed value into
  `estimated_value_cents` and sets `valued_on`, for anyone who wants it pinned (it then counts as
  yours).
- **Collection page**: totals use the derived value. They say how much of the total is derived,
  for example "42 of 60 copies valued: 18 yours, 9 from BrickEconomy, 15 at 67% of new". The
  stale-value list now means _your own_ numbers older than a year, plus copies that are "Not
  valued".
- **Library**: sort by value uses the same rule, in SQL (a `CASE` over the same rows, so the
  query and `effectiveCopyValue` are tested against each other).
- **Restricted profiles** get none of it: the data layer returns no values, not a hidden element.
  Add tests like the existing value-redaction ones.
- **Attribution**: wherever a BrickEconomy number appears, plain text "Values from BrickEconomy"
  with a link, plus "estimates, not financial advice" (their investment disclaimer, section 9).
  **No BrickEconomy logo.**

## 6. Other endpoints: decided

You keep your collection in Brick Bin, so the account-level endpoints have nothing to offer.

- `collection/sets` was the one that would have made the quota irrelevant for an existing
  BrickEconomy collection. **Dropped.**
- `POST collection/*` and `POST wanted/*` would push Brick Bin's collection into BrickEconomy.
  **Not planned**: it sends household data to a third party, needs a write-enabled key, and costs
  a call per object.
- `wanted/sets` (retiring-soon flags), `search/sets?barcode=` (barcode to set number),
  `collection/summary`, `salesledger` and the minifig endpoints are skipped: the first two overlap
  what Rebrickable and our wishlist already do, the rest are the account's own figures or minifigs
  we do not track as owned items (PLAN.md section 15).

## 7. Privacy, visibility, config

- Visibility is enforced in the data layer: a new `src/server/data/values.ts` takes a
  `DataContext`, calls `assertNotRestricted` on every read, and only admins can start a bulk run
  (the status and start routes check the role like `requireAdminApi`). Members may refresh one set.
  Tests assert a restricted viewer never receives a value, and that the key never appears in any
  response, audit row or log line.
- The only outbound host is the configured base URL, and the only thing sent is a set number plus
  the key. Requests happen only when a person presses a button (rule 6).
- New env vars (add to `.env.example`): `BRICKECONOMY_API_KEY` (unset hides the integration, but the
  67% rule still works), `BRICKECONOMY_BASE_URL` (default `https://www.brickeconomy.com/api/v1`,
  e2e points it at a mock; `http` allowed only for loopback, as `REBRICKABLE_ALLOWED_ORIGINS` does).
  The reserve, minimum ages, spacing, cooldowns and the 0.67 ratio are constants in code, not
  settings.

## 8. Build order

1. **Spike (needs the real key).** Call `usage`, then a known set, a bare number with several
   variations, an unknown number and an off-brand number, reading `usage` between calls. Learn which
   of those spend quota and which error a bad variation gives. Write **synthetic** fixtures from the
   documented field names (section 9: real responses are not committed).
2. **Value rule, no network.** `src/lib/value.ts` (`effectiveCopyValue`, `USED_FALLBACK_RATIO`),
   wired into the set page, collection page and library sort, with tests for every row of the table
   in section 5 and the SQL/TypeScript agreement. This ships useful behavior without any API call.
3. **Core.** Migration (`set_values`, `value_runs`), `rules.ts` (rotation, ages, cooldowns, UTC
   rollover) with tests, the API client with zod schemas and error mapping.
4. **Run engine and settings.** The run loop, status route, Settings > Values with "Used 37 of 100
   today, resets in 4 h 12 m", the Refresh buttons, run history, the mock server for e2e.
5. **Surfaces.** Market value block, source labels, "Refresh now", "Freeze this value", attribution
   and disclaimer, collection page breakdown.

Each step ends with lint, format check, typecheck, unit tests and build passing, on a `feat/...`
branch merged by PR. Unit tests use an injected clock and a mock fetcher; CI never contacts
BrickEconomy.

## 9. Terms of Service: what they say and what we do about it

Read from the copy saved 2026-12-11 ("Updated 10/11/2026"). Their terms can change without notice,
so re-read them when something about this feature changes.

| What the terms say                                                                                                                                                                                                          | What we do                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Automated access:** scripts and scrapers are banned on every page, any speed. "The API is the only permitted way... available to Premium members within the limits published in the API reference."                       | We use only the API, only with a Premium key, and stay within 100 a day and 30 a minute. We never fetch the `url` or `api_url` links in responses (they are for people), and never fetch anything else on their site.                                              |
| **License:** a "limited, nonexclusive, non-transferable, personal license" for "personal or informational purposes only". No copying, distributing, displaying or making derivative works "except as expressly authorized". | Personal, self-hosted, household use matches the license. It does **not** cover other households or the public. Each household uses its own key. Never ship a key. Values must not appear on guest share links (PLAN.md section 15 already keeps prices off them). |
| **Copyright:** reproduction or distribution of their material without written consent is prohibited.                                                                                                                        | **Never commit real API responses** (fixtures are synthetic, and the repo may be public). The plan quotes field names only.                                                                                                                                        |
| **Trademark:** "BrickEconomy" and their logos may not be used "without prior written consent".                                                                                                                              | Text credit and link only, no logo.                                                                                                                                                                                                                                |
| **Investment disclaimer:** values and forecasts are estimates, "as is", not advice; "pricing information... represents BrickEconomy's estimate only".                                                                       | The "estimates, not financial advice" note (section 5). Forecasts are not shown at all in this first version.                                                                                                                                                      |
| **Multiple accounts / sharing:** no multiple accounts "without our permission"; the API reference says not to share the key.                                                                                                | One key per household, from the person who owns the Premium account. No key pooling, no extra accounts to get more quota.                                                                                                                                          |
| **Silent on:** whether API data may be stored in your own database, kept as history, or shown to other people in the same household.                                                                                        | We store only the latest values (decision 8) and show them to the household's members. **This is the one gray area; see below.**                                                                                                                                   |

**The gray area.** Nothing says you may not keep the latest value of the sets you own in your own
database for your own household, and the API exists to be used by software. But the license is
"personal" and "informational", and "display" is prohibited unless authorized, so the safest reading
is: **cache the latest numbers, show them to the people in the household, do not accumulate a
history, and do not redistribute.** That is why history, price events and forecasts are left out for
now. Before shipping, send a short email to BrickEconomy (their Contact Us page) asking:

> Hi, I'm building Brick Bin, a free self-hosted app for families to catalog their LEGO sets. With
> my own Premium API key, an admin presses a button that fetches the value of each set the family
> owns (one `set/{number}` call per set, within the 100-a-day quota, never automated) and stores the
> latest value in the family's own database, shown only to that household, with a "Values from
> BrickEconomy" credit. Is that OK? Would it also be OK to keep a history of those values over time
> to draw a trend line?

If they say yes to the second question, history (`set_value_history`, one row per set per fetch) and
a sparkline can come back as a later step. A no changes nothing else.

## 10. Open questions

None blocking. The Premium account and API key exist (2026-12-11); the key is needed for the spike
(section 8, step 1) and goes through the secret prompt, not into the repo or chat. Still open for
discussion: whether to use `collection/sets` and to push sets to BrickEconomy (section 6 currently
says no to both; being revisited).
