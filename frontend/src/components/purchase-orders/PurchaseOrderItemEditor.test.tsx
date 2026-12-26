import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const useProductsMock = vi.fn();
const refetchMock = vi.fn();

vi.mock("@/hooks/useProducts", () => ({
  useProducts: () => useProductsMock(),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

import { PurchaseOrderItemEditor } from "./PurchaseOrderItemEditor";

const searchField = () => screen.getByRole("combobox", { name: /buscar producto/i });

function search(result: { data?: unknown; isError?: boolean; isFetching?: boolean }) {
  useProductsMock.mockReturnValue({
    data: undefined,
    isError: false,
    isFetching: false,
    refetch: refetchMock,
    ...result,
  });
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("PurchaseOrderItemEditor product search", () => {
  // S20: a failed search says so and offers a retry, never "Sin resultados".
  it("says a failed search failed and retries it", async () => {
    const user = userEvent.setup();
    search({ isError: true });
    render(<PurchaseOrderItemEditor rows={[]} onChange={vi.fn()} />);

    await user.type(searchField(), "leche");

    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("No se pudieron cargar los productos.")).toBeTruthy();
    expect(screen.queryByText("Sin resultados para esa búsqueda")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(searchField()).toHaveAttribute("aria-expanded", "false");

    await user.click(within(alert).getByRole("button", { name: "Reintentar" }));
    expect(refetchMock).toHaveBeenCalledTimes(1);
    expect(searchField()).toHaveValue("leche");
  });

  it("reaches the retry with the keyboard", async () => {
    const user = userEvent.setup();
    search({ isError: true });
    render(<PurchaseOrderItemEditor rows={[]} onChange={vi.fn()} />);

    await user.click(searchField());
    await user.tab();

    expect(screen.getByRole("button", { name: "Reintentar" })).toHaveFocus();
  });

  it("says it is searching, not that nothing matched, while the answer is on its way", async () => {
    const user = userEvent.setup();
    search({ isFetching: true });
    render(<PurchaseOrderItemEditor rows={[]} onChange={vi.fn()} />);

    await user.click(searchField());

    expect(screen.getByText("Buscando…")).toBeTruthy();
    expect(screen.queryByText("Sin resultados para esa búsqueda")).toBeNull();
  });

  it("still says there are no results when the search answered empty", async () => {
    const user = userEvent.setup();
    search({ data: { data: [] } });
    render(<PurchaseOrderItemEditor rows={[]} onChange={vi.fn()} />);

    await user.click(searchField());

    expect(screen.getByText("Sin resultados para esa búsqueda")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("PurchaseOrderItemEditor table", () => {
  // S12.1 and S12.6: a long name wraps instead of pushing the table sideways,
  // and the figure columns are numeric cells.
  it("wraps product names and marks the figure columns as numeric", () => {
    search({ data: { data: [] } });
    render(
      <PurchaseOrderItemEditor
        rows={[
          {
            tempId: "row-1",
            productId: "prod-1",
            productName: "Producto Uno",
            productSku: "SKU-1",
            qtyOrdered: 2,
            unitCost: 100,
            taxRate: 19,
          },
        ]}
        onChange={vi.fn()}
      />,
    );

    const table = within(screen.getByRole("table"));
    expect(table.getByText("Producto Uno")).not.toHaveClass("truncate");
    for (const name of ["Cant.", "Costo unit.", "IVA %", "Subtotal"]) {
      expect(table.getByRole("columnheader", { name })).toHaveClass("text-right", "tabular-nums");
    }
  });
});
