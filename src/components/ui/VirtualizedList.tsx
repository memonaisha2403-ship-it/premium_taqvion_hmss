import { useMemo, useState, type ReactNode } from 'react';

interface VirtualizedListProps<T> {
  items: T[];
  itemHeight: number;
  containerHeight?: number;
  overscan?: number;
  keyExtractor: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => ReactNode;
  emptyMessage?: string;
  ariaLabel?: string;
}

export function VirtualizedList<T>({
  items,
  itemHeight,
  containerHeight = 420,
  overscan = 4,
  keyExtractor,
  renderItem,
  emptyMessage = 'No records available.',
  ariaLabel = 'Virtualized list',
}: VirtualizedListProps<T>) {
  const [scrollTop, setScrollTop] = useState(0);

  const { startIndex, endIndex, offsetY, totalHeight } = useMemo(() => {
    const total = items.length * itemHeight;
    const visibleCount = Math.ceil(containerHeight / itemHeight);
    const start = Math.max(0, Math.floor(scrollTop / itemHeight) - overscan);
    const end = Math.min(items.length, start + visibleCount + overscan * 2);
    return {
      startIndex: start,
      endIndex: end,
      offsetY: start * itemHeight,
      totalHeight: total,
    };
  }, [items.length, itemHeight, containerHeight, overscan, scrollTop]);

  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-600">
        {emptyMessage}
      </div>
    );
  }

  const visibleSlice = items.slice(startIndex, endIndex);

  return (
    <div
      role="region"
      aria-label={ariaLabel}
      tabIndex={0}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      style={{ height: Math.min(containerHeight, totalHeight + 2) }}
      className="hms-focus overflow-y-auto rounded-lg border border-slate-200 bg-white relative"
    >
      <div style={{ height: totalHeight, position: 'relative' }}>
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            transform: `translateY(${offsetY}px)`,
          }}
        >
          {visibleSlice.map((item, relIdx) => {
            const absIdx = startIndex + relIdx;
            return (
              <div key={keyExtractor(item, absIdx)} style={{ minHeight: itemHeight }}>
                {renderItem(item, absIdx)}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
