"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MIN_VISIBLE_ROWS,
  computeCollectionPageSize,
} from "@/lib/collection-grid";

/** One settle per window resize / rail collapse, not one per pointer move. */
export const PAGE_SIZE_DEBOUNCE_MS = 150;

/** Table view never asks for fewer rows than this, even on a very short screen. */
export const MIN_TABLE_ROWS = 5;
/** Row and header heights used until a rendered table can be measured. */
const FALLBACK_TABLE_ROW_HEIGHT = 53;
const FALLBACK_TABLE_HEADER_HEIGHT = 40;

export interface ResponsivePageSizeOptions {
  /** The track width the CSS grid uses (`minmax()`), from `lib/collection-grid`. */
  minCardWidth: number;
  /** The grid gap, from `lib/collection-grid`. */
  gap: number;
  /** Card height used until a rendered card can be measured. */
  rowHeight: number;
  /**
   * `false` when the grid stretches its rows to fill the space above the pager.
   * The rendered card is then TALLER than its row minimum, so measuring it would
   * count fewer rows, which stretches the cards further — a feedback loop. With
   * this off, `rowHeight` always decides the row count. Default `true`.
   */
  measureRowHeight?: boolean;
  minRows?: number;
  /**
   * The page's fixed default: the floor, so phones keep their current list. A
   * measured card grid rounds it up to a whole row.
   */
  min: number;
  /** The endpoint's ceiling for `limit`. */
  max: number;
  /** `false` in table view, where the table's own geometry sets the size. */
  enabled?: boolean;
  debounceMs?: number;
}

type Measurements = Pick<ResponsivePageSize, "pageSize" | "columns" | "rows">;

export interface ResponsivePageSize {
  pageSize: number;
  columns: number;
  rows: number;
  /** Attach to the card grid container: its width decides the column count. */
  containerRef: (element: HTMLElement | null) => void;
  /**
   * Attach to the pager, or to a `display: contents` wrapper around it. Its
   * height is the space the grid must leave free at the bottom of the viewport.
   */
  footerRef: (element: HTMLElement | null) => void;
  /**
   * Attach to the box that holds the table view. Rows are then fitted between
   * its top edge and the pager; until the first measurement, table view keeps
   * `min`. The last measurement outlives the element, so a page that swaps the
   * table for a loading skeleton never loses its page size.
   */
  tableRef: (element: HTMLElement | null) => void;
}

/** The viewport the list is actually laid out in, scrollbar excluded. */
function viewportHeight(): number {
  if (typeof window === "undefined") return 0;
  const layoutHeight = document.documentElement?.clientHeight ?? 0;
  return layoutHeight > 0 ? layoutHeight : window.innerHeight;
}

function outsideHeight(el: Element): number {
  // A `display: contents` wrapper has no box of its own; its child is the pager.
  const own = el.getBoundingClientRect().height;
  if (own > 0) return own;
  const child = el.firstElementChild;
  return child ? child.getBoundingClientRect().height : 0;
}

/** The padding under the pager: it is page height too, so rows cannot use it. */
function pageBottomPadding(el: Element): number {
  const page = el.closest("main");
  return page ? parseFloat(getComputedStyle(page).paddingBottom) || 0 : 0;
}

function scrollOffset(): number {
  if (typeof window === "undefined") return 0;
  return window.scrollY || window.pageYOffset || 0;
}

/**
 * The page size a card grid should request so the viewport is filled instead of
 * ending in an empty band one row under the first cards.
 *
 * Geometry only: columns come from the container's own width (the same track
 * width the CSS grid uses), rows from the space between the grid's top edge and
 * the pinned pager. Nothing is derived from viewport breakpoints, so the answer
 * stays right next to the fixed sidebar and on any resolution.
 *
 * The hook owns its two refs because the grid usually mounts after the data
 * arrives, not with the page: a callback ref reports that mount, and the first
 * measurement happens on it. Before that, and in table view, the answer is the
 * page's current default, which is also the floor.
 */
export function useResponsivePageSize({
  minCardWidth,
  gap,
  rowHeight,
  measureRowHeight = true,
  minRows = MIN_VISIBLE_ROWS,
  min,
  max,
  enabled = true,
  debounceMs = PAGE_SIZE_DEBOUNCE_MS,
}: ResponsivePageSizeOptions): ResponsivePageSize {
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const [table, setTable] = useState<HTMLElement | null>(null);
  const [tableRows, setTableRows] = useState<number | null>(null);
  const [size, setSize] = useState<Measurements>(() => ({
    pageSize: min,
    columns: 0,
    rows: Math.max(1, minRows),
  }));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tallestRowRef = useRef({ width: 0, height: 0 });

  const containerRef = useCallback((element: HTMLElement | null) => {
    setContainer(element);
  }, []);
  const footerRef = useCallback((element: HTMLElement | null) => {
    setFooter(element);
  }, []);
  const tableRef = useCallback((element: HTMLElement | null) => {
    setTable(element);
  }, []);

  // Table view answers the fixed size without touching the measurement: the
  // stored size belongs to the grid, so switching views never carries it over.
  const tableSize = useMemo(
    () => ({ pageSize: min, columns: 0, rows: Math.max(1, minRows) }),
    [min, minRows],
  );

  useEffect(() => {
    if (!enabled || !container) return;

    const measure = () => {
      const box = container.getBoundingClientRect();
      const width = container.clientWidth || box.width;
      if (!(width > 0)) return;

      const cardHeight = measureRowHeight
        ? container.firstElementChild?.getBoundingClientRect().height
        : undefined;
      const footerHeight = footer ? outsideHeight(footer) : 0;
      const top = box.top + scrollOffset();
      const availableHeight = viewportHeight() - top - footerHeight - gap;

      const next = computeCollectionPageSize({
        containerWidth: width,
        availableHeight,
        minCardWidth,
        gap,
        rowHeight: cardHeight && cardHeight > 0 ? cardHeight : rowHeight,
        minRows,
        min,
        max,
      });

      // Whole rows only: round up, or down when another row would pass `max`.
      const { columns } = next;
      if (columns > 0 && columns <= max) {
        next.pageSize =
          Math.min(Math.ceil(next.pageSize / columns), Math.floor(max / columns)) * columns;
      }

      setSize((previous) =>
        previous.pageSize === next.pageSize &&
        previous.columns === next.columns &&
        previous.rows === next.rows
          ? previous
          : next,
      );
    };

    const schedule = (immediate: boolean) => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (immediate) {
        measure();
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        measure();
      }, debounceMs);
    };

    // The first measurement is synchronous: one settled size, so the list never
    // loads a default page and then immediately reloads a bigger one.
    schedule(true);

    const onResize = () => schedule(false);
    window.addEventListener("resize", onResize);

    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => schedule(false));
    observer?.observe(container);
    if (footer) observer?.observe(footer);

    return () => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [
    container,
    footer,
    minCardWidth,
    gap,
    rowHeight,
    measureRowHeight,
    minRows,
    min,
    max,
    enabled,
    debounceMs,
  ]);

  // Table view: whole rows between the table's top edge and the pager. Only the
  // table's position is read, never its height, so rendering more rows can
  // never ask for still more rows (the feedback loop that made /sales scroll).
  useEffect(() => {
    if (enabled || !table) return;

    const measure = () => {
      const box = table.getBoundingClientRect();
      if (!(box.width > 0)) return;
      // Rows differ in height from page to page, and a new size remaps the page:
      // following each one would move the reader on every turn. The tallest row
      // seen at this width decides, so the size settles after the first pages.
      if (tallestRowRef.current.width !== box.width) tallestRowRef.current = { width: box.width, height: 0 };
      tallestRowRef.current.height = Math.max(
        tallestRowRef.current.height,
        ...Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody tr"))
          // A cell across the columns is a message, not a row of the list.
          .filter((row) => !(row.cells[0]?.colSpan > 1))
          .map((row) => row.getBoundingClientRect().height),
      );
      const rowHeight = tallestRowRef.current.height || FALLBACK_TABLE_ROW_HEIGHT;
      const headerHeight =
        table.querySelector("thead")?.getBoundingClientRect().height ||
        FALLBACK_TABLE_HEADER_HEIGHT;
      const footerHeight = footer ? outsideHeight(footer) : 0;
      const top = box.top + scrollOffset();
      const available =
        viewportHeight() - top - footerHeight - gap - headerHeight - pageBottomPadding(table);
      const rows = Math.floor(available / rowHeight);
      const next = Math.min(Math.max(rows, MIN_TABLE_ROWS), Math.max(MIN_TABLE_ROWS, max));
      setTableRows((previous) => (previous === next ? previous : next));
    };

    const schedule = (immediate: boolean) => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (immediate) {
        measure();
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        measure();
      }, debounceMs);
    };

    schedule(true);
    const onResize = () => schedule(false);
    window.addEventListener("resize", onResize);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => schedule(false));
    observer?.observe(table);
    if (footer) observer?.observe(footer);

    return () => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [table, footer, gap, max, enabled, debounceMs]);

  // The measured count is the page's `limit`. A page that swaps the table for a
  // loading skeleton — which is what a new `limit` causes — detaches the ref, so
  // answering from the element's presence would drop back to `min`, change the
  // `limit` again and refetch, oscillating between the two sizes forever. Only a
  // new measurement replaces the number, and the measurement reads the table's
  // position, never its height.
  const tableAnswer =
    tableRows === null ? tableSize : { ...tableSize, pageSize: tableRows, rows: tableRows };
  return { ...(enabled ? size : tableAnswer), containerRef, footerRef, tableRef };
}
