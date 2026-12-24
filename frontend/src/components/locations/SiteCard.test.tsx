import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { CashRegister, LocationSite } from "@/types";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: toastSuccess, error: toastError }),
}));

vi.mock("@/hooks/useCashRegisters", () => ({
  useCreateCashRegister: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateCashRegister: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { SiteCard } from "./SiteCard";

const register: CashRegister = {
  id: "cr-1",
  name: "Caja principal",
  organizationId: "org-1",
  locationId: "site-a",
  isDefault: false,
  active: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const store: LocationSite = {
  id: "site-a",
  name: "Sede centro",
  type: "STORE",
  isDefault: true,
  active: true,
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("site cash registers by site type and state (A3)", () => {
  it("hides register management on a warehouse site", () => {
    render(
      <SiteCard
        site={{ ...store, id: "site-b", name: "Bodega norte", type: "WAREHOUSE", isDefault: false }}
        registers={[{ ...register, locationId: "site-b" }]}
        onEdit={vi.fn()}
      />,
    );

    expect(screen.queryByText("Caja principal")).toBeNull();
    expect(screen.queryByRole("button", { name: /Nueva caja/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Hacer principal" }),
    ).toBeNull();
  });

  it("shows registers read-only on a paused store (active false)", () => {
    render(
      <SiteCard
        site={{ ...store, active: false, operational: false }}
        registers={[register]}
        onEdit={vi.fn()}
      />,
    );

    expect(screen.getByText("Caja principal")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Nueva caja/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hacer principal" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Activar o desactivar caja Caja principal" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Renombrar caja Caja principal" }),
    ).toBeNull();
  });

  it("shows registers read-only on a non-operational store", () => {
    render(
      <SiteCard
        site={{ ...store, active: true, operational: false }}
        registers={[register]}
        onEdit={vi.fn()}
      />,
    );

    expect(screen.getByText("Caja principal")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Nueva caja/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Renombrar caja Caja principal" }),
    ).toBeNull();
  });

  it("keeps register management on an operational store (previous behaviour)", () => {
    render(
      <SiteCard site={store} registers={[register]} onEdit={vi.fn()} />,
    );

    expect(screen.getByText("Caja principal")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Nueva caja/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hacer principal" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Renombrar caja Caja principal" }),
    ).toBeInTheDocument();
  });
});
