import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";

const historyMock = vi.fn();

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/hooks/useAlertNotifications", () => ({
  useAlertNotifications: (params: unknown) => historyMock(params),
  // The other view of the page, not under test here.
  useAlertHistory: () => ({ data: undefined, isError: false, refetch: vi.fn() }),
}));

vi.mock("@/hooks/useAlerts", () => ({
  useAlerts: () => ({
    alerts: [],
    unavailable: [],
    isError: false,
    isAnswered: true,
    hasScope: true,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1", role: "ADMIN", organizationId: "org-1" },
  }),
}));

import AlertHistoryPage from "./page";

/** The WhatsApp deliveries are the page's second view. */
function renderDeliveries() {
  render(<AlertHistoryPage />);
  fireEvent.click(screen.getByRole("button", { name: "Avisos de WhatsApp" }));
}

const item = {
  id: "e1",
  product: { id: "p1", name: "Café molido 500 g", sku: "BEB-003" },
  episode: 2,
  kind: "NOTIFIED" as const,
  failureReason: null,
  createdAt: "2026-11-15T10:00:00.000Z",
};

const page = (overrides: Record<string, unknown> = {}) => ({
  data: {
    data: [item],
    meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
  },
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
  ...overrides,
});

const meta = (overrides: Record<string, unknown> = {}) => ({
  data: {
    data: [item],
    meta: { total: 21, page: 1, limit: 20, totalPages: 2, ...overrides },
  },
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
});

describe("AlertHistoryPage", () => {
  afterEach(() => {
    cleanup();
    historyMock.mockReset();
  });

  it("says in plain words what happened to which product", () => {
    historyMock.mockReturnValue(page());

    renderDeliveries();

    expect(
      screen.getByRole("heading", { name: "Avisos de WhatsApp", level: 2 }),
    ).toBeInTheDocument();
    expect(screen.getByRole("listitem")).toHaveTextContent(
      "Se envió por WhatsApp el aviso de Café molido 500 g",
    );
  });

  it("counts the whole history next to the title, not just the loaded page", () => {
    historyMock.mockReturnValue(meta());

    renderDeliveries();

    expect(screen.getByText("21 eventos")).toBeInTheDocument();
  });

  it("groups the page's rows by day in Bogotá time", () => {
    historyMock.mockReturnValue(
      page({
        data: {
          data: [{ ...item, createdAt: new Date().toISOString() }],
          meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
        },
      }),
    );

    renderDeliveries();

    expect(screen.getByRole("heading", { name: "Hoy" })).toBeInTheDocument();
  });

  it("links the product to the inventory catalog", () => {
    historyMock.mockReturnValue(page());

    renderDeliveries();

    expect(
      screen.getByRole("link", { name: "Café molido 500 g en inventario" }),
    ).toHaveAttribute("href", "/inventory?filter=lowStock");
  });

  it("writes the failure reason in Spanish when the send failed", () => {
    historyMock.mockReturnValue(
      page({
        data: {
          data: [
            { ...item, kind: "FAILED", failureReason: "provider_rejected" },
          ],
          meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
        },
      }),
    );

    renderDeliveries();

    expect(screen.getByRole("listitem")).toHaveTextContent(
      "No se pudo enviar por WhatsApp el aviso de Café molido 500 g",
    );
    expect(screen.getByText(/Rechazado por el proveedor/)).toBeInTheDocument();
  });

  it("asks the server for the selected kind and resets the page", async () => {
    historyMock.mockReturnValue(meta());

    renderDeliveries();

    expect(historyMock).toHaveBeenLastCalledWith({ page: 1, limit: 20 });
    await userEvent.click(screen.getByRole("button", { name: "Fallidas" }));
    expect(historyMock).toHaveBeenLastCalledWith({
      page: 1,
      limit: 20,
      kind: "FAILED",
    });
  });

  it("shows the empty state without episodes", () => {
    historyMock.mockReturnValue(
      page({
        data: { data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 0 } },
      }),
    );

    renderDeliveries();

    expect(screen.getByText("Sin eventos de stock bajo todavía")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Cuando un producto llegue a su mínimo, verás el episodio aquí.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ver todas" })).not.toBeInTheDocument();
  });

  it("says an empty result comes from the filter and offers to clear it", async () => {
    historyMock.mockReturnValue(
      page({
        data: { data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 0 } },
      }),
    );

    renderDeliveries();
    await userEvent.click(screen.getByRole("button", { name: "Fallidas" }));

    expect(screen.getByText("Sin eventos con este filtro")).toBeInTheDocument();
    expect(screen.queryByText("Sin eventos de stock bajo todavía")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Ver todas" }));
    expect(historyMock).toHaveBeenLastCalledWith({ page: 1, limit: 20 });
    expect(screen.getByText("Sin eventos de stock bajo todavía")).toBeInTheDocument();
  });

  it("shows the error state with a retry", async () => {
    const refetch = vi.fn();
    historyMock.mockReturnValue(page({ isError: true, data: undefined, refetch }));

    renderDeliveries();

    expect(
      screen.getByText("No se pudo cargar el historial de stock bajo."),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(refetch).toHaveBeenCalled();
  });
});
