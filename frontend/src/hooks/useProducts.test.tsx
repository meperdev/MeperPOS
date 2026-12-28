import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";

vi.mock("@/lib/api", () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    upload: vi.fn(),
  },
}));

import { api } from "@/lib/api";
import {
  searchProductsByCode,
  useProducts,
  useQuickSearchProduct,
  useSearchProducts,
  useUpdateProduct,
} from "./useProducts";
import { useProductStockBySite } from "./useProductStock";

/**
 * T3f — the POS catalogue, its search and its quick search carry the active
 * site. Screens that do not ask for a site keep the organization-wide request
 * byte for byte, and a site change never shows the previous site's stock while
 * the replacement loads.
 */
const respond = (data: unknown) =>
  ({ data }) as unknown as Awaited<ReturnType<typeof api.get>>;

const page = (rows: { id: string }[] = []) => ({
  data: rows,
  meta: { total: rows.length, page: 1, limit: 3, totalPages: 1 },
});

let client: QueryClient;
let wrapper: ({ children }: { children: ReactNode }) => ReactElement;

describe("useProducts site scope", () => {
  beforeEach(() => {
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    wrapper = ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(api.get).mockReset();
  });

  afterEach(() => {
    cleanup();
    client.clear();
  });

  it.each([
    { stock: 6, tracksStock: true },
    { stock: 0, tracksStock: false },
  ])("reopens only the edited product's balance at $stock units", async (data) => {
    client.setDefaultOptions({ queries: { staleTime: 60_000 } });
    let stock = 10;
    vi.mocked(api.get).mockImplementation(async (url) =>
      respond([{ stock: url === "/products/p1/stock-by-site" ? stock : 12 }]),
    );
    vi.mocked(api.put).mockImplementationOnce(async () => {
      stock = data.stock;
      return respond({ id: "p1", ...data });
    });
    const useBalances = () => ({
      edited: useProductStockBySite("p1").data?.[0].stock,
      other: useProductStockBySite("p2").data?.[0].stock,
    });
    const before = renderHook(useBalances, { wrapper });
    await waitFor(() => expect(before.result.current).toEqual({ edited: 10, other: 12 }));
    before.unmount();

    const edit = renderHook(() => useUpdateProduct(), { wrapper });
    await act(async () => {
      await edit.result.current.mutateAsync({ id: "p1", data });
    });
    expect(api.put).toHaveBeenCalledWith("/products/p1", data);
    expect(api.get).toHaveBeenCalledTimes(2);
    const after = renderHook(useBalances, { wrapper });
    await waitFor(() =>
      expect(after.result.current).toEqual({ edited: data.stock, other: 12 }),
    );
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it("discards a late list after a rename without reloading site balances", async () => {
    client.setDefaultOptions({ queries: { staleTime: 60_000 } });
    const original = { id: "p1", name: "Pan" };
    const renamed = { ...original, name: "Pan integral" };
    let release!: () => void;
    vi.mocked(api.get)
      .mockImplementationOnce(() => new Promise((resolve) => {
        release = () => resolve(respond(page([original])));
      }))
      .mockResolvedValueOnce(respond([{ stock: 10 }]))
      .mockResolvedValueOnce(respond(page([renamed])));
    vi.mocked(api.put).mockResolvedValueOnce(respond(renamed));
    const list = renderHook(() => useProducts(), { wrapper });
    list.unmount();
    const { result } = renderHook(() => ({
      balance: useProductStockBySite("p1").data?.[0].stock,
      edit: useUpdateProduct(),
    }), { wrapper });
    await waitFor(() => expect(result.current.balance).toBe(10));
    await act(async () => {
      await result.current.edit.mutateAsync({ id: "p1", data: { name: renamed.name } });
      release();
    });
    const reopened = renderHook(() => useProducts(), { wrapper });
    await waitFor(() => expect(reopened.result.current.data?.data).toEqual([renamed]));
    expect(result.current.balance).toBe(10);
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it("keeps the list and site balance on a rejected stock edit", async () => {
    const row = { id: "p1", stock: 10 };
    vi.mocked(api.get)
      .mockResolvedValueOnce(respond(page([row])))
      .mockResolvedValueOnce(respond([{ stock: 10 }]));
    const conflict = new Error("Conflict");
    vi.mocked(api.put).mockRejectedValueOnce(conflict);
    const { result } = renderHook(() => ({
      list: useProducts().data?.data,
      balance: useProductStockBySite("p1").data?.[0].stock,
      edit: useUpdateProduct(),
    }), { wrapper });
    await waitFor(() => expect(result.current.balance).toBe(10));
    await act(async () => {
      await expect(result.current.edit.mutateAsync({ id: "p1", data: { stock: 6 } }))
        .rejects.toBe(conflict);
    });
    expect(result.current.list).toEqual([row]);
    expect(result.current.balance).toBe(10);
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it.each(["first load", "refetch"])(
    "discards a pending site balance %s after a stock edit",
    async (phase) => {
      client.setDefaultOptions({ queries: { staleTime: 60_000 } });
      let release!: () => void;
      if (phase === "refetch") {
        vi.mocked(api.get).mockResolvedValueOnce(respond([{ stock: 10 }]));
      }
      vi.mocked(api.get)
        .mockImplementationOnce(() => new Promise((resolve) => {
          release = () => resolve(respond([{ stock: 10 }]));
        }))
        .mockResolvedValueOnce(respond([{ stock: 0 }]));
      vi.mocked(api.put).mockResolvedValueOnce(respond({ id: "p1", stock: 0 }));
      const useBalance = () => useProductStockBySite("p1");
      const before = renderHook(useBalance, { wrapper });
      if (phase === "refetch") {
        await waitFor(() => expect(before.result.current.data?.[0].stock).toBe(10));
        act(() => { void before.result.current.refetch(); });
      }
      before.unmount();
      const edit = renderHook(() => useUpdateProduct(), { wrapper });
      await act(async () => {
        await edit.result.current.mutateAsync({ id: "p1", data: { stock: 0 } });
        release();
      });
      const after = renderHook(useBalance, { wrapper });
      await waitFor(() => expect(after.result.current.data?.[0].stock).toBe(0));
      expect(api.get).toHaveBeenCalledTimes(phase === "refetch" ? 3 : 2);
    },
  );

  it("sends the requested site and keys the query by it", async () => {
    vi.mocked(api.get).mockResolvedValue(respond(page([{ id: "p1" }])));

    const { result } = renderHook(
      () => useProducts({ page: 1, limit: 3, locationId: "site-a" }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data?.data).toHaveLength(1));
    expect(api.get).toHaveBeenCalledWith("/products", {
      page: 1,
      limit: 3,
      locationId: "site-a",
    });
    expect(
      client
        .getQueryCache()
        .findAll({ queryKey: ["products"] })
        .map((query) => query.queryKey),
    ).toEqual([["products", { page: 1, limit: 3, locationId: "site-a" }]]);
  });

  it("keeps the organization-wide request unchanged when no site is asked for", async () => {
    vi.mocked(api.get).mockResolvedValue(respond(page()));

    const { result } = renderHook(() => useProducts({ page: 1, limit: 3 }), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.get).toHaveBeenCalledWith("/products", { page: 1, limit: 3 });
    expect(
      client
        .getQueryCache()
        .findAll({ queryKey: ["products"] })
        .map((query) => query.queryKey),
    ).toEqual([["products", { page: 1, limit: 3 }]]);
  });

  it("never shows the previous site's rows while the new site loads", async () => {
    vi.mocked(api.get)
      .mockResolvedValueOnce(respond(page([{ id: "site-a-product" }])))
      .mockImplementationOnce(() => new Promise(() => {}));

    const { result, rerender } = renderHook(
      ({ locationId }: { locationId: string }) =>
        useProducts({ page: 1, limit: 3, locationId }),
      { wrapper, initialProps: { locationId: "site-a" } },
    );

    await waitFor(() =>
      expect(result.current.data?.data).toEqual([{ id: "site-a-product" }]),
    );

    rerender({ locationId: "site-b" });

    expect(result.current.data).toBeUndefined();
    expect(result.current.isPlaceholderData).toBe(false);
  });
});

describe("useProducts site assortment", () => {
  beforeEach(() => {
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    wrapper = ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(api.get).mockReset();
  });

  afterEach(() => {
    cleanup();
    client.clear();
  });

  it("carries the assortment switch with the requested site and keys the query by it", async () => {
    vi.mocked(api.get).mockResolvedValue(respond(page([{ id: "p1" }])));

    const { result } = renderHook(
      () =>
        useProducts({
          page: 1,
          limit: 3,
          locationId: "site-a",
          carriedAtSite: true,
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data?.data).toHaveLength(1));
    expect(api.get).toHaveBeenCalledWith("/products", {
      page: 1,
      limit: 3,
      locationId: "site-a",
      carriedAtSite: true,
    });
    expect(
      client
        .getQueryCache()
        .findAll({ queryKey: ["products"] })
        .map((query) => query.queryKey),
    ).toEqual([
      ["products", { page: 1, limit: 3, locationId: "site-a", carriedAtSite: true }],
    ]);
  });

  it("sends the whole catalog for the same site when the switch is off", async () => {
    vi.mocked(api.get).mockResolvedValue(respond(page()));

    const { result } = renderHook(
      () =>
        useProducts({
          page: 1,
          limit: 3,
          locationId: "site-a",
          carriedAtSite: false,
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.get).toHaveBeenCalledWith("/products", {
      page: 1,
      limit: 3,
      locationId: "site-a",
      carriedAtSite: false,
    });
  });

  it("never shows the site assortment while the whole catalog loads", async () => {
    vi.mocked(api.get)
      .mockResolvedValueOnce(respond(page([{ id: "carried-product" }])))
      .mockImplementationOnce(() => new Promise(() => {}));

    const { result, rerender } = renderHook(
      ({ carriedAtSite }: { carriedAtSite: boolean }) =>
        useProducts({ page: 1, limit: 3, locationId: "site-a", carriedAtSite }),
      { wrapper, initialProps: { carriedAtSite: true } },
    );

    await waitFor(() =>
      expect(result.current.data?.data).toEqual([{ id: "carried-product" }]),
    );

    rerender({ carriedAtSite: false });

    expect(result.current.data).toBeUndefined();
    expect(result.current.isPlaceholderData).toBe(false);
  });
});

describe("useSearchProducts site scope", () => {
  beforeEach(() => {
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    wrapper = ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(api.get).mockReset();
  });

  afterEach(() => {
    cleanup();
    client.clear();
  });

  it("forwards the requested site and keys the query by it", async () => {
    vi.mocked(api.get).mockResolvedValue(respond([{ id: "p1" }]));

    const { result } = renderHook(
      () => useSearchProducts("panela", 20, "site-b"),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(api.get).toHaveBeenCalledWith("/products/search", {
      q: "panela",
      limit: 20,
      locationId: "site-b",
    });
    expect(
      client
        .getQueryCache()
        .findAll({ queryKey: ["products"] })
        .map((query) => query.queryKey),
    ).toEqual([["products", "search", "panela", 20, "site-b"]]);
  });

  it("keeps the organization-wide search unchanged without a site", async () => {
    vi.mocked(api.get).mockResolvedValue(respond([{ id: "p1" }]));

    const { result } = renderHook(() => useSearchProducts("panela", 20), {
      wrapper,
    });

    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(api.get).toHaveBeenCalledWith("/products/search", {
      q: "panela",
      limit: 20,
    });
  });
});

describe("useQuickSearchProduct site scope", () => {
  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    wrapper = ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(api.get).mockReset();
  });

  afterEach(() => cleanup());

  it("sends the requested site with the scanned code", async () => {
    vi.mocked(api.get).mockResolvedValue(respond({ id: "p1" }));

    const { result } = renderHook(
      () => useQuickSearchProduct({ locationId: "site-a" }),
      { wrapper },
    );
    await result.current.mutateAsync("7701234567890");

    expect(api.get).toHaveBeenCalledWith(
      "/products/quick-search",
      { code: "7701234567890", locationId: "site-a" },
      { timeout: 8000 },
    );
  });

  it("keeps the organization-wide scan unchanged without a site", async () => {
    vi.mocked(api.get).mockResolvedValue(respond(null));

    const { result } = renderHook(() => useQuickSearchProduct(), { wrapper });
    await result.current.mutateAsync("7701234567890");

    expect(api.get).toHaveBeenCalledWith(
      "/products/quick-search",
      { code: "7701234567890" },
      { timeout: 8000 },
    );
  });

  // A till cannot wait for the network to come back and add the product then.
  it("fails an offline scan at once instead of queueing it", async () => {
    vi.mocked(api.get).mockRejectedValue(new Error("Network Error"));
    onlineManager.setOnline(false);
    try {
      const { result } = renderHook(() => useQuickSearchProduct(), { wrapper });
      await expect(result.current.mutateAsync("7701234567890")).rejects.toThrow("Network Error");
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

describe("searchProductsByCode", () => {
  beforeEach(() => {
    vi.mocked(api.get).mockReset();
  });

  it("searches the active products and waits a bounded time", async () => {
    vi.mocked(api.get).mockResolvedValue(respond(page([{ id: "p1" }])));

    await expect(searchProductsByCode("5555")).resolves.toEqual([{ id: "p1" }]);
    expect(api.get).toHaveBeenCalledWith(
      "/products",
      { search: "5555", status: "active", limit: 200 },
      { timeout: 8000 },
    );
  });

  it("fails when the network does", async () => {
    vi.mocked(api.get).mockRejectedValue(new Error("Network Error"));

    await expect(searchProductsByCode("5555")).rejects.toThrow("Network Error");
  });
});
