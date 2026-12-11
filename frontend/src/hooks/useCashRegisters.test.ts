import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";

import { api } from "@/lib/api";
import {
  useCashRegisters,
  useCreateCashRegister,
  useUpdateCashRegister,
} from "./useCashRegisters";

vi.mock("@/lib/api", () => ({
  api: { post: vi.fn(), get: vi.fn(), put: vi.fn() },
}));

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);
const put = vi.mocked(api.put);

function wrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("useCashRegisters (S13)", () => {
  it("lists the registers of one site when a site is given", async () => {
    get.mockResolvedValue({
      data: [{ id: "cr-1", name: "Caja 1", locationId: "site-a" }],
    } as never);
    const { result } = renderHook(() => useCashRegisters("site-a"), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(get).toHaveBeenCalledWith("/cash-registers", {
      locationId: "site-a",
    });
    expect(result.current.data).toEqual([
      { id: "cr-1", name: "Caja 1", locationId: "site-a" },
    ]);
  });

  it("lists every register without a site filter", async () => {
    get.mockResolvedValue({ data: [] } as never);
    renderHook(() => useCashRegisters(), { wrapper: wrapper() });

    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(get).toHaveBeenCalledWith("/cash-registers", undefined);
  });

  it("creates a register at its site", async () => {
    post.mockResolvedValue({ data: { id: "cr-2" } } as never);
    const { result } = renderHook(() => useCreateCashRegister(), {
      wrapper: wrapper(),
    });

    await result.current.mutateAsync({
      name: "Caja 2",
      locationId: "site-a",
      isDefault: true,
    });

    expect(post).toHaveBeenCalledWith("/cash-registers", {
      name: "Caja 2",
      locationId: "site-a",
      isDefault: true,
    });
  });

  it("renames, defaults and activates through one update payload", async () => {
    put.mockResolvedValue({ data: { id: "cr-1" } } as never);
    const { result } = renderHook(() => useUpdateCashRegister(), {
      wrapper: wrapper(),
    });

    await result.current.mutateAsync({
      id: "cr-1",
      data: { name: "Caja renombrada", isDefault: true, active: false },
    });

    expect(put).toHaveBeenCalledWith("/cash-registers/cr-1", {
      name: "Caja renombrada",
      isDefault: true,
      active: false,
    });
  });
});
