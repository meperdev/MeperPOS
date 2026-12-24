import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

vi.mock("@/lib/api", () => ({ api: { get: vi.fn() } }));

const authState = vi.hoisted(() => ({
  user: {
    id: "u1",
    role: "ADMIN",
    organizationId: "org-1" as string | undefined,
  },
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => authState }));

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import { AlertCenter } from "@/components/layout/AlertCenter";
import { api } from "@/lib/api";
import AlertHistoryPage from "./page";

const notices = [
  {
    id: "tasks:overdue",
    category: "tasks",
    severity: "warning",
    title: "2 tareas vencidas",
    detail: "Tienen fecha límite pasada y siguen abiertas.",
    href: "/tasks",
    revision: "r1",
  },
  {
    id: "stock:low",
    category: "stock",
    severity: "warning",
    title: "Stock bajo",
    detail: "3 productos por debajo del mínimo.",
    href: "/inventory?filter=lowStock",
    revision: "r2",
  },
];

const eventNamed = (id: string, name: string) => ({
  id,
  product: { id: `p-${id}`, name, sku: `SKU-${id}` },
  episode: 1,
  kind: "OPENED",
  failureReason: null,
  createdAt: new Date().toISOString(),
});

type Answer = () => Promise<unknown>;

const feedOf =
  (data: unknown, headers: Record<string, string> = {}): Answer =>
  () =>
    Promise.resolve({ data, headers });
const historyOf =
  (items: unknown[], page = 1, total = items.length): Answer =>
  () =>
    Promise.resolve({
      data: {
        data: items,
        meta: { total, page, limit: 20, totalPages: Math.ceil(total / 20) },
      },
    });
const never: Answer = () => new Promise(() => {});
const fails: Answer = () => Promise.reject(new Error("down"));

/** What the server answers, per endpoint; a test swaps either one. */
let feed: Answer;
let history: (path: string) => Promise<unknown>;
let client: QueryClient;

const mount = (ui: ReactNode = <AlertHistoryPage />) =>
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);

const now = () => screen.getByRole("region", { name: "Ahora" });
const stockHistory = () =>
  screen.getByRole("region", { name: "Historial de stock bajo" });
const bell = () => screen.getByRole("button", { name: /^Notificaciones/ });

beforeEach(() => {
  localStorage.clear();
  authState.user = { id: "u1", role: "ADMIN", organizationId: "org-1" };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  feed = feedOf(notices);
  history = historyOf([eventNamed("e1", "Café")]);
  vi.mocked(api.get).mockReset();
  vi.mocked(api.get).mockImplementation(
    (path: string) =>
      (path === "/alerts" ? feed() : history(path)) as ReturnType<
        typeof api.get
      >,
  );
});

afterEach(() => cleanup());

describe("notifications page: now", () => {
  it("is titled Notificaciones and lists the bell's notices whole", async () => {
    mount();

    expect(
      screen.getByRole("heading", { level: 1, name: "Notificaciones" }),
    ).toBeInTheDocument();
    const region = within(now());
    expect(
      await region.findByRole("link", { name: /2 tareas vencidas/ }),
    ).toHaveAttribute("href", "/tasks");
    expect(
      region.getByText("Tienen fecha límite pasada y siguen abiertas."),
    ).toBeInTheDocument();
    expect(
      region.getByRole("link", { name: /Stock bajo/ }),
    ).toHaveTextContent("Sin leer");
  });

  it("clears the bell when read on the page", async () => {
    mount(
      <>
        <AlertCenter />
        <AlertHistoryPage />
      </>,
    );
    await waitFor(() =>
      expect(bell()).toHaveAccessibleName("Notificaciones, 2 sin leer"),
    );

    fireEvent.click(
      await within(now()).findByRole("button", {
        name: "Marcar todas como leídas",
      }),
    );

    expect(bell()).toHaveAccessibleName("Notificaciones");
    expect(within(now()).queryByText("Sin leer.")).not.toBeInTheDocument();
    expect(
      within(now()).queryByRole("button", { name: "Marcar todas como leídas" }),
    ).not.toBeInTheDocument();
    expect(within(now()).getByText("Stock bajo")).toBeInTheDocument();
  });

  it("is cleared by reading in the bell", async () => {
    mount(
      <>
        <AlertCenter />
        <AlertHistoryPage />
      </>,
    );
    await within(now()).findByText("Stock bajo");

    fireEvent.click(bell());
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("link", {
        name: /Stock bajo/,
      }),
    );

    expect(
      within(now()).getByRole("link", { name: /Stock bajo/ }),
    ).not.toHaveTextContent("Sin leer");
    expect(
      within(now()).getByRole("link", { name: /2 tareas vencidas/ }),
    ).toHaveTextContent("Sin leer");
  });

  it("asks the feed again when the page opens", async () => {
    client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const first = mount();
    await within(now()).findByText("Stock bajo");
    first.unmount();
    vi.mocked(api.get).mockClear();

    mount();

    expect(within(now()).getByText("Stock bajo")).toBeInTheDocument();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/alerts"));
  });

  it("says nothing is pending in one line", async () => {
    feed = feedOf([]);
    mount();

    expect(
      await within(now()).findByText("Nada pendiente por ahora."),
    ).toBeInTheDocument();
  });

  it("says which part it could not check", async () => {
    feed = feedOf([], { "x-alerts-unavailable": "loans" });
    mount();

    expect(
      await within(now()).findByText("No se pudo revisar: préstamos."),
    ).toBeInTheDocument();
    expect(
      within(now()).queryByText("Nada pendiente por ahora."),
    ).not.toBeInTheDocument();
  });

  it("claims nothing for a session without an organization", () => {
    authState.user = { id: "u1", role: "SUPER_ADMIN", organizationId: undefined };
    mount();

    expect(
      screen.getByText("Sin organización seleccionada"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Nada pendiente por ahora.")).not.toBeInTheDocument();
    expect(screen.queryByText(/todavía/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Actualizar" }),
    ).not.toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalled();
  });
});

describe("notifications page: stock history", () => {
  it("keeps the previous rows while the next filter arrives", async () => {
    mount();
    await within(stockHistory()).findByRole("link", {
      name: "Café en inventario",
    });
    history = never;

    fireEvent.click(screen.getByRole("button", { name: "Fallidas" }));

    expect(
      within(stockHistory()).getByRole("link", { name: "Café en inventario" }),
    ).toBeInTheDocument();
  });

  it("does not call a filter empty before its rows arrive", async () => {
    history = historyOf([]);
    mount();
    await within(stockHistory()).findByText(
      "Sin eventos de stock bajo todavía",
    );
    history = never;

    fireEvent.click(screen.getByRole("button", { name: "Fallidas" }));

    expect(
      within(stockHistory()).getByText("Cargando historial…"),
    ).toBeInTheDocument();
    expect(
      within(stockHistory()).queryByText("Sin eventos con este filtro"),
    ).not.toBeInTheDocument();
  });

  it("stays on the reader's page when a new event arrives", async () => {
    history = (path) =>
      historyOf(
        [eventNamed("e2", path.includes("page=2") ? "Arroz" : "Café")],
        path.includes("page=2") ? 2 : 1,
        21,
      )();
    mount();
    await within(stockHistory()).findByRole("link", {
      name: "Café en inventario",
    });
    fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    await within(stockHistory()).findByRole("link", {
      name: "Arroz en inventario",
    });
    vi.mocked(api.get).mockClear();

    await act(async () => {
      await client.invalidateQueries({ queryKey: ["alerts"] });
    });

    expect(api.get).toHaveBeenCalledWith(
      "/alerts/notifications?page=2&limit=20",
    );
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
  });

  it("refreshes both parts and shows that it is working", async () => {
    mount();
    await within(now()).findByText("Stock bajo");
    await within(stockHistory()).findByText("Café");
    vi.mocked(api.get).mockClear();
    let answer: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    feed = () => gate.then(feedOf(notices));
    const button = screen.getByRole("button", { name: "Actualizar" });

    fireEvent.click(button);

    expect(button).toBeDisabled();
    expect(api.get).toHaveBeenCalledWith("/alerts");
    expect(api.get).toHaveBeenCalledWith(
      "/alerts/notifications?page=1&limit=20",
    );
    await act(async () => answer());
    await waitFor(() => expect(button).toBeEnabled());
  });
});

describe("notifications page: one part never hides the other", () => {
  it.each([
    ["fails", fails, "No se pudieron cargar las notificaciones."],
    ["is loading", never, "Cargando notificaciones…"],
  ])("keeps the history when the feed %s", async (_, answer, text) => {
    feed = answer;
    mount();

    expect(await within(now()).findByText(text)).toBeInTheDocument();
    expect(
      await within(stockHistory()).findByText("Café"),
    ).toBeInTheDocument();
  });

  it.each([
    ["fails", fails, "No se pudo cargar el historial de stock bajo."],
    ["is loading", never, "Cargando historial…"],
  ])("keeps the notices when the history %s", async (_, answer, text) => {
    history = answer;
    mount();

    expect(
      await within(stockHistory()).findByText(text),
    ).toBeInTheDocument();
    expect(
      await within(now()).findByText("Stock bajo"),
    ).toBeInTheDocument();
  });
});
