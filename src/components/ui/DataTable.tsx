import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Download, Search, Rows3 } from 'lucide-react';
import { Button } from './Button';
import { EmptyState, ErrorState, LoadingState } from './States';
import { downloadCsvFile, type CsvColumn } from '../../utils/csv';

export interface DataColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  sortValue?: (row: T) => string | number;
  render: (row: T) => ReactNode;
  csvValue?: (row: T) => string | number | boolean | null | undefined;
}

interface DataTableProps<T> {
  rows: T[];
  columns: DataColumn<T>[];
  keyField: (row: T) => string;
  searchText?: (row: T) => string;
  searchPlaceholder?: string;
  exportFilename?: string;
  onExportLogged?: (rowCount: number) => void;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  toolbarExtra?: ReactNode;
  defaultDense?: boolean;
  onRowClick?: (row: T) => void;
}

export function DataTable<T>({
  rows,
  columns,
  keyField,
  searchText,
  searchPlaceholder = 'Filter table...',
  exportFilename,
  onExportLogged,
  isLoading,
  error,
  onRetry,
  emptyTitle = 'No matching records',
  emptyDescription = 'Adjust your filters or add a new entry to populate this table.',
  emptyAction,
  toolbarExtra,
  defaultDense = true,
  onRowClick,
}: DataTableProps<T>) {
  const [query, setQuery] = useState('');
  const [dense, setDense] = useState(defaultDense);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [scrollTop, setScrollTop] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = rows;
    if (q && searchText) {
      list = rows.filter((r) => searchText(r).toLowerCase().includes(q));
    }
    if (sortKey) {
      const col = columns.find((c) => c.key === sortKey);
      if (col?.sortValue) {
        const getter = col.sortValue;
        list = [...list].sort((a, b) => {
          const va = getter(a);
          const vb = getter(b);
          const cmp =
            typeof va === 'number' && typeof vb === 'number'
              ? va - vb
              : String(va).localeCompare(String(vb));
          return sortDir === 'asc' ? cmp : -cmp;
        });
      }
    }
    return list;
  }, [rows, query, searchText, sortKey, sortDir, columns]);

  const handleSort = (col: DataColumn<T>) => {
    if (!col.sortValue) return;
    if (sortKey === col.key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(col.key);
      setSortDir('asc');
    }
  };

  const handleExport = () => {
    if (!exportFilename) return;
    const csvCols: CsvColumn<T>[] = columns
      .filter((c) => c.csvValue)
      .map((c) => ({ header: c.header, accessor: c.csvValue! }));
    if (csvCols.length === 0) return;
    downloadCsvFile(exportFilename, filtered, csvCols);
    onExportLogged?.(filtered.length);
  };

  const shouldVirtualize = filtered.length > 35;
  const rowHeight = dense ? 40 : 52;
  const viewportHeight = 520;
  const overscan = 6;
  const startIdx = shouldVirtualize
    ? Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
    : 0;
  const visibleCount = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
  const endIdx = shouldVirtualize
    ? Math.min(filtered.length, startIdx + visibleCount)
    : filtered.length;
  const renderedRows = shouldVirtualize ? filtered.slice(startIdx, endIdx) : filtered;
  const topSpacerPx = startIdx * rowHeight;
  const bottomSpacerPx = Math.max(0, (filtered.length - endIdx) * rowHeight);

  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState message={error} onRetry={onRetry} />;

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 bg-slate-50/70">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
          {searchText && (
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="search"
                aria-label={searchPlaceholder}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setScrollTop(0);
                }}
                placeholder={searchPlaceholder}
                className="hms-focus w-full min-h-[36px] rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs text-[#020B2D] placeholder:text-slate-500"
              />
            </div>
          )}
          {toolbarExtra}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs text-slate-500 tabular-nums">
            {filtered.length} {filtered.length === 1 ? 'row' : 'rows'}
          </span>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Rows3 className="h-3.5 w-3.5" />}
            onClick={() => setDense((d) => !d)}
            title="Toggle dense table mode"
          >
            {dense ? 'Dense' : 'Comfort'}
          </Button>
          {exportFilename && columns.some((c) => c.csvValue) && (
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Download className="h-3.5 w-3.5" />}
              onClick={handleExport}
              disabled={filtered.length === 0}
            >
              Export CSV
            </Button>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="p-6">
          <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />
        </div>
      ) : (
        <div
          onScroll={shouldVirtualize ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
          style={shouldVirtualize ? { maxHeight: viewportHeight } : undefined}
          className={`overflow-x-auto ${shouldVirtualize ? 'overflow-y-auto' : ''}`}
        >
          <table className="w-full border-collapse text-left">
            <thead className={shouldVirtualize ? 'sticky top-0 z-10' : undefined}>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                {columns.map((col) => {
                  const sortable = Boolean(col.sortValue);
                  const active = sortKey === col.key;
                  return (
                    <th
                      key={col.key}
                      scope="col"
                      aria-sort={sortable && active ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                      className={`px-4 py-2.5 whitespace-nowrap ${
                        col.align === 'right' ? 'text-right' : 'text-left'
                      }`}
                    >
                      {sortable ? (
                        <button
                          type="button"
                          onClick={() => handleSort(col)}
                          className="hms-focus inline-flex items-center gap-1 hover:text-[#020B2D] cursor-pointer"
                        >
                          <span>{col.header}</span>
                          {active ? (
                            sortDir === 'asc' ? (
                              <ArrowUp className="h-3 w-3" />
                            ) : (
                              <ArrowDown className="h-3 w-3" />
                            )
                          ) : (
                            <ArrowUpDown className="h-3 w-3 opacity-40" />
                          )}
                        </button>
                      ) : (
                        col.header
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs sm:text-sm text-[#020B2D]">
              {shouldVirtualize && topSpacerPx > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={columns.length} style={{ height: topSpacerPx, padding: 0 }} />
                </tr>
              )}
              {renderedRows.map((row) => (
                <tr
                  key={keyField(row)}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={`transition-colors hover:bg-slate-50/90 ${
                    onRowClick ? 'cursor-pointer' : ''
                  }`}
                >
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={`px-4 ${dense ? 'py-2' : 'py-3.5'} ${
                        col.align === 'right' ? 'text-right tabular-nums' : 'text-left'
                      }`}
                    >
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              ))}
              {shouldVirtualize && bottomSpacerPx > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={columns.length} style={{ height: bottomSpacerPx, padding: 0 }} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
