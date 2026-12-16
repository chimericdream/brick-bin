'use client';

import {
  createPaginatedRowModel,
  createSortedRowModel,
  rowPaginationFeature,
  rowSortingFeature,
  sortFn_text,
  tableFeatures,
  useTable,
  type ColumnDef,
} from '@tanstack/react-table';
import { IconArrowDown, IconArrowUp } from '@tabler/icons-react';

import { Money } from '@/components/ui/Money';
import { TableScroll } from '@/components/ui/TableScroll';
import ui from '@/components/ui/ui.module.css';
import type { Breakdown } from '@/server/data/collection';

import classes from './Collection.module.css';

const PAGE_SIZE = 10;

const features = tableFeatures({
  rowSortingFeature,
  rowPaginationFeature,
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortFns: { text: sortFn_text },
});

const columns: ColumnDef<typeof features, Breakdown>[] = [
  { id: 'name', header: 'Name', accessorFn: (r) => r.name, sortFn: 'text' },
  // Numbers sort biggest first on the first click; names sort A to Z.
  { id: 'copies', header: 'Copies', accessorFn: (r) => r.copies, sortDescFirst: true },
  { id: 'paid', header: 'Paid', accessorFn: (r) => r.paidCents, sortDescFirst: true },
  { id: 'value', header: 'Value', accessorFn: (r) => r.estimatedCents, sortDescFirst: true },
];

const initialState = {
  sorting: [{ id: 'value', desc: true }],
  pagination: { pageIndex: 0, pageSize: PAGE_SIZE },
};

/**
 * A breakdown of the collection (by brand, by theme). Click a heading to sort by it; a long list
 * is paged. Rows arrive already totaled, so this only orders and slices them.
 */
export function BreakdownTable({ title, rows }: { title: string; rows: Breakdown[] }) {
  const table = useTable({
    features,
    columns,
    data: rows,
    initialState,
    enableSortingRemoval: false,
    enableMultiSort: false,
  });
  const headingId = `h-${title.replaceAll(' ', '-').toLowerCase()}`;
  const { pageIndex, pageSize } = table.state.pagination;
  const total = rows.length;
  const first = pageIndex * pageSize + 1;
  const last = Math.min(total, first + pageSize - 1);

  return (
    <section aria-labelledby={headingId} className={`${ui.panel} ${ui.pad}`}>
      <div className={ui.panelHead}>
        <h2 id={headingId}>{title}</h2>
      </div>
      <TableScroll label={title}>
        <table className={ui.table}>
          <thead>
            <tr>
              {table.getHeaderGroups()[0]!.headers.map((header) => {
                const column = header.column;
                const sorted = column.getIsSorted();
                const numeric = column.id !== 'name';
                return (
                  <th
                    key={header.id}
                    scope="col"
                    className={numeric ? ui.r : undefined}
                    aria-sort={
                      sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined
                    }
                  >
                    <button
                      type="button"
                      className={classes.sortButton}
                      onClick={column.getToggleSortingHandler()}
                    >
                      {String(column.columnDef.header)}
                      <span className={classes.sortIcon} aria-hidden="true">
                        {sorted === 'asc' && <IconArrowUp size={14} stroke={2} />}
                        {sorted === 'desc' && <IconArrowDown size={14} stroke={2} />}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => {
              const r = row.original;
              return (
                <tr key={r.name}>
                  <th scope="row">{r.name}</th>
                  <td className={ui.r}>{r.copies}</td>
                  <td className={ui.r}>
                    <Money cents={r.paidCents} />
                  </td>
                  <td className={ui.r}>
                    <Money cents={r.estimatedCents} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableScroll>
      {total > pageSize && (
        <nav className={classes.pager} aria-label={`${title} pages`}>
          <span className={ui.small} aria-live="polite">
            {first}–{last} of {total}
          </span>
          <span className={classes.pagerButtons}>
            <button
              type="button"
              className={classes.pagerButton}
              onClick={() => table.previousPage()}
              disabled={!table.getCanPreviousPage()}
            >
              Previous
            </button>
            <button
              type="button"
              className={classes.pagerButton}
              onClick={() => table.nextPage()}
              disabled={!table.getCanNextPage()}
            >
              Next
            </button>
          </span>
        </nav>
      )}
    </section>
  );
}
