import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

import { QueryProvider } from "@/components/providers/QueryProvider";
import { api } from "@/lib/api";
import { useCollectLoan, useCompletePosLoan, useCreatePosLoan } from "./useLoans";
import { useProductStockBySite } from "./useProductStock";
import { useProducts } from "./useProducts";
import {
  useCancelPurchaseOrder,
  useReceivePurchaseOrder,
  useSendPurchaseOrder,
} from "./usePurchaseOrders";
import { useCreateSale, useUpdateSaleStatus } from "./useSales";
import {
  useCancelTransfer,
  useCreateTransfer,
  useReceiveTransfer,
} from "./useTransfers";

vi.mock("@/lib/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));

/**
 * A product's site balances, closed and re-opened inside the app's own 60s
 * staleTime (`QueryProvider`): only a write that moved stock reads them again.
 */
function mutation<V>(
  useHook: () => { mutateAsync: (variables: V) => Promise<unknown> },
  variables: V,
) {
  return function useRun() {
    const { mutateAsync } = useHook();
    return () => mutateAsync(variables);
  };
}

const items = [{ productId: "p-1", quantity: 3, discountAmount: 0 }];
const sale = mutation(useCreateSale, { items });

const stockChanges = [
  ["a sale", sale],
  ["a sale cancellation", mutation(useUpdateSaleStatus, { id: "s-1", status: "CANCELLED" })],
  ["a transfer dispatch", mutation(useCreateTransfer, { fromLocationId: "site-a", toLocationId: "site-b", items })],
  ["a transfer receipt", mutation(useReceiveTransfer, { id: "t-1" })],
  ["a transfer cancellation", mutation(useCancelTransfer, { id: "t-1", reason: "Error" })],
  ["a purchase order receipt", mutation(useReceivePurchaseOrder, { id: "po-1", items: [] })],
  ["a loan initiation", mutation(useCreatePosLoan, { customerId: "c-1", reason: "Venta", items })],
  ["a loan completion", mutation(useCompletePosLoan, { id: "l-1" })],
] as const;

const otherWrites = [
  ["a loan collection", mutation(useCollectLoan, { id: "l-1", amount: 1000, method: "CASH" })],
  ["a purchase order send", mutation(useSendPurchaseOrder, { id: "po-1" })],
  ["a purchase order cancellation", mutation(useCancelPurchaseOrder, { id: "po-1", reason: "Error" })],
] as const;

/** The balance the mocked server holds; a successful write moves it. */
let balance: number;

const read = () => ({ data: [{ locationId: "site-a", stock: balance }] });

async function write() {
  balance = 2;
  return { data: {} };
}

function renderStock(useRun: () => () => Promise<unknown>) {
  const view = renderHook(
    ({ productId }: { productId: string | null }) => ({
      run: useRun(),
      stock: useProductStockBySite(productId),
    }),
    { wrapper: QueryProvider, initialProps: { productId: "p-1" as string | null } },
  );
  const shown = () => view.result.current.stock.data?.[0].stock;
  return { ...view, shown };
}

/** Views the balance, closes it, runs the write and opens it again. */
async function reopenAfter(useRun: () => () => Promise<unknown>) {
  const view = renderStock(useRun);
  await waitFor(() => expect(view.shown()).toBe(5));
  view.rerender({ productId: null });
  await act(() => view.result.current.run().catch(() => undefined));
  view.rerender({ productId: "p-1" });
  return view;
}

beforeEach(() => {
  vi.resetAllMocks();
  balance = 5;
  vi.mocked(api.post).mockImplementation(write as never);
  vi.mocked(api.put).mockImplementation(write as never);
});

afterEach(cleanup);

describe("product list freshness", () => {
  it.each(stockChanges)(
    "discards pending first loads and a closed list's refetch after %s",
    async (_name, useRun) => {
      const pending: (() => void)[] = [];
      let hold = false;
      vi.mocked(api.get).mockImplementation(() => {
        // Snapshot the stock when requested, not when the response is released.
        const response = {
          data: { data: [{ id: "p-1", stock: balance }] },
        } as Awaited<ReturnType<typeof api.get>>;
        if (!hold) return Promise.resolve(response);
        return new Promise((resolve) => pending.push(() => resolve(response)));
      });

      const view = renderHook(
        (search: string) => ({
          run: useRun(),
          list: useProducts({ search }),
        }),
        { wrapper: QueryProvider, initialProps: "" },
      );
      const shown = () => view.result.current.list.data?.data[0].stock;
      await waitFor(() => expect(shown()).toBe(5));
      hold = true;
      act(() => {
        void view.result.current.list.refetch();
      });
      view.rerender("leche"); // Leave this list before its first response.
      view.rerender("pan");
      expect(pending).toHaveLength(3);

      hold = false;
      await act(() => view.result.current.run());
      await act(async () => pending.forEach((release) => release()));
      await waitFor(() => expect(shown()).toBe(2));
      expect(api.get).toHaveBeenCalledTimes(5);
      expect(api.get).toHaveBeenLastCalledWith("/products", { search: "pan" });

      view.rerender("leche");
      await waitFor(() => expect(view.result.current.list.isPlaceholderData).toBe(false));
      expect(shown()).toBe(2);
      expect(api.get).toHaveBeenCalledTimes(6);
      expect(api.get).toHaveBeenLastCalledWith("/products", { search: "leche" });

      view.rerender("");
      await waitFor(() => expect(shown()).toBe(2));
      expect(api.get).toHaveBeenCalledTimes(7);
      expect(api.get).toHaveBeenLastCalledWith("/products", { search: "" });
    },
  );
});

describe("per-site stock freshness", () => {
  beforeEach(() => {
    vi.mocked(api.get).mockImplementation(async () => read() as never);
  });

  it.each(stockChanges)("shows the new balance after %s", async (_name, useRun) => {
    const view = await reopenAfter(useRun);

    await waitFor(() => expect(view.shown()).toBe(2));
  });

  it.each(otherWrites)("keeps the cached balance after %s", async (_name, useRun) => {
    const view = await reopenAfter(useRun);

    expect(balance).toBe(2); // the write succeeded
    expect(view.shown()).toBe(5);
    expect(view.result.current.stock.isFetching).toBe(false);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it("keeps the cached balance after a rejected sale", async () => {
    vi.mocked(api.post).mockRejectedValue(new Error("409"));

    const view = await reopenAfter(sale);

    expect(view.shown()).toBe(5);
    expect(view.result.current.stock.isFetching).toBe(false);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it("discards a first read still pending when the sale succeeds", async () => {
    const before = read();
    let release = () => {};
    vi.mocked(api.get).mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve(before as never))),
    );
    const view = renderStock(sale);

    await act(() => view.result.current.run());
    await act(async () => release());

    await waitFor(() => expect(view.shown()).toBe(2));
  });
});
