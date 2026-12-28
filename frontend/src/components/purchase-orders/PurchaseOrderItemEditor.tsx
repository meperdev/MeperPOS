"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ClipboardList, Plus, Search, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { CurrencyInput } from "@/components/ui/CurrencyInput";
import { Stepper } from "@/components/ui/Stepper";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { Table, TableHeader, TableRow, TableCell } from "@/components/ui/Table";
import { useBarcodeScanner } from "@/hooks/useBarcodeScanner";
import { searchProductsByCode, useProducts } from "@/hooks/useProducts";
import { useToast } from "@/contexts/ToastContext";
import { cn, formatCurrency } from "@/lib/utils";
import type { Product } from "@/types";

/** One order line while it is still being edited, before it becomes a request body. */
export interface PurchaseOrderItemRow {
  tempId: string;
  productId: string;
  productName: string;
  productSku: string;
  qtyOrdered: number;
  unitCost: number;
  taxRate: number;
}

interface Props {
  rows: PurchaseOrderItemRow[];
  onChange: (rows: PurchaseOrderItemRow[]) => void;
  title?: string;
}

function genId() {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * A line without a price is not a line worth persisting: the product's catalog
 * cost can be empty (services) and the server would store a zero total. The
 * value can also arrive as a Decimal string ("12535.00"), which is still a price.
 */
export function rowWithoutCost(row: PurchaseOrderItemRow) {
  const cost = Number(row.unitCost);
  return !Number.isFinite(cost) || cost <= 0;
}

function productRow(product: Product): PurchaseOrderItemRow {
  return {
    tempId: genId(),
    productId: product.id,
    productName: product.name,
    productSku: product.sku,
    qtyOrdered: 1,
    unitCost: product.costPrice ?? 0,
    taxRate: product.taxRate,
  };
}

/** The product that carries `code` as its barcode, else as its SKU. */
function matchProductCode(products: Product[], code: string) {
  const wanted = code.toLowerCase();
  return (
    products.find((product) => product.barcode?.toLowerCase() === wanted) ??
    products.find((product) => product.sku.toLowerCase() === wanted)
  );
}

function count(value: number, one: string, many: string) {
  return `${value} ${value === 1 ? one : many}`;
}

/**
 * The one list of reasons a draft cannot be saved, so the new-order page and
 * the draft editor block on exactly the same rules.
 */
export function draftBlockingReasons({
  supplierId,
  items,
}: {
  supplierId?: string;
  items: PurchaseOrderItemRow[];
}): string[] {
  const withoutCost = items.filter(rowWithoutCost).length;
  const badQty = items.filter((item) => item.qtyOrdered < 1).length;
  const badTax = items.filter((item) => item.taxRate < 0 || item.taxRate > 100).length;

  return [
    !supplierId && "Selecciona un proveedor",
    items.length === 0 && "Agrega al menos un producto",
    withoutCost > 0 && `Completa el costo de ${count(withoutCost, "producto", "productos")}`,
    badQty > 0 && `Ajusta la cantidad de ${count(badQty, "producto", "productos")}`,
    badTax > 0 && `Revisa el IVA de ${count(badTax, "producto", "productos")}`,
  ].filter(Boolean) as string[];
}

/**
 * The one item editor for a purchase order draft: the new-order page and the
 * draft modal both mount it, so searching, aligning columns, and flagging a row
 * without a cost can never drift apart between the two flows.
 */
export function PurchaseOrderItemEditor({
  rows,
  onChange,
  title = "Productos en la orden",
}: Props) {
  const toast = useToast();
  const rootRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLUListElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const searchId = useId();
  const resultsId = `${searchId}-results`;
  const optionId = (index: number) => `${resultsId}-${index}`;

  const [term, setTerm] = useState("");
  const [open, setOpen] = useState(false);
  // Where the arrows or the pointer left the highlight; `null` while untouched.
  const [movedIndex, setMovedIndex] = useState<number | null>(null);
  // The results float over the rows: a body portal keeps the card's scroll
  // container and the modal body from clipping them.
  const [placement, setPlacement] = useState<{
    left: number;
    width: number;
    top?: number;
    bottom?: number;
  } | null>(null);

  const {
    data: productsData,
    isError,
    isFetching,
    isPlaceholderData,
    refetch,
  } = useProducts({
    limit: 25,
    search: term.trim() || undefined,
    status: "active",
  });
  const products = useMemo(() => productsData?.data ?? [], [productsData]);
  // A search that failed is not a search without matches.
  const searchFailed = isError && products.length === 0;
  const resultsOpen = open && !searchFailed;
  // An exact code is what was asked for, wherever the list puts it.
  const exactMatch = matchProductCode(products, term.trim());
  const activeIndex = movedIndex ?? (exactMatch ? products.indexOf(exactMatch) : 0);

  // A click anywhere outside the card (or the portalled results) closes them,
  // without touching the rows behind.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // Anchor the portalled results to the search field, above it when the bottom
  // of the viewport is too close to show a useful list.
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < 280 && rect.top > spaceBelow;
      setPlacement({
        left: rect.left,
        width: rect.width,
        ...(openUp
          ? { bottom: window.innerHeight - rect.top + 6 }
          : { top: rect.bottom + 6 }),
      });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  // Adding a product puts the caret where the order usually starts: its quantity.
  // Both layouts render that field; the hidden one ignores focus, so focusing
  // them in DOM order leaves the caret in whichever one is on screen.
  useEffect(() => {
    const tempId = pendingFocus.current;
    if (!tempId) return;
    pendingFocus.current = null;
    const root = rootRef.current;
    if (!root) return;
    for (const layout of ["list", "table"]) {
      root
        .querySelectorAll<HTMLInputElement>(
          `input[data-qty-layout="${layout}"][data-qty-row="${tempId}"]`,
        )
        .forEach((input) => input.focus());
    }
  }, [rows]);

  // The order as of the last change, not the last render: a scan answers after
  // the parent has re-rendered, and two answers may land before it does.
  const orderRef = useRef({ rows, onChange });
  useLayoutEffect(() => {
    orderRef.current = { rows, onChange };
  });
  const changeRows = (change: (current: PurchaseOrderItemRow[]) => PurchaseOrderItemRow[]) => {
    const next = change(orderRef.current.rows);
    orderRef.current.rows = next;
    orderRef.current.onChange(next);
  };

  const addProduct = (product: Product) => {
    if (rows.some((row) => row.productId === product.id)) {
      toast.error("Ese producto ya está en la orden");
      return;
    }
    const added = productRow(product);
    changeRows((current) => [...current, added]);
    pendingFocus.current = added.tempId;
    setTerm("");
    setOpen(false);
    setMovedIndex(null);
  };

  const updateRow = (tempId: string, patch: Partial<PurchaseOrderItemRow>) =>
    changeRows((current) =>
      current.map((row) => (row.tempId === tempId ? { ...row, ...patch } : row)),
    );

  const removeRow = (tempId: string) =>
    changeRows((current) => current.filter((row) => row.tempId !== tempId));

  // Scans waiting for their lookup, answered one at a time in scan order.
  const scanQueueRef = useRef<string[]>([]);
  const drainingScansRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const lookUpScan = async (code: string) => {
    try {
      const product = matchProductCode(await searchProductsByCode(code), code);
      if (!mountedRef.current) return;
      if (!product) {
        toast.error(`No encontramos un producto con el código ${code}.`);
        return;
      }
      changeRows((current) =>
        current.some((row) => row.productId === product.id)
          ? current.map((row) =>
              row.productId === product.id ? { ...row, qtyOrdered: row.qtyOrdered + 1 } : row,
            )
          : [...current, productRow(product)],
      );
    } catch {
      if (mountedRef.current) toast.error(`No se pudo procesar el código ${code}.`);
    }
  };

  const drainScanQueue = async () => {
    if (drainingScansRef.current) return;
    drainingScansRef.current = true;
    // Leaving the screen drops whatever is still waiting.
    while (mountedRef.current) {
      const code = scanQueueRef.current.shift();
      if (code === undefined) break;
      await lookUpScan(code);
    }
    drainingScansRef.current = false;
  };

  useBarcodeScanner({
    ownsDialog: (dialog) => dialog.contains(rootRef.current),
    onScan: (code) => {
      scanQueueRef.current.push(code);
      void drainScanQueue();
    },
  });

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setMovedIndex(Math.min(activeIndex + 1, Math.max(products.length - 1, 0)));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setMovedIndex(Math.max(activeIndex - 1, 0));
      return;
    }
    if (event.key === "Enter") {
      // A list still answering the previous text has nothing to add.
      if (!open || isPlaceholderData) return;
      const highlighted = products[activeIndex];
      if (highlighted) {
        event.preventDefault();
        addProduct(highlighted);
      }
      return;
    }
    if (event.key === "Escape") {
      // First Escape dismisses the results, the second clears what was typed.
      event.preventDefault();
      if (open) setOpen(false);
      else if (term) setTerm("");
      return;
    }
    if (event.key === "Tab") setOpen(false);
  };

  const qtyInput = (row: PurchaseOrderItemRow, layout: "table" | "list") => (
    <Stepper
      label={`Cantidad de ${row.productName}`}
      hideLabel
      size="sm"
      min={1}
      value={row.qtyOrdered}
      onChange={(qtyOrdered) => updateRow(row.tempId, { qtyOrdered })}
      // The new-row focus finds the field by these attributes.
      inputProps={{ "data-qty-layout": layout, "data-qty-row": row.tempId }}
    />
  );

  // The cost a field held when it took the focus. It shows whole pesos, so the
  // reader hook, which gives a field its text back, would drop the cents.
  const focusedCostRef = useRef(0);
  const costInput = (row: PurchaseOrderItemRow, layout: "table" | "list") => {
    const missing = rowWithoutCost(row);
    const inputId = `${layout}-${row.tempId}-cost`;
    return (
      <div onFocus={() => (focusedCostRef.current = Number(row.unitCost))}>
        <label htmlFor={inputId} className="sr-only">
          Costo unitario de {row.productName}
        </label>
        <CurrencyInput
          id={inputId}
          value={row.unitCost}
          onChange={(value) => {
            const before = focusedCostRef.current;
            updateRow(row.tempId, { unitCost: value === Math.round(before) ? before : value });
          }}
          className={cn(
            "text-right",
            missing &&
              "border-warning/70 hover:border-warning focus:border-warning focus:ring-warning/25",
          )}
        />
        {missing && (
          <p className="mt-1 text-[13px] font-medium text-warning-text">
            Falta el costo
          </p>
        )}
      </div>
    );
  };

  const taxInput = (row: PurchaseOrderItemRow, layout: "table" | "list") => (
    <Input
      type="number"
      min={0}
      max={100}
      step="0.1"
      aria-label={`IVA de ${row.productName}`}
      value={row.taxRate}
      onChange={(event) =>
        updateRow(row.tempId, { taxRate: Number(event.target.value) || 0 })
      }
      className="px-2.5 text-right"
      data-tax-layout={layout}
      data-tax-row={row.tempId}
    />
  );

  const removeButton = (row: PurchaseOrderItemRow) => (
    <button
      type="button"
      onClick={() => removeRow(row.tempId)}
      aria-label={`Quitar ${row.productName}`}
      className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-danger/10 hover:text-danger-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
    >
      <Trash2 className="w-3.5 h-3.5" />
    </button>
  );

  const lineTotal = (row: PurchaseOrderItemRow) => row.qtyOrdered * row.unitCost;

  const resultsPanel = placement ? (
    <ul
      ref={popoverRef}
      id={resultsId}
      role="listbox"
      aria-label="Resultados de productos"
      style={{
        position: "fixed",
        left: placement.left,
        width: placement.width,
        top: placement.top,
        bottom: placement.bottom,
      }}
      className="scrollbar-app z-[80] max-h-72 overflow-y-auto rounded-lg border border-border/70 bg-card py-1 shadow-lg shadow-black/10"
    >
      {products.length === 0 ? (
        <li className="px-3 py-4 text-center text-sm text-muted-foreground">
          {isFetching ? "Buscando…" : "Sin resultados para esa búsqueda"}
        </li>
      ) : (
        products.map((product, index) => {
          const added = rows.some((row) => row.productId === product.id);
          return (
            <li key={product.id}>
              <button
                type="button"
                id={optionId(index)}
                role="option"
                aria-selected={index === activeIndex}
                aria-disabled={added || undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => addProduct(product)}
                onMouseEnter={() => setMovedIndex(index)}
                className={cn(
                  "flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset",
                  index === activeIndex && "bg-muted",
                  added ? "cursor-default opacity-70" : "cursor-pointer hover:bg-muted/50",
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-foreground">
                    {product.name}
                  </span>
                  <span className="block text-[13px] text-muted-foreground tabular-nums">
                    {product.sku}
                    {product.costPrice !== undefined && ` · Costo ${formatCurrency(product.costPrice)}`}
                  </span>
                </span>
                <span className="shrink-0 text-[13px] font-medium text-muted-foreground">
                  {added ? (
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <Check className="w-3.5 h-3.5" /> Agregado
                    </span>
                  ) : (
                    <Plus className="w-4 h-4 text-primary-text" />
                  )}
                </span>
              </button>
            </li>
          );
        })
      )}
    </ul>
  ) : null;

  return (
    // No overflow clipping here: the results popover overhangs the rows below it.
    <div
      ref={rootRef}
      data-testid="purchase-order-item-editor"
      className="@container rounded-xl border border-border/70 bg-card shadow-2xs"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border/60">
        <h2 className="text-sm font-semibold text-foreground">
          {title}{" "}
          <span className="font-normal text-muted-foreground tabular-nums">
            ({rows.length})
          </span>
        </h2>
      </div>

      <div className="border-b border-border/60 px-4 py-3">
        <div ref={anchorRef} className="relative">
          <Input
            id={searchId}
            type="text"
            inputMode="search"
            role="combobox"
            aria-label="Buscar producto"
            aria-expanded={resultsOpen}
            aria-controls={resultsOpen ? resultsId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={open && products[activeIndex] ? optionId(activeIndex) : undefined}
            autoComplete="off"
            icon={<Search className="h-3.5 w-3.5" />}
            placeholder="Busca un producto por nombre o SKU…"
            value={term}
            onChange={(event) => {
              setTerm(event.target.value);
              setMovedIndex(null);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={handleSearchKeyDown}
          />

          {resultsOpen && placement && resultsPanel
            ? createPortal(resultsPanel, document.body)
            : null}
        </div>
        {/* In the flow, not in the floating results, so Tab reaches the retry. */}
        {searchFailed && (
          <ErrorState
            className="mt-3 min-h-0 py-4 shadow-none"
            message="No se pudieron cargar los productos."
            retryLabel="Reintentar"
            onRetry={() => void refetch()}
          />
        )}
      </div>

      {rows.length === 0 ? (
        <EmptyState
          className="min-h-[168px]"
          icon={<ClipboardList className="w-5 h-5" />}
          title="Busca un producto para agregarlo"
          subtitle="Escribe el nombre o el SKU y elige el producto de la lista."
        />
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-b-xl @2xl:block @2xl:overflow-x-auto">
            <Table className="min-w-[680px]">
              <TableHeader>
                <TableRow>
                  <TableCell as="th" className="pl-4">Producto</TableCell>
                  <TableCell as="th" numeric className="w-28 min-w-28 px-2 2xl:px-2">
                    Cant.
                  </TableCell>
                  <TableCell as="th" numeric className="w-40 min-w-40 px-2 2xl:px-2">
                    Costo unit.
                  </TableCell>
                  <TableCell as="th" numeric className="w-28 min-w-28 px-2 2xl:px-2">
                    IVA %
                  </TableCell>
                  <TableCell as="th" numeric className="w-32 px-2 2xl:px-2">
                    Subtotal
                  </TableCell>
                  <TableCell as="th" className="w-12 px-2 2xl:px-2">
                    <span className="sr-only">Acciones</span>
                  </TableCell>
                </TableRow>
              </TableHeader>
              <tbody>
                {rows.map((row) => (
                  <TableRow key={row.tempId}>
                    <TableCell className="pl-4">
                      <p className="break-words text-sm font-semibold text-foreground">
                        {row.productName}
                      </p>
                      <p className="text-[13px] id-text text-muted-foreground">
                        {row.productSku}
                      </p>
                    </TableCell>
                    <TableCell numeric className="w-28 min-w-28 px-2 2xl:px-2">{qtyInput(row, "table")}</TableCell>
                    <TableCell numeric className="w-40 min-w-40 px-2 2xl:px-2">{costInput(row, "table")}</TableCell>
                    <TableCell numeric className="w-28 min-w-28 px-2 2xl:px-2">{taxInput(row, "table")}</TableCell>
                    <TableCell numeric className="whitespace-nowrap px-2 2xl:px-2 font-semibold text-foreground">
                      {formatCurrency(lineTotal(row))}
                    </TableCell>
                    <TableCell className="px-2 2xl:px-2 text-right">{removeButton(row)}</TableCell>
                  </TableRow>
                ))}
              </tbody>
            </Table>
          </div>

          <div
            data-testid="draft-item-list"
            className="divide-y divide-border/60 rounded-b-xl @2xl:hidden"
          >
            {rows.map((row) => (
              <div key={row.tempId} data-testid="draft-item-row" className="space-y-2.5 px-4 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold text-foreground">
                      {row.productName}
                    </p>
                    <p className="text-[13px] id-text text-muted-foreground">
                      {row.productSku}
                    </p>
                  </div>
                  {removeButton(row)}
                </div>
                <dl className="grid grid-cols-3 gap-x-3 gap-y-2 text-[13px]">
                  <div className="min-w-0 space-y-0.5">
                    <dt className="text-muted-foreground">Cant.</dt>
                    <dd>{qtyInput(row, "list")}</dd>
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <dt className="text-muted-foreground">Costo</dt>
                    <dd>{costInput(row, "list")}</dd>
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <dt className="text-muted-foreground">IVA %</dt>
                    <dd>{taxInput(row, "list")}</dd>
                  </div>
                </dl>
                <p className="text-[13px] text-muted-foreground">
                  Subtotal{" "}
                  <span className="font-semibold text-foreground tabular-nums">
                    {formatCurrency(lineTotal(row))}
                  </span>
                </p>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
