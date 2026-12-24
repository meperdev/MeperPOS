import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

// The real hooks run here: a failed request and its retry are what is under test.
const { getMock, failing } = vi.hoisted(() => ({
  getMock: vi.fn(),
  failing: { sites: false, summary: false, products: false },
}));

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1", name: "Ana", role: "ADMIN" } }),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return { ...actual, api: { get: getMock, post: vi.fn() } };
});

import TransfersPage from "./page";

const sites = [
  { id: "site-a", name: "Sede centro", type: "STORE", isDefault: true },
  { id: "site-b", name: "Bodega norte", type: "WAREHOUSE", isDefault: false },
];

const TOTALS = { IN_TRANSIT: 4, RECEIVED: 12, CANCELLED: 2 } as const;

async function respond(
  url: string,
  params?: { limit?: number; status?: keyof typeof TOTALS },
) {
  if (url === "/locations") {
    if (failing.sites) throw new Error("sites");
    return { data: sites };
  }
  if (url === "/products") {
    if (failing.products) throw new Error("products");
    return {
      data: {
        data: [
          { id: "prod-1", name: "Producto Uno", sku: "SKU-1", availableStock: 5 },
        ],
      },
    };
  }
  const isSummary = params?.limit === 1 && params.status !== undefined;
  if (isSummary && failing.summary) throw new Error("summary");
  const total = isSummary ? TOTALS[params.status!] : 0;
  return { data: { data: [], meta: { total, totalPages: 1 } } };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <TransfersPage />
    </QueryClientProvider>,
  );
}

/** The alert carrying this message, so its own retry is the one pressed. */
async function alertSaying(message: string) {
  const text = await screen.findByText(message);
  const alert = text.closest<HTMLElement>('[role="alert"]');
  expect(alert).not.toBeNull();
  return alert!;
}

const retry = (alert: HTMLElement) =>
  within(alert).getByRole("button", { name: "Reintentar" });

beforeEach(() => {
  Object.assign(failing, { sites: false, summary: false, products: false });
  getMock.mockReset();
  getMock.mockImplementation(respond);
});

afterEach(cleanup);

describe("transfers failed requests (S30)", () => {
  it("says the summary failed and reads it again on retry", async () => {
    failing.summary = true;
    const user = userEvent.setup();
    renderPage();

    const alert = await alertSaying(
      "No se pudo cargar el resumen de transferencias.",
    );
    expect(screen.queryByText("—")).toBeNull();

    failing.summary = false;
    await user.click(retry(alert));

    const summary = screen.getByTestId("transfer-summary");
    expect(await within(summary).findByText("12")).toBeInTheDocument();
    expect(within(summary).getByText("4")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the sites failed instead of offering an empty site filter", async () => {
    failing.sites = true;
    const user = userEvent.setup();
    renderPage();

    const alert = await alertSaying("No se pudieron cargar las sedes.");
    expect(
      screen.queryByRole("button", { name: "Todas las sedes" }),
    ).toBeNull();

    failing.sites = false;
    await user.click(retry(alert));

    expect(
      await screen.findByRole("button", { name: "Todas las sedes" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the sites failed inside the new transfer dialog", async () => {
    failing.sites = true;
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("button", { name: /Nueva transferencia/ }));
    const dialog = screen.getByRole("dialog");
    const message = await within(dialog).findByText(
      "No se pudieron cargar las sedes.",
    );
    expect(
      within(dialog).queryByRole("button", { name: "Sede de origen" }),
    ).toBeNull();

    failing.sites = false;
    await user.click(retry(message.closest<HTMLElement>('[role="alert"]')!));

    expect(
      await within(dialog).findByRole("button", { name: "Sede de origen" }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("says the product search failed instead of finding nothing", async () => {
    failing.products = true;
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("button", { name: /Nueva transferencia/ }));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Sede de origen" }),
    );
    await user.click(await screen.findByRole("option", { name: /Sede centro/ }));
    await user.type(within(dialog).getByLabelText("Buscar producto"), "Uno");

    const message = await within(dialog).findByText(
      "No se pudieron cargar los productos.",
    );
    expect(within(dialog).queryByText(/Sin resultados/)).toBeNull();
    expect(within(dialog).queryByRole("listbox")).toBeNull();

    failing.products = false;
    await user.click(retry(message.closest<HTMLElement>('[role="alert"]')!));

    expect(
      await within(dialog).findByRole("option", { name: /Producto Uno/ }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });
});
