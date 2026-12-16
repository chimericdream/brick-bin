import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Every household table carries `householdId`. See AGENTS.md: all reads and writes go through
 * the data-access layer in `src/server/data/`, which requires a household context. The only
 * exception is the global `rb_*` reference catalog (docs/PLAN.md section 2).
 */

export const userRole = pgEnum('user_role', ['admin', 'member', 'restricted']);

export const households = pgTable('households', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    /** `restricted` is the kid profile: read-only, except for its own wishlist. */
    role: userRole('role').notNull().default('member'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('users_household_idx').on(t.householdId)],
);

export const sessions = pgTable(
  'sessions',
  {
    /** SHA-256 hash of the cookie token; the raw token is never stored. */
    id: text('id').primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

/** Who created or last changed a row. Nullable so deleting a user never deletes history. */
export const authorship = () => ({
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
});

/**
 * Soft delete. A row with `deletedAt` set is in the trash: hidden everywhere, but kept so it can be
 * restored until it is permanently deleted (by an admin, or automatically after the retention period).
 */
export const trashable = () => ({
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedByUserId: uuid('deleted_by_user_id').references(() => users.id, { onDelete: 'set null' }),
});

export const stamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const auditAction = pgEnum('audit_action', ['create', 'update', 'delete']);

/**
 * One row per change, written in the same transaction as the change. `changes` maps a field
 * name to `[before, after]`; it never contains secrets such as password hashes.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    action: auditAction('action').notNull(),
    changes: jsonb('changes').$type<Record<string, [unknown, unknown]>>().notNull().default({}),
    // clock_timestamp(), not now(): entries in one transaction still get distinct, ordered times.
    at: timestamp('at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index('audit_entity_idx').on(t.householdId, t.entityType, t.entityId, t.at),
    index('audit_household_at_idx').on(t.householdId, t.at),
  ],
);

// ---------------------------------------------------------------------------
// Catalog (household): brands, themes, sets, copies, places, tags
// ---------------------------------------------------------------------------

export const buildState = pgEnum('build_state', [
  'sealed',
  'opened',
  'in_progress',
  'built',
  'disassembled',
  'mixed',
]);

export const brands = pgTable(
  'brands',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** True for the seeded LEGO row: enables catalog lookup and LEGO.com instruction links. */
    isLego: boolean('is_lego').notNull().default(false),
    websiteUrl: text('website_url'),
    notes: text('notes'),
    ...authorship(),
    ...stamps(),
  },
  (t) => [
    index('brands_household_idx').on(t.householdId),
    uniqueIndex('brands_name_unique').on(t.householdId, sql`lower(${t.name})`),
  ],
);

export const themes = pgTable(
  'themes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => themes.id, { onDelete: 'set null' }),
    /** Null means any brand. */
    brandId: uuid('brand_id').references(() => brands.id, { onDelete: 'set null' }),
    /** Rebrickable theme id; null for themes you made yourself. */
    rbThemeId: integer('rb_theme_id'),
    ...authorship(),
    ...stamps(),
  },
  (t) => [index('themes_household_idx').on(t.householdId)],
);

export const locations = pgTable(
  'locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => locations.id, {
      onDelete: 'set null',
    }),
    ...trashable(),
    ...authorship(),
    ...stamps(),
  },
  (t) => [index('locations_household_idx').on(t.householdId)],
);

/** The design: a set number from a brand. What we physically own lives in `copies`. */
export const sets = pgTable(
  'sets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id),
    /** As printed on the box (`10294`, `10294-1`, `C61042W`). Optional for unnumbered kits. */
    setNumber: text('set_number'),
    name: text('name').notNull(),
    themeId: uuid('theme_id').references(() => themes.id, { onDelete: 'set null' }),
    year: integer('year'),
    pieceCount: integer('piece_count'),
    minifigCount: integer('minifig_count'),
    minAge: integer('min_age'),
    description: text('description'),
    /** Original retail price in cents. Hidden from restricted profiles. */
    retailPriceCents: integer('retail_price_cents'),
    /** Relative path under DATA_DIR. */
    coverImage: text('cover_image'),
    /** Rebrickable id when linked (`10294-1`); drives re-sync and the set's part inventory. */
    rbSetNum: text('rb_set_num'),
    rbInventoryVersion: integer('rb_inventory_version'),
    designer: text('designer'),
    hiddenFromRestricted: boolean('hidden_from_restricted').notNull().default(false),
    notes: text('notes'),
    ...trashable(),
    ...authorship(),
    ...stamps(),
  },
  (t) => [
    index('sets_household_idx').on(t.householdId),
    index('sets_brand_idx').on(t.brandId),
    uniqueIndex('sets_number_unique')
      .on(t.householdId, t.brandId, sql`lower(${t.setNumber})`)
      .where(sql`${t.deletedAt} is null and ${t.setNumber} is not null`),
  ],
);

/** A physical box someone owns, with its own build state, place, value and (later) missing pieces. */
export const copies = pgTable(
  'copies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    setId: uuid('set_id')
      .notNull()
      .references(() => sets.id, { onDelete: 'cascade' }),
    /** Null means "ours". */
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    locationId: uuid('location_id').references(() => locations.id, { onDelete: 'set null' }),
    buildState: buildState('build_state').notNull().default('sealed'),
    /** Date of the last full piece check; null means never checked. */
    piecesCheckedOn: date('pieces_checked_on', { mode: 'string' }),
    hasBox: boolean('has_box').notNull().default(true),
    hasInstructions: boolean('has_instructions').notNull().default(true),
    conditionNotes: text('condition_notes'),
    acquiredOn: date('acquired_on', { mode: 'string' }),
    pricePaidCents: integer('price_paid_cents'),
    estimatedValueCents: integer('estimated_value_cents'),
    valuedOn: date('valued_on', { mode: 'string' }),
    notes: text('notes'),
    ...trashable(),
    ...authorship(),
    ...stamps(),
  },
  (t) => [
    index('copies_household_idx').on(t.householdId),
    index('copies_set_idx').on(t.setId),
    index('copies_location_idx').on(t.locationId),
  ],
);

export const tags = pgTable(
  'tags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
  },
  (t) => [
    index('tags_household_idx').on(t.householdId),
    uniqueIndex('tags_name_unique').on(t.householdId, sql`lower(${t.name})`),
  ],
);

export const setTags = pgTable(
  'set_tags',
  {
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    setId: uuid('set_id')
      .notNull()
      .references(() => sets.id, { onDelete: 'cascade' }),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.setId, t.tagId] })],
);

// ---------------------------------------------------------------------------
// Reference catalog (global): Rebrickable CSVs. Written only by the catalog import; no household_id.
// Household rows point at these by natural keys (set_num, part_num, color_id, fig_num), never by
// foreign key, so replacing the catalog cannot break or cascade into household data.
// ---------------------------------------------------------------------------

export const rbThemes = pgTable('rb_themes', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  parentId: integer('parent_id'),
});

export const rbColors = pgTable('rb_colors', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  rgb: text('rgb').notNull(),
  isTrans: boolean('is_trans').notNull(),
  numParts: integer('num_parts'),
  numSets: integer('num_sets'),
  y1: integer('y1'),
  y2: integer('y2'),
});

export const rbPartCategories = pgTable('rb_part_categories', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
});

export const rbParts = pgTable(
  'rb_parts',
  {
    partNum: text('part_num').primaryKey(),
    name: text('name').notNull(),
    partCatId: integer('part_cat_id'),
    partMaterial: text('part_material'),
  },
  (t) => [
    index('rb_parts_name_idx').on(sql`lower(${t.name})`),
    index('rb_parts_cat_idx').on(t.partCatId),
  ],
);

export const rbPartRelationships = pgTable(
  'rb_part_relationships',
  {
    relType: text('rel_type').notNull(),
    childPartNum: text('child_part_num').notNull(),
    parentPartNum: text('parent_part_num').notNull(),
  },
  (t) => [
    index('rb_part_rel_parent_idx').on(t.parentPartNum),
    index('rb_part_rel_child_idx').on(t.childPartNum),
  ],
);

export const rbElements = pgTable(
  'rb_elements',
  {
    elementId: text('element_id').notNull(),
    partNum: text('part_num').notNull(),
    colorId: integer('color_id').notNull(),
    designId: text('design_id'),
  },
  (t) => [index('rb_elements_part_color_idx').on(t.partNum, t.colorId)],
);

export const rbSets = pgTable(
  'rb_sets',
  {
    setNum: text('set_num').primaryKey(),
    name: text('name').notNull(),
    year: integer('year'),
    themeId: integer('theme_id'),
    numParts: integer('num_parts'),
    imgUrl: text('img_url'),
  },
  (t) => [index('rb_sets_name_idx').on(sql`lower(${t.name})`)],
);

export const rbMinifigs = pgTable('rb_minifigs', {
  figNum: text('fig_num').primaryKey(),
  name: text('name').notNull(),
  numParts: integer('num_parts'),
  imgUrl: text('img_url'),
});

export const rbInventories = pgTable(
  'rb_inventories',
  {
    id: integer('id').primaryKey(),
    version: integer('version').notNull(),
    setNum: text('set_num').notNull(),
  },
  (t) => [index('rb_inventories_set_idx').on(t.setNum)],
);

export const rbInventoryParts = pgTable(
  'rb_inventory_parts',
  {
    inventoryId: integer('inventory_id').notNull(),
    partNum: text('part_num').notNull(),
    colorId: integer('color_id').notNull(),
    quantity: integer('quantity').notNull(),
    isSpare: boolean('is_spare').notNull(),
    imgUrl: text('img_url'),
  },
  (t) => [index('rb_inventory_parts_inv_idx').on(t.inventoryId)],
);

export const rbInventoryMinifigs = pgTable(
  'rb_inventory_minifigs',
  {
    inventoryId: integer('inventory_id').notNull(),
    figNum: text('fig_num').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (t) => [index('rb_inventory_minifigs_inv_idx').on(t.inventoryId)],
);

export const rbInventorySets = pgTable(
  'rb_inventory_sets',
  {
    inventoryId: integer('inventory_id').notNull(),
    setNum: text('set_num').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (t) => [index('rb_inventory_sets_inv_idx').on(t.inventoryId)],
);

export const rbColorMappings = pgTable('rb_color_mappings', {
  id: integer('id').notNull(),
  extSystem: text('ext_system').notNull(),
  extId: text('ext_id').notNull(),
  extDescr: text('ext_descr'),
  isExportId: boolean('is_export_id').notNull(),
  isImportId: boolean('is_import_id').notNull(),
});

export const rbPartMappings = pgTable(
  'rb_part_mappings',
  {
    partNum: text('part_num').notNull(),
    extSystem: text('ext_system').notNull(),
    extId: text('ext_id').notNull(),
    isExportId: boolean('is_export_id').notNull(),
    isImportId: boolean('is_import_id').notNull(),
  },
  (t) => [index('rb_part_mappings_part_idx').on(t.partNum)],
);

export const rbSetMappings = pgTable(
  'rb_set_mappings',
  {
    setNum: text('set_num').notNull(),
    extSystem: text('ext_system').notNull(),
    extId: text('ext_id').notNull(),
  },
  (t) => [index('rb_set_mappings_set_idx').on(t.setNum)],
);

// ---------------------------------------------------------------------------
// Catalog import bookkeeping (global)
// ---------------------------------------------------------------------------

export const catalogRunStatus = pgEnum('catalog_run_status', ['running', 'succeeded', 'failed']);

export const catalogRuns = pgTable(
  'catalog_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    status: catalogRunStatus('status').notNull().default('running'),
    startedByUserId: uuid('started_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** Where the file list came from: the app fetched the page, or an admin pasted it. */
    source: text('source').notNull().default('pasted'),
    error: text('error'),
    /** Current step and progress, shown while running. */
    step: text('step'),
    filesDone: integer('files_done').notNull().default(0),
    filesTotal: integer('files_total').notNull().default(0),
    bytesDownloaded: bigint('bytes_downloaded', { mode: 'number' }).notNull().default(0),
    filesDownloaded: integer('files_downloaded').notNull().default(0),
    filesSkipped: integer('files_skipped').notNull().default(0),
    rowsLoaded: bigint('rows_loaded', { mode: 'number' }).notNull().default(0),
    /** Notes for the run summary (dropped links, colour name mismatches, and so on). */
    notes: jsonb('notes').$type<string[]>().notNull().default([]),
  },
  // At most one import runs at a time: a second insert with status 'running' fails.
  (t) => [
    uniqueIndex('catalog_runs_one_running')
      .on(t.status)
      .where(sql`${t.status} = 'running'`),
  ],
);

export const catalogFileKind = pgEnum('catalog_file_kind', [
  'csv_archive',
  'ldraw_zip',
  'schema_svg',
  'downloads_page',
]);

/** One row per remote file. Drives "only changed files" and the once-a-day-per-URL rule. */
export const catalogFiles = pgTable('catalog_files', {
  url: text('url').primaryKey(),
  kind: catalogFileKind('kind').notNull(),
  /** LDraw files only. */
  colorId: integer('color_id'),
  colorName: text('color_name'),
  /** The date the downloads page shows for the file. */
  remoteDate: timestamp('remote_date', { withTimezone: true }),
  etag: text('etag'),
  lastModified: text('last_modified'),
  bytes: bigint('bytes', { mode: 'number' }),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }),
  extractedAt: timestamp('extracted_at', { withTimezone: true }),
});

/** Which colours each part has an LDraw image in; rebuilt by each run. Used for fallback images. */
export const catalogPartImages = pgTable(
  'catalog_part_images',
  {
    partNum: text('part_num').notNull(),
    colorId: integer('color_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.partNum, t.colorId] })],
);

// ---------------------------------------------------------------------------
// Instructions
// ---------------------------------------------------------------------------

export const instructionKind = pgEnum('instruction_kind', ['file', 'link']);

/**
 * A building booklet for a set: a PDF stored on this server (uploaded, or saved from a link) or a
 * plain link. Instructions belong to the design (the set), not to a copy.
 */
export const setInstructions = pgTable(
  'set_instructions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    setId: uuid('set_id')
      .notNull()
      .references(() => sets.id, { onDelete: 'cascade' }),
    kind: instructionKind('kind').notNull(),
    /** "Book 1", "Alternate build: lion". */
    label: text('label').notNull(),
    /** Relative path under DATA_DIR (files only). */
    filePath: text('file_path'),
    fileBytes: bigint('file_bytes', { mode: 'number' }),
    /** SHA-256 of the file, which also catches a PDF uploaded twice. */
    sha256: text('sha256'),
    /** The address of a plain link. */
    url: text('url'),
    /** Where a saved PDF was downloaded from. */
    sourceUrl: text('source_url'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...trashable(),
    ...authorship(),
    ...stamps(),
  },
  (t) => [
    index('set_instructions_set_idx').on(t.setId),
    uniqueIndex('set_instructions_sha_unique')
      .on(t.setId, t.sha256)
      .where(sql`${t.deletedAt} is null and ${t.sha256} is not null`),
  ],
);

// ---------------------------------------------------------------------------
// Missing pieces
// ---------------------------------------------------------------------------

export const missingKind = pgEnum('missing_kind', ['part', 'minifig', 'other']);
export const missingResolution = pgEnum('missing_resolution', ['found', 'bought', 'substituted']);

/**
 * A piece a copy is missing. Parts and minifigs are real catalog items (part + colour + quantity),
 * so they can be grouped into a shopping list; `other` is free text for things the catalog does not
 * have. Names are copied in when the row is made, so it still reads well if Rebrickable renames or
 * drops the part. A row is open while `resolved_at` is null.
 */
export const copyMissingItems = pgTable(
  'copy_missing_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    copyId: uuid('copy_id')
      .notNull()
      .references(() => copies.id, { onDelete: 'cascade' }),
    kind: missingKind('kind').notNull(),
    rbPartNum: text('rb_part_num'),
    rbColorId: integer('rb_color_id'),
    rbFigNum: text('rb_fig_num'),
    quantity: integer('quantity').notNull(),
    snapshotName: text('snapshot_name'),
    snapshotColorName: text('snapshot_color_name'),
    snapshotImage: text('snapshot_image'),
    /** For `other`: a non-catalog piece, a sticker sheet, a printed tile. */
    description: text('description'),
    /** True when picked from the set's own inventory; false when picked from the whole catalog. */
    fromInventory: boolean('from_inventory').notNull().default(false),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedByUserId: uuid('resolved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resolution: missingResolution('resolution'),
    notes: text('notes'),
    ...authorship(),
    ...stamps(),
  },
  (t) => [
    index('copy_missing_copy_idx').on(t.copyId),
    index('copy_missing_part_idx').on(t.rbPartNum, t.rbColorId),
    // Adding the same part and colour again raises the quantity instead of making a second row.
    uniqueIndex('copy_missing_open_unique')
      .on(
        t.copyId,
        t.kind,
        sql`coalesce(${t.rbPartNum}, '')`,
        sql`coalesce(${t.rbColorId}, -999999)`,
        sql`coalesce(${t.rbFigNum}, '')`,
      )
      .where(sql`${t.resolvedAt} is null and ${t.kind} <> 'other'`),
  ],
);

// ---------------------------------------------------------------------------
// Wishlist
// ---------------------------------------------------------------------------

/** One person's wish. `requestedByUserId` is whose list it is on. */
export const wishlistItems = pgTable(
  'wishlist_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    requestedByUserId: uuid('requested_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    brandId: uuid('brand_id').references(() => brands.id, { onDelete: 'set null' }),
    setNumber: text('set_number'),
    rbSetNum: text('rb_set_num'),
    /** Relative path under DATA_DIR. */
    coverImage: text('cover_image'),
    url: text('url'),
    /** The price seen. Hidden from, and never entered by, kid profiles. */
    priceCents: integer('price_cents'),
    /** For gift-givers. */
    notes: text('notes'),
    ...trashable(),
    ...authorship(),
    ...stamps(),
  },
  (t) => [
    index('wishlist_household_idx').on(t.householdId),
    index('wishlist_requester_idx').on(t.requestedByUserId),
  ],
);

/**
 * "I bought this": a mark only its maker can ever see. Every read filters to the viewer's own rows
 * in SQL, including for admins. Writing a mark creates no audit entry and no authorship stamp, and
 * never touches the item, so neither the activity log nor "last edited" can reveal it. There is
 * deliberately no `created_by` column and no timestamps on the item side.
 */
export const wishlistPurchases = pgTable(
  'wishlist_purchases',
  {
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => wishlistItems.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purchasedOn: date('purchased_on', { mode: 'string' }).notNull(),
    note: text('note'),
    /** The marker has seen that the item was removed from the list and dismissed the notice. */
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.userId] }),
    index('wishlist_purchases_user_idx').on(t.userId),
  ],
);

// ---------------------------------------------------------------------------
// BrickEconomy (docs/BRICKECONOMY_PLAN.md section 4)
// ---------------------------------------------------------------------------

export const beSyncStatus = pgEnum('be_sync_status', ['synced', 'error', 'not_found', 'uncertain']);

/**
 * One row per copy we have pushed (or tried to push) to BrickEconomy: what we last sent, and its id
 * there. The pending changes are derived by comparing this with each copy's current state, so there
 * is no "dirty" flag to keep up to date. The copy is `on delete set null` on purpose: purging a
 * trashed copy must not lose the item id needed to remove it from BrickEconomy.
 */
export const beCopySync = pgTable(
  'be_copy_sync',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    copyId: uuid('copy_id').references(() => copies.id, { onDelete: 'set null' }),
    /** BrickEconomy's id for the copy. Null until an add has succeeded. */
    beItemId: bigint('be_item_id', { mode: 'number' }),
    /** The set number last sent, or attempted. */
    sentSetNumber: text('sent_set_number').notNull(),
    /** `new`, `used_as_new`, `used_complete` or `used_incomplete`. */
    sentCondition: text('sent_condition').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    status: beSyncStatus('status').notNull().default('synced'),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    lastError: text('last_error'),
    /** From the latest collection pull. */
    beValueCents: integer('be_value_cents'),
    beRetired: boolean('be_retired'),
    beValueAt: timestamp('be_value_at', { withTimezone: true }),
    ...stamps(),
  },
  (t) => [
    index('be_copy_sync_household_idx').on(t.householdId),
    // Null copy ids (purged copies) and null item ids (adds that have not worked) may repeat.
    uniqueIndex('be_copy_sync_copy_idx').on(t.copyId),
    uniqueIndex('be_copy_sync_item_idx').on(t.householdId, t.beItemId),
  ],
);

export const beLookupStatus = pgEnum('be_lookup_status', ['ok', 'not_found', 'error']);

/** What a single-set lookup (`set/{number}`) last returned. The fallback for sets the pull does not value. */
export const setValues = pgTable(
  'set_values',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    setId: uuid('set_id')
      .notNull()
      .references(() => sets.id, { onDelete: 'cascade' }),
    /** The number we asked for. */
    beSetNumber: text('be_set_number').notNull(),
    status: beLookupStatus('status').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    lastError: text('last_error'),
    valueNewCents: integer('value_new_cents'),
    valueUsedCents: integer('value_used_cents'),
    valueUsedLowCents: integer('value_used_low_cents'),
    valueUsedHighCents: integer('value_used_high_cents'),
    retired: boolean('retired'),
    retiredDate: date('retired_date', { mode: 'string' }),
    retailPriceUsCents: integer('retail_price_us_cents'),
    ...stamps(),
  },
  (t) => [uniqueIndex('set_values_set_idx').on(t.householdId, t.setId)],
);

export const beRunKind = pgEnum('be_run_kind', ['sync', 'refresh']);
export const beRunStatus = pgEnum('be_run_status', [
  'running',
  'succeeded',
  'failed',
  'stopped_quota',
]);

/** One row per press of Sync or Refresh. Like `catalog_runs`, but per household. */
export const beRuns = pgTable(
  'be_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    kind: beRunKind('kind').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    status: beRunStatus('status').notNull().default('running'),
    startedByUserId: uuid('started_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    adds: integer('adds').notNull().default(0),
    updates: integer('updates').notNull().default(0),
    removes: integer('removes').notNull().default(0),
    unknownRemoved: integer('unknown_removed').notNull().default(0),
    pulls: integer('pulls').notNull().default(0),
    lookups: integer('lookups').notNull().default(0),
    notFound: integer('not_found').notNull().default(0),
    errors: integer('errors').notNull().default(0),
    /** Set number, condition and item id of each unknown copy removed, so it can be re-added by hand. */
    removedUnknown: jsonb('removed_unknown')
      .$type<{ setNumber: string; condition: string | null; itemId: number | null }[]>()
      .notNull()
      .default([]),
    quotaBefore: integer('quota_before'),
    quotaAfter: integer('quota_after'),
    error: text('error'),
    /** Copies the run set out to send, once its plan is made. Null until then (and for a refresh). */
    planned: integer('planned'),
    /** Copies dealt with so far, whether or not BrickEconomy took them. */
    processed: integer('processed').notNull().default(0),
    /** What the run is doing now, for the page to show. */
    step: text('step'),
  },
  // One run at a time per household.
  (t) => [
    uniqueIndex('be_runs_one_running')
      .on(t.householdId)
      .where(sql`${t.status} = 'running'`),
    index('be_runs_household_idx').on(t.householdId, t.startedAt),
  ],
);

export const beUnknownCopies = pgEnum('be_unknown_copies', ['leave', 'delete']);

/** One row per household, made on first save; no row means the defaults. */
/** How the household's library is sorted. One row per household, made on first save. */
export const librarySettings = pgTable('library_settings', {
  householdId: uuid('household_id')
    .primaryKey()
    .references(() => households.id, { onDelete: 'cascade' }),
  /** Sort "The Milky Way Galaxy" under M: skip a leading word from `leadingArticles`. */
  ignoreLeadingArticles: boolean('ignore_leading_articles').notNull().default(false),
  /** The words skipped, lowercase. Kept when the switch is off, so turning it on again is one click. */
  leadingArticles: text('leading_articles')
    .array()
    .notNull()
    .default(sql`ARRAY['a', 'an', 'the']::text[]`),
  ...authorship(),
  ...stamps(),
});

export const beSettings = pgTable('be_settings', {
  householdId: uuid('household_id')
    .primaryKey()
    .references(() => households.id, { onDelete: 'cascade' }),
  /** What to do with copies in BrickEconomy that Brick Bin did not add. */
  unknownCopies: beUnknownCopies('unknown_copies').notNull().default('leave'),
  /** The latest collection pull: when, whether it held copies of ours, and the copies that were not. */
  lastPullAt: timestamp('last_pull_at', { withTimezone: true }),
  lastPullConfirmsOurs: boolean('last_pull_confirms_ours').notNull().default(false),
  lastPullUnknown: jsonb('last_pull_unknown')
    .$type<
      {
        itemId: number | null;
        setNumber: string;
        condition: string | null;
        valueCents: number | null;
        retired: boolean | null;
      }[]
    >()
    .notNull()
    .default([]),
  ...authorship(),
  ...stamps(),
});
