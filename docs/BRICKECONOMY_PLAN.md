# BrickEconomy integration: plan

Status: built (steps 1 to 6 below), revised 2026-12-11 after reading the API reference and the Terms of
Service (updated 10/11/2026 on their site). The first run against a real account is still to do. Both pages return 403 to automated fetches, so they
were saved from a browser and read from those copies.

Goal: show what a household's LEGO sets are worth, using BrickEconomy's numbers, within a hard limit
of 100 API calls a day, without breaking `docs/PLAN.md` rule 6 ("No background downloading"), and
with a clear on-screen list of everything that has not yet been sent to BrickEconomy.

**The approach in one paragraph.** Brick Bin is the source of truth. An admin presses **Sync**; the
server pushes the LEGO copies that BrickEconomy does not have yet (or has wrong) into the
household's BrickEconomy collection, sending only a set number, a quantity and a condition. Then it
makes **one** `collection/sets` call that returns a value for every copy at once. The daily quota
only limits the initial push and later changes; a day's refresh costs one call. Single-set lookups
(`set/{number}`) stay as a fallback. Wishlists are not sent. A page lists every pending change.

## 1. What the API gives us

Base URL `https://www.brickeconomy.com/api/v1/`. Every request needs three headers: `x-apikey`,
`Accept: application/json` and a `User-Agent` (a request without a User-Agent "can be refused
before it reaches the API"). Responses are `{ "data": ... }`; errors are
`{ "error": "<Code>", "message"?: "..." }`. Nodes are often missing, so every field is optional in
the zod schemas.

**Quota.** 100 requests a day per API key, reset at 00:00 UTC. At the limit every request returns
`429 QuotaExceededError`. `GET /usage` returns `{ quota, used_today, remaining, resets_at,
writes_enabled }`, **does not count toward the quota and still answers when the quota is used up**.
So we keep no call counter of our own: ask `/usage`. `writes_enabled` tells us whether the key may
change the collection (switched on in the API profile page; changing the key switches it off).

**Per-minute limits.** Calls that change the collection: 60 a minute. Everything else we use,
including `set/{number}` and `collection/sets`: 30 a minute. Going over returns `429
TooManyRequestsError` with `Retry-After: 60`, which does not count toward the daily quota.

**Caching.** Set responses are cached by BrickEconomy for 24 hours, and "each call still counts
toward your daily quota". Asking again for the same set inside 24 hours wastes a call.

| Endpoint                                                                                             | Returns / does                                                                                                | Costs quota | Use here                |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------- | ----------------------- |
| `GET usage`                                                                                          | quota, used, remaining, reset time, `writes_enabled`                                                          | no          | **yes**, the budget     |
| `POST collection/sets/add`                                                                           | adds `quantity` (1 to 100) copies of one set, each with its own `item_id`, returned in `item_ids`             | yes (1)     | **yes**, push           |
| `POST collection/sets/update`                                                                        | changes fields of one copy (by `item_id`)                                                                     | yes (1)     | **yes**, push           |
| `POST collection/sets/remove`                                                                        | removes one copy (by `item_id`) or `quantity` detail-less copies                                              | yes (1)     | **yes**, push           |
| `GET collection/sets`                                                                                | **every copy in the account**: `set_number`, `condition`, `current_value`, `retired`, `item_id`, and more     | yes (1)     | **yes**, the daily pull |
| `GET set/{number}`                                                                                   | one set: new and used values, retail price, retired state (and forecast, growth, price events we do not keep) | yes         | **yes**, fallback       |
| `collection/minifigs`, `collection/summary`, `wanted/*`, `salesledger`, minifig and search endpoints | the account's own figures, minifigs, wanted lists, search results                                             | yes         | no                      |

**Measured in the spike (2026-12-12): every call costs 1, and only `usage` is free.** That includes
adds, updates, removes, a failed `set/{n}` lookup (`UnknownObject`), and a `collection/sets` pull of an
empty collection (`404 UserNotActiveError`). The response carries no rate-limit headers, so `/usage`
is the only way to know the balance.

Facts that shape the design:

- A copy only has an `item_id` once it has a detail (condition is one). **Everything we add carries
  a condition, so every copy we push has an `item_id`.** `add` with `quantity: 3` and a condition
  creates 3 copies, each with its own id, so three identical boxes cost one call.
- `update` and `remove` need `item_id` when more than one copy exists, so we store each id.
- A copy in the account **without** details has no `item_id`. We never create those, so any pulled
  copy without an `item_id` is not ours. `remove` can take `quantity` to remove that many
  detail-less copies of a set, which never touches ours.
- Condition values: `new`, `used_as_new`, `used_complete`, `used_incomplete`. Other detail fields
  (`paid_price`, `acquired_date`, `notes`, `collection`) are optional, and **we send none of them**.
- `set/{number}` takes `10236` or `10236-1`; "when a set has more than one variation, the variation
  number is required". Values are decimals (`604.61`); we store integer cents. USD only (never send
  `?currency=`).
- `current_value_used*` and the forecasts exist for **retired sets only**. We keep `current_value_new`,
  `current_value_used`, `retired` and `retail_price_us`, and do not keep forecasts, growth, price
  events or "market momentum".
- Errors that matter: `400 UnknownObject` (number not found), `400 GeneralError` (the docs say that
  after a failed write "request your collection before sending it again, since part of the change
  may have been made"), `401` (bad key), `403 ForbiddenError` (write access off), `409 ConflictError`,
  `429` (two kinds), 5xx.
- Everything is LEGO sets and minifigs only. Off-brand sets are never sent.

## 2. Decisions

1. **Brick Bin is the source of truth; the flow is one-way.** We push; BrickEconomy never changes a
   Brick Bin copy. From the pull we keep only values and a "still there" check. We never read back
   price paid, dates or notes. (Decided 2026-12-11.) Copies we did not create are handled by the
   setting in decision 10.
2. **Send the bare minimum:** `set_number`, `quantity` and `condition`. No price paid, acquired date,
   notes, named collection, owner, location or anything else.
3. **Pending changes are derived, not tracked.** We compare what each copy should look like in
   BrickEconomy (from its current state) with a record of what we last sent. There is no "dirty"
   flag to keep up to date in every copy mutation, so nothing can be missed, and the pending page
   is always right.
4. **A person presses a button.** **Sync** spends today's remaining budget on pending changes, then
   makes one pull. Nothing runs on a timer, so rule 6 stands.
5. **`set/{number}` stays as a fallback** for sets that are not synced yet, were not found, or a
   "Refresh now" on one set. Those use the stalest-first rotation in section 5.
6. **No wishlists.** Only owned copies are sent.
7. **A copy's displayed value is derived at read time** (section 6). Your own number wins, and
   nothing is written into a copy. Non-sealed copies fall back to `0.75 ×` the new-in-box price
   (raised from 0.67 on 2026-12-12 to sit nearer BrickEconomy's own used discount).
8. **API key from the environment** (`BRICKECONOMY_API_KEY`). It is the household's own Premium key:
   never in the database, never in `audit_log` (add to `NEVER_LOG`), never in the image or the repo,
   never sent to the browser.
9. **USD and cents only. LEGO-brand sets only** (`brands.is_lego`).
10. **A setting decides what happens to copies in BrickEconomy that Brick Bin did not add**
    ("unknown copies"), with two choices (decided 2026-12-12): **Leave them alone** (the default) or
    **Delete them from BrickEconomy**. Details and safeguards are in 3.6.
11. **No email to BrickEconomy.** The API is being used for what it is documented to do. Revisit
    only if value history is added later (section 10).

## 3. How sync works

### 3.1 The desired state of a copy

For each live copy of a set that is eligible, Brick Bin works out what BrickEconomy should hold:

- **Eligible**: the set's brand is LEGO, the set has a number, and the copy is not in the trash.
  Anything else is shown as "Not sent" with the reason (off-brand, no set number, set number
  unknown to BrickEconomy), never silently dropped.
- **Set number** sent: `rb_set_num` if the set is linked to the catalog, otherwise `set_number`
  (with `-1` added if it has no variation).
- **Condition**, from build state and open missing pieces (mapping approved 2026-12-12):

| Brick Bin copy                                                                   | Sent as           |
| -------------------------------------------------------------------------------- | ----------------- |
| `sealed`                                                                         | `new`             |
| `opened` (opened, not built), no open missing pieces                             | `used_as_new`     |
| `in_progress`, `built`, `disassembled`, no missing pieces                        | `used_complete`   |
| `mixed` (parted into bulk bins), or any non-sealed copy with open missing pieces | `used_incomplete` |

Changing between `in_progress`, `built` and `disassembled` changes nothing sent, so it costs no
call. Only a change of class (for example built to sealed, or a missing piece found) does.

### 3.2 What was last sent

`be_copy_sync` (section 4) holds one row per copy we have pushed: the BrickEconomy `item_id`, the
set number and condition we sent, and when. It is written in the same transaction as the response
that created it.

### 3.3 The difference is the pending list

| Pending change | When                                                                      | Call                                      |
| -------------- | ------------------------------------------------------------------------- | ----------------------------------------- |
| **Add**        | an eligible copy has no sync row                                          | `add` {set_number, quantity, condition}   |
| **Update**     | the sync row's condition differs from the desired condition               | `update` {set_number, item_id, condition} |
| **Remove**     | a sync row exists but its copy is trashed, deleted, or no longer eligible | `remove` {set_number, item_id}            |
| **Renumber**   | the set number we last sent differs from the desired one                  | a remove, then an add (2 calls)           |

Identical adds are grouped: copies with the same set number and condition become one call with
`quantity: N`, and the returned `item_ids` are assigned to those copies (they are interchangeable).
A group larger than 100 is split into calls of at most 100 (the API limit), and every call counts
in the budget.
Restoring a trashed copy before the next sync cancels its pending removal; restoring one after
BrickEconomy removed it makes a new pending add.

### 3.4 The run

1. `GET /usage`. Refuse with a clear message if the key is missing or wrong, or
   `writes_enabled` is false ("Switch on write access in your BrickEconomy API profile").
2. **Budget** = `usage.remaining - RESERVE` (10), minus 2 held back for the pulls.
3. **Opening pull**: one `GET collection/sets`, skipped when nothing has changed since the last pull
   and it is under an hour old, and skipped on the very first sync when nothing has been pushed
   (it would cost a call to learn an empty account is empty). A `404 UserNotActiveError` from a pull
   means "the collection is empty", not a failure. Matched to our rows by `item_id` it gives each copy's
   `current_value` and `retired`, stored on the sync row. It also reconciles:
   - a sync row whose `item_id` is not in the response (someone deleted it at BrickEconomy) is
     shown as "Missing at BrickEconomy: will be added again" and becomes a pending add;
   - an "uncertain" add is settled here (see the error rules below);
   - everything else in the response with no sync row is an **unknown copy**: see 3.6.
4. **Pushes**, in this order: **removes, updates, adds** (so wrong data is fixed before more is
   added), then, only if the setting says Delete, the **unknown-copy removals**. At least 1.5 s
   apart (the write limit is 60 a minute). Each response is saved in its own transaction, so a
   crash keeps the progress. Whatever does not fit in the budget stays pending and the next run
   continues; nothing is lost.
   **An add is recorded before it is sent**: the copies get an "uncertain" row first, which the
   response then turns into a synced row with its `item_id`s. A crash between BrickEconomy accepting
   an add and our saving the answer therefore leaves an uncertain row, which the next run settles
   from the pull, instead of leaving nothing and adding the copy twice. A refusal that proves
   nothing was created (quota, wrong key, no write access, rate limit) removes the row again.
5. **Closing pull**: only if this run added or updated copies, so they get values. An update clears
   the stored value of that copy at once, because it was for the old condition; until the pull
   supplies one, the copy falls back to row 3 or 5 of the value rule in section 6.
6. **Errors**:
   - `QuotaExceededError`: stop, keep the rest pending.
   - `TooManyRequestsError`: wait `Retry-After` once, then stop.
   - `ForbiddenError`: stop, say write access is off.
   - `WrongCredentialsError`: stop, say the key is wrong.
   - `UnknownObject` on a set number: that set's rows get `not_found` and a 30-day cooldown, and the
     run goes on. The page shows what to fix.
   - `ConflictError` or `InvalidArgumentError`: that row gets the error text and the run goes on.
   - **A write that may have half-worked** (`GeneralError`, a timeout, or a 5xx): never retry it
     blindly, because a repeated `add` would create duplicates. Stop the run and mark the row
     "uncertain". The next run starts with the pull, and for an uncertain add it adopts exactly as
     many unknown `item_id`s of that set and condition as we expected, or leaves the row pending if
     none appeared. Only an `item_id` that was **not** in the previous pull is adopted, so a copy
     that was already in the account (one Brick Bin never created) is never taken over, even if its
     set and condition match. Adoption happens **before** any unknown-copy removal, so a Delete
     setting can never remove a copy we just made.
7. `GET /usage` again; the run row records `quota_before` and `quota_after`.

### 3.5 Scale

Roughly 400 copies in 330 distinct (set, condition) groups means about 330 write calls for the
first sync: four daily runs at 90 calls a day, with the pending page showing "Today: 88 calls, the
rest tomorrow". After that, each sync is the handful of changes since last time plus one or two
pulls.

### 3.6 Unknown copies: the setting

An **unknown copy** is a copy in the pulled collection that Brick Bin did not create: one with an
`item_id` we have no row for, or one with no `item_id` at all (a copy without details). They
usually come from adding things on the BrickEconomy site by hand, or from a collection that was
there before you started syncing.

**Settings > BrickEconomy > "Copies Brick Bin did not add"**, admins only, two choices:

| Choice                         | What a sync does                                                                                                                                                                                                                                          |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Leave them alone** (default) | Nothing. They are listed on the pending page as "Not ours: left alone", and never changed, counted or valued.                                                                                                                                             |
| **Delete them**                | Removes them from BrickEconomy, after our own pushes: one `remove` per copy with an `item_id`, and one `remove` with `quantity` per set for copies without details. Each is one call, spent from the same budget, so a large clean-up takes several days. |

Safeguards for Delete, because it deletes data in your BrickEconomy account (including a price paid,
dates and notes that Brick Bin never saw) and cannot be undone from here:

0. A copy without details appears in the pull as `condition: "new"` with no `item_id` (spike), so
   the list labels it "no details" instead of trusting that condition.
1. **Default is Leave.** Switching to Delete asks for a confirmation that says what it does and shows
   how many unknown copies exist right now.
2. **You can always see the list first.** The pending page shows every unknown copy (set, condition,
   `item_id`, value) in either mode. In Leave mode it says "left alone"; in Delete mode, "will be
   removed". The Sync confirm step names the count.
3. **Nothing is deleted unless the latest pull contains at least one of our own `item_id`s.** That
   stops a wrong or emptied account (a different key, a reset collection) from being wiped. A sync
   with nothing pushed yet therefore deletes nothing; deletions start once a push has been
   confirmed by a pull.
   3a. **Only what you confirmed is deleted.** The Sync confirm step sends the number of copies it
   named. A run reads the collection again before it deletes, so it can find copies that appeared
   since you looked. If it would remove more copies than you confirmed, it removes none of them,
   lists what it found, and the next Sync asks again with the new count.
4. **Our own copies are never touched**: removal by `item_id` for known ids only, and removal by
   `quantity` only reaches copies without details, which we never create.
5. **Uncertain adds are settled first** (3.4), so a half-worked write is adopted, not deleted.
6. **A record of what was removed**: the run keeps the set number, condition and `item_id` of each
   unknown copy it removed (not prices or notes), shown in the run history, so you can re-add them
   by hand.
7. The setting change is audited (`be_settings`), like any other setting.

## 4. Data model (one new migration; never edit `drizzle/`)

**`be_copy_sync`**: one row per copy we have pushed.

| Column                                         | Notes                                                                                                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `household_id`                                 |                                                                                                                                                                          |
| `copy_id`                                      | unique, **nullable, `on delete set null`**: purging a trashed copy must not lose the item id needed to remove it at BrickEconomy; a row with no copy is a pending remove |
| `be_item_id`                                   | bigint, from the `add` response                                                                                                                                          |
| `sent_set_number`, `sent_condition`, `sent_at` | what we last sent                                                                                                                                                        |
| `status`                                       | `synced`, `error`, `not_found`, `uncertain`                                                                                                                              |
| `last_attempt_at`, `last_error`                | for the pending page and the 30-day cooldown                                                                                                                             |
| `be_value_cents`, `be_retired`, `be_value_at`  | from the latest pull                                                                                                                                                     |

**`set_values`**: for the `set/{number}` fallback, one row per (`household_id`, `set_id`):
`be_set_number`, `status`, `fetched_at`, `last_attempt_at`, `last_error`, `value_new_cents`,
`value_used_cents`, `value_used_low_cents`, `value_used_high_cents`, `retired`, `retired_date`,
`retail_price_us_cents`.

**`be_runs`**: like `catalog_runs`: `kind` (`sync` or `refresh`), `started_at`, `finished_at`,
`status` (`running | succeeded | failed | stopped_quota`), `started_by_user_id`, counts (adds,
updates, removes, unknown removed, pulls, lookups, not found, errors), `removed_unknown` (jsonb: set
number, condition, `item_id` of each unknown copy removed), `quota_before`, `quota_after`, `error`,
and (migration `0003`) `planned`, `processed` and `step`, which a sync updates as it goes so the
page can show "14 of 36 copies" and what it is doing, even after a reload.
A partial unique index on `status = 'running'` allows one run at a time. Startup marks leftovers
failed (the `markInterruptedRuns` pattern).

**`be_settings`**: one row per household, created on first save; no row means the defaults.
`household_id` (primary key), `unknown_copies` (`leave | delete`, default `leave`), authorship and
stamps.

`copies` and `sets` do not change. Audit: one `be_run` row per run with the counts, and a
`be_settings` row when the setting changes. A sync changes no Brick Bin data, so there are no
per-copy audit rows.

## 5. Fallback: `set/{number}` rotation

For sets that are not synced yet, were not found, or when someone presses "Refresh now". Pure,
clock-injected, unit-tested (`src/server/values/rules.ts`, in the style of
`src/server/catalog/rules.ts`).

1. **Budget** = `min(requested, usage.remaining - RESERVE)`.
2. **Candidates**: sets with a live LEGO copy that is **not synced** (synced sets are valued by the
   pull), plus any set whose pulled value is missing. A set someone picks with its own "Refresh
   now" is always a candidate, even if the pull values it; the skip rules below and the quota
   still apply.
3. **Skip** when fetched under 24 h ago (7 days for "Refresh stale"), when `not_found` and tried
   under 30 days ago, or when it errored under an hour ago.
4. **Order**: never fetched first, then oldest `fetched_at`, then name.
5. Requests are 2.5 s apart (30 a minute), each result saved in its own transaction.

## 6. Showing a value: one derivation, used everywhere

A single pure function, `effectiveCopyValue(copy, set, syncRow, setValue)` in `src/lib/value.ts`,
returns `{ cents, source } | null`. The **new-in-box price** `N` is `set_values.value_new_cents`
when we have one, else the set's retail price (`sets.retail_price_cents`, else
`set_values.retail_price_us_cents`), else nothing.

| #   | Condition                                                                                 | Value              | Label shown beside it                                         |
| --- | ----------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------- |
| 1   | The copy has its own `estimated_value_cents`                                              | that number        | "Your value" (with the existing date)                         |
| 2   | The copy is synced, its sent condition matches its current one, and a pulled value exists | `be_value_cents`   | "BrickEconomy"                                                |
| 3   | Sealed, and `N` is known                                                                  | `N`                | "BrickEconomy, new", or "Retail price" if `N` fell back to it |
| 4   | Not sealed, and BrickEconomy gave `value_used` (fallback lookup)                          | `value_used_cents` | "BrickEconomy, used"                                          |
| 5   | Not sealed, and `N` is known                                                              | `round(0.75 × N)`  | "Estimated at 75% of new"                                     |
| 6   | Anything else                                                                             | none               | "Not valued"                                                  |

A sealed copy BrickEconomy does not know (off-brand) is valued at its retail price if one is
specified, else "Not valued". The 0.75 ratio is one constant (`USED_FALLBACK_RATIO`).

**Row 2 uses BrickEconomy's own number for used copies too** (spike, 2026-12-12; decided
2026-12-12). The `set/{n}` endpoint gives no used value for a set still at retail, but the pull does
value a used copy of one (about 83% to 88% of the new value in the three samples we saw). So the
fallback ratio in row 5 only applies where BrickEconomy has given no number: copies not synced yet,
sets BrickEconomy does not know, and off-brand sets. The ratio is 0.75 (it began as 0.67 and was
raised to sit nearer BrickEconomy's average).

The one function feeds every surface: the copy cards on `src/app/(app)/sets/[id]/page.tsx`, the
collection totals in `src/server/data/collection.ts`, the sort by value in
`src/server/data/library.ts:206` (in SQL, tested against the TypeScript), and the redaction in
`src/server/data/visibility.ts`.

- **Set page**: each copy card shows its value, its label, and a sync badge (section 7). A "Market
  value" block shows new, used and "as of 3 days ago", with a "Refresh now" button. A "Freeze this
  value" button copies the displayed value into `estimated_value_cents` and sets `valued_on`.
- **Collection page**: totals use the derived value and say how much is derived ("42 of 60 copies
  valued: 18 yours, 24 from BrickEconomy, 15 at 75% of new"). The stale list now means your own
  numbers older than a year, plus copies that are "Not valued".
- **Restricted profiles** get none of it: the data layer returns no values, not a hidden element.
- **Attribution**: wherever a BrickEconomy number appears, plain text "Values from BrickEconomy"
  with a link, plus "estimates, not financial advice". No logo.

## 7. Seeing what has not been synced

Admin only. Settings > BrickEconomy (a small "Last synced 3 days ago, 12 pending" line beside the
link in Settings, like the catalog's "Last imported"). Needs a mockup before it is built (PLAN.md
section 9: design first), in the existing "Sorted by state" system.

**Top of the page**

- Connection: key present, write access on or off, "Used 37 of 100 today, resets in 4 h 12 m".
- Summary chips, each icon plus word, never colour alone: **To add 41**, **To update 3**, **To
  remove 2**, **In sync 312**, **Not sent 25**, **Needs attention 1**.
- The cost: "Sync now would use 38 calls (36 pushes + 1 pull), 5 stay for tomorrow". The button
  states what it will do.

**The list**: one row per pending item, filterable by kind and searchable by set.

| Set                      | Copy               | Change                              | Why                                  | Calls |
| ------------------------ | ------------------ | ----------------------------------- | ------------------------------------ | ----- |
| 10294 Titanic            | Sam's, Attic shelf | **Add** as `new`                    | never sent                           | 1     |
| 75192 Millennium Falcon  | Ours, Den          | **Update** `used_complete` to `new` | build state changed to sealed, 3 Mar | 1     |
| 21330 Home Alone         | Ours               | **Remove**                          | copy moved to trash, 9 Dec           | 1     |
| 10497 Galaxy Explorer ×3 | 3 copies           | **Add** ×3 as `used_complete`       | grouped: one call                    | 1     |

- Rows that fall beyond today's budget show "tomorrow".
- **Not sent** lists copies that cannot go and why: "Off-brand set", "No set number", "BrickEconomy
  does not know 12345-1: edit the number (retry after 10 Jan)".
- **Needs attention** shows errors with their text, "uncertain" writes and copies "Missing at
  BrickEconomy".
- **Not ours** lists the unknown copies from the latest pull (set, condition, value). The label
  follows the setting beside it: "left alone", or "will be removed" with an icon-plus-word
  warning. The setting itself sits at the top of this section ("Copies Brick Bin did not add":
  Leave them alone / Delete them), with the count of unknown copies right now.
- Each row links to the set and copy.
- **On the set page**, every copy card has a small badge: "In sync", "Pending add", "Pending
  update", "Pending removal", or "Not sent: off-brand", so you can see the state without leaving.
- **History** below: past runs with counts and any error (from `be_runs`).
- Nothing on this page changes any Brick Bin data, so it needs no `ConfirmDelete`. **Sync now**
  states, in its confirm step, how many copies it will remove from BrickEconomy, split into "ours"
  (trashed in Brick Bin) and "not ours" (only in Delete mode).
- The run history also lists the unknown copies a run removed (section 3.6, safeguard 6).

## 8. Privacy, visibility, config

- The only data sent to BrickEconomy is a set number, a quantity and a condition. Requests happen
  only when an admin presses a button.
- Visibility is enforced in the data layer: `src/server/data/values.ts` and `src/server/data/be-sync.ts`
  take a `DataContext`, call `assertNotRestricted` on every read, and starting a run is admin-only
  (the routes check the role like `requireAdminApi`). Tests assert a restricted viewer never receives a
  value or a sync state, and that the key never appears in any response, audit row or log line.
- New env vars (add to `.env.example`): `BRICKECONOMY_API_KEY` (unset hides the integration; the
  retail-price and 0.75 rules still work), `BRICKECONOMY_BASE_URL` (default
  `https://www.brickeconomy.com/api/v1`, e2e points it at a mock; `http` is allowed only for
  loopback, as `REBRICKABLE_ALLOWED_ORIGINS` does). The reserve, ages, spacing, cooldowns and the
  0.75 ratio are constants in code.

## 9. Build order

1. **Spike: done 2026-12-12.** It used 37 of that day's 100 calls and left the BrickEconomy
   collection empty again (a final pull returned the empty-collection 404). The raw log stays in a
   scratch folder outside the repo and is never committed. Findings, which section 3, 6 and 11 already
   reflect:
   - **Every call costs 1 quota unit**, including writes, failed lookups and the empty-collection 404. `usage` is free and always accurate; `writes_enabled` flipped from false to true when the
     profile switch was turned on.
   - **Bad numbers all look alike.** An unknown number, a bad variation (`10236-9`) and an
     off-brand-style number (`C61042W`) each returned `400 UnknownObject`. A bare `10236` works and
     comes back as `10236-1`, so we can store the normalized number.
   - **Writes behave as documented.** `add` with `quantity: 2` returned two `item_ids` for one call;
     `update` returned the `item_id`; every write response carries `owned`; ids are not consecutive.
   - **A copy without details** (add with no condition) has no `item_id` in the pull, and shows
     `condition: "new"` and a `paid_price` equal to the retail price. `remove` with `quantity: 1`
     removed exactly that copy (owned 3 to 2) and the copies with details survived, so the unknown-copy
     path in 3.6 works as designed.
   - **What a copy is worth.** For the retired Ewok Village, `used_as_new`, `used_complete` and
     `used_incomplete` all came back at the same value (the same figure, equal to the set's used value).
     Only new versus used changes the number; the three used conditions are bookkeeping. For sets
     still at retail the pull does give a used value, at a discount, about 12% to 17% below new (three sets sampled). The
     `set/{n}` endpoint gives no used value for such a set (confirmed for 75192-1).
   - The pull returns `retired` per copy, and top-level totals we ignore. `periods` was empty for a
     fresh account.
   - Still to do for the first real build: **synthetic** fixtures written from the field names above.
     Never commit real responses.
2. **Value rule, no network: done 2026-12-12** (branch `feat/effective-copy-value`).
   `src/lib/value.ts` with tests for every row of section 6 and the SQL/TypeScript agreement, wired
   into the set page, collection page and library sort. It already accepts the BrickEconomy inputs
   (`beCopyValueCents`, `beSet`) as optional, so the later steps only have to supply them. Until
   then it uses the copy's own number and the set's retail price. Where the retail price is the basis
   the label reads "Estimated at 75% of retail" rather than "of new".
3. **Core: done 2026-12-12** (branch `feat/effective-copy-value`). Migration `0001`, condition
   mapping, the pending-change derivation and the rotation as pure functions with tests (grouping,
   renumber, trashed and purged copies, restore, cooldowns), and the API client with zod schemas and
   error mapping.
4. **Run engine and status: done 2026-12-12, except the e2e mock** (branch
   `feat/brickeconomy-sync-engine`). The data layer (`src/server/data/be-sync.ts`, with migration
   `0002` for the latest pull), the sync run and the single-set refresh with a fake BrickEconomy that
   counts quota and queues failures, `POST /api/brickeconomy/sync`, `POST /api/brickeconomy/refresh`,
   `GET /api/brickeconomy/status`, and the startup clean-up of interrupted runs. Still to do: the
   BrickEconomy mock for Playwright (it needs Postgres, which was not available when this was
   built), to be added with the pages in step 6 so there is something to drive.
5. **Design review** of Settings > BrickEconomy and the copy-card badge. **Mockups drawn
   2026-12-12, awaiting review**, in `docs/design/brick-bin/mockups/`: `settings-brickeconomy.html`
   (the page), `-sync.html` and `-sync-delete.html` (the confirm dialogs), `-running.html`,
   `-off.html` (no key), `-badges.html` (badge wording) and `set-brickeconomy.html` (market-value
   block, value labels, sync line on each copy card).
6. **Pages: done 2026-12-14** (branch `feat/brickeconomy-pages`). Settings > BrickEconomy (the
   connection, summary, sync panel with its confirm dialogs, the pending list, not sent, needs
   attention, the unknown-copies setting and the history), the off state, the market-value block,
   value labels, Freeze this value and the sync line on each copy card, the attribution line, and the
   collection page's source summary. The value rule now reads BrickEconomy's numbers in the set
   page, the collection totals and the library sort (the SQL has a test that it agrees with
   `effectiveCopyValue`). The Playwright mock and `brickeconomy.spec.ts` are in. Decided at review:
   phones keep the horizontally scrolling table, and library tiles carry no sync badge.

Each step ends with lint, format check, typecheck, unit tests and build passing, on a `feat/...`
branch merged by PR. Unit tests use an injected clock and a mock fetcher; CI never contacts
BrickEconomy.

## 10. Terms of Service: what they say and what we do about it

Read from the copy saved 2026-12-11 ("Updated 10/11/2026"). The terms can change without notice, so
re-read them when something about this feature changes.

| What the terms say                                                                                                                                                                                                          | What we do                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Automated access:** scripts and scrapers are banned on every page, any speed. "The API is the only permitted way... available to Premium members within the limits published in the API reference."                       | We use only the API, only with a Premium key, within 100 a day and the per-minute limits. We never fetch the `url` or `api_url` links in responses (they are for people), and nothing else on their site.                                                          |
| **License:** a "limited, nonexclusive, non-transferable, personal license" for "personal or informational purposes only". No copying, distributing, displaying or making derivative works "except as expressly authorized". | Personal, self-hosted, household use matches the license. It does **not** cover other households or the public. Each household uses its own key. Never ship a key. Values must not appear on guest share links (PLAN.md section 15 already keeps prices off them). |
| **Copyright:** reproduction or distribution of their material without written consent is prohibited.                                                                                                                        | **Never commit real API responses** (fixtures are synthetic, and the repo may be public). The plan quotes field names only.                                                                                                                                        |
| **Trademark:** "BrickEconomy" and their logos may not be used "without prior written consent".                                                                                                                              | Text credit and link only, no logo.                                                                                                                                                                                                                                |
| **Investment disclaimer:** values and forecasts are estimates, "as is", not advice; "pricing information... represents BrickEconomy's estimate only".                                                                       | The "estimates, not financial advice" note (section 6). Forecasts are not shown or kept.                                                                                                                                                                           |
| **Multiple accounts / sharing:** no multiple accounts "without our permission"; the API reference says not to share the key.                                                                                                | One key per household, from the person who owns the Premium account. No key pooling, no extra accounts to get more quota.                                                                                                                                          |
| **Silent on:** storing API data in your own database, history, showing it to household members, and pushing a collection through "Change my collection".                                                                    | The write endpoints are documented API features for your own account, and we send only a set number, quantity and condition. We keep the latest values only. **This is the one gray area; see below.**                                                             |

**The gray area.** Nothing says you may not keep the latest value of the sets you own in your own
database for your own household, and the API exists to be used by software. But the license is
"personal" and "informational", and "display" is prohibited unless authorized, so the safest reading
is: **cache the latest numbers, show them to the people in the household, keep no history, and do
not redistribute.** That is why history, price events and forecasts are left out.

**Decision (2026-12-12): no email to BrickEconomy.** Pushing and pulling a collection is what the
"Change my collection" and "Get my sets" endpoints are documented for, so this plan goes ahead
without asking. Keeping a **history of values** is different: it means accumulating their numbers
over time, which is where the license's limits on copying and derivative works bite hardest. Adding
it later is a new decision, and the point at which to ask them.

## 11. Open questions

None. Decided: condition mapping, kept four-way after the spike showed the three used conditions
are valued alike (2026-12-12); no email to BrickEconomy (2026-12-12); the unknown-copies setting
(3.6); BrickEconomy's per-copy number wins over the fallback ratio, and the fallback is 0.75
(2026-12-12). The spike is done (section 9).
