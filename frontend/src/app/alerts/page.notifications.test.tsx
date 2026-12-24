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

vi.mock("@/lib/api", () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ error: vi.fn() }),
}));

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

/** What the fake server has stored as read. */
let read: Set<string>;

const feedOf =
  (data: unknown, headers: Record<string, string> = {}): Answer =>
  () =>
    Promise.resolve({
      data: (data as Array<{ id: string }>).map((notice) => ({
        ...notice,
        unread: !read.has(notice.id),
      })),
      headers,
    });

const record = (overrides: Record<string, unknown> = {}) => ({
  id: "rec-1",
  category: "stock",
  title: "Café molido 500 g",
  detail: "Quedó con stock bajo.",
  href: "/inventory?filter=lowStock",
  openedAt: new Date().toISOString(),
  resolvedAt: null,
  ...overrides,
});
const SINCE = "2026-12-03T15:00:00.000Z";
const recordsOf =
  (
    data: unknown[],
    { page = 1, total = data.length, since = SINCE as string | null } = {},
  ): Answer =>
  () =>
    Promise.resolve({
      data: {
        data,
        meta: {
          total,
          page,
          limit: 20,
          totalPages: Math.ceil(total / 20),
          since,
        },
      },
    });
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
let records: (path: string) => Promise<unknown>;
let client: QueryClient;

const mount = (ui: ReactNode = <AlertHistoryPage />) =>
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);

const now = () => screen.getByRole("region", { name: "Ahora" });
const stockHistory = () =>
  screen.getByRole("region", { name: "Avisos de WhatsApp" });
const allHistory = () => screen.getByRole("region", { name: "Historial" });
const view = (name: "Historial" | "Avisos de WhatsApp") =>
  fireEvent.click(screen.getByRole("button", { name }));
/** The page opened on its WhatsApp deliveries, the second view. */
const mountDeliveries = () => {
  mount();
  view("Avisos de WhatsApp");
};
const bell = () => screen.getByRole("button", { name: /^Notificaciones/ });

beforeEach(() => {
  localStorage.clear();
  authState.user = { id: "u1", role: "ADMIN", organizationId: "org-1" };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  feed = feedOf(notices);
  history = historyOf([eventNamed("e1", "Café")]);
  records = recordsOf([record()]);
  read = new Set();
  vi.mocked(api.post).mockReset();
  vi.mocked(api.post).mockImplementation((_path: string, body: unknown) => {
    for (const { id } of (body as { notices: Array<{ id: string }> }).notices) {
      read.add(id);
    }
    return Promise.resolve({ data: undefined }) as ReturnType<typeof api.post>;
  });
  vi.mocked(api.get).mockReset();
  vi.mocked(api.get).mockImplementation(
    (path: string) =>
      (path === "/alerts"
        ? feed()
        : path.startsWith("/alerts/history")
          ? records(path)
          : history(path)) as ReturnType<typeof api.get>,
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

    await waitFor(() => expect(bell()).toHaveAccessibleName("Notificaciones"));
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

    await waitFor(() =>
      expect(
        within(now()).getByRole("link", { name: /Stock bajo/ }),
      ).not.toHaveTextContent("Sin leer"),
    );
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

describe("notifications page: WhatsApp deliveries", () => {
  it("keeps the previous rows while the next filter arrives", async () => {
    mountDeliveries();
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
    mountDeliveries();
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
    mountDeliveries();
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
    mountDeliveries();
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
    mountDeliveries();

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
    mountDeliveries();

    expect(
      await within(stockHistory()).findByText(text),
    ).toBeInTheDocument();
    expect(
      await within(now()).findByText("Stock bajo"),
    ).toBeInTheDocument();
  });
});

describe("notifications page: history", () => {
  const resolved = record({
    id: "rec-2",
    category: "tasks",
    title: "Tarea vencida",
    detail: "Tenía la fecha límite pasada.",
    href: "/tasks",
    openedAt: "2026-12-01T15:05:00.000Z",
    resolvedAt: "2026-12-02T21:21:00.000Z",
  });

  it("lists every kind by day, with when it appeared and whether it was solved", async () => {
    records = recordsOf([record(), resolved]);
    mount();

    const region = within(allHistory());
    expect(
      await region.findByRole("heading", { name: "Hoy" }),
    ).toBeInTheDocument();
    expect(
      region.getByRole("heading", { name: "1 de diciembre de 2026" }),
    ).toBeInTheDocument();
    const [pending, solved] = region.getAllByRole("listitem");
    expect(pending).toHaveTextContent("Café molido 500 g");
    expect(pending).toHaveTextContent(/Apareció .*Sigue pendiente/);
    expect(solved).toHaveTextContent(
      /Apareció 10:05 a\. m\..*Resuelto 2 dic 2026, 4:21 p\. m\./,
    );
    expect(solved).not.toHaveTextContent("Sigue pendiente");
    expect(
      within(pending).getByRole("link", { name: "Café molido 500 g" }),
    ).toHaveAttribute("href", "/inventory?filter=lowStock");
    expect(region.getByText("2 registros")).toBeInTheDocument();
  });

  it("links an item only where the role can enter", async () => {
    authState.user = {
      id: "u1",
      role: "INVENTORY_USER",
      organizationId: "org-1",
    };
    records = recordsOf([
      record({ category: "loans", title: "Préstamo vencido", href: "/loans" }),
    ]);
    mount();

    expect(
      await within(allHistory()).findByText("Préstamo vencido"),
    ).toBeInTheDocument();
    expect(within(allHistory()).queryByRole("link")).not.toBeInTheDocument();
  });

  it.each([
    [
      "ADMIN",
      ["Todas", "Facturación", "Límites", "Inventario", "Préstamos", "Tareas"],
    ],
    ["INVENTORY_USER", ["Todas", "Inventario", "Préstamos", "Tareas"]],
  ])("offers %s the kinds it sees in the bell", async (role, labels) => {
    authState.user = { id: "u1", role, organizationId: "org-1" };
    mount();

    const filter = await within(allHistory()).findByRole("group");
    expect(
      within(filter)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(labels);
  });

  it("filters and pages on the server, keeping the rows meanwhile", async () => {
    records = (path) =>
      recordsOf([record()], {
        page: path.includes("page=2") ? 2 : 1,
        total: 21,
      })();
    mount();
    await within(allHistory()).findByText("Café molido 500 g");

    fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith("/alerts/history?page=2&limit=20"),
    );
    records = never;
    fireEvent.click(screen.getByRole("button", { name: "Préstamos" }));

    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith(
        "/alerts/history?page=1&limit=20&category=loans",
      ),
    );
    expect(
      within(allHistory()).getByText("Café molido 500 g"),
    ).toBeInTheDocument();
  });

  it("says from when it records while there is nothing yet", async () => {
    records = recordsOf([]);
    mount();

    expect(
      await within(allHistory()).findByText(
        "Se registra desde el 3 de diciembre de 2026",
      ),
    ).toBeInTheDocument();
  });

  it("says it has not started before the first review", async () => {
    records = recordsOf([], { since: null });
    mount();

    expect(
      await within(allHistory()).findByText(
        "El historial aún no empieza a registrar",
      ),
    ).toBeInTheDocument();
    expect(
      within(allHistory()).queryByText(/Se registra desde/),
    ).not.toBeInTheDocument();
  });

  it("says an empty kind comes from the filter and offers to clear it", async () => {
    records = (path) =>
      recordsOf(path.includes("category") ? [] : [record()])();
    mount();
    await within(allHistory()).findByText("Café molido 500 g");

    fireEvent.click(screen.getByRole("button", { name: "Tareas" }));
    expect(
      await within(allHistory()).findByText("Sin registros de este tipo"),
    ).toBeInTheDocument();
    expect(
      within(allHistory()).getByText(
        "Se registra desde el 3 de diciembre de 2026.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ver todas" }));

    expect(
      await within(allHistory()).findByText("Café molido 500 g"),
    ).toBeInTheDocument();
  });

  it("says the history failed, with a retry, and keeps the notices", async () => {
    records = fails;
    mount();

    expect(
      await within(allHistory()).findByText("No se pudo cargar el historial."),
    ).toBeInTheDocument();
    expect(await within(now()).findByText("Stock bajo")).toBeInTheDocument();
    records = recordsOf([record()]);
    fireEvent.click(
      within(allHistory()).getByRole("button", { name: "Reintentar" }),
    );

    expect(
      await within(allHistory()).findByText("Café molido 500 g"),
    ).toBeInTheDocument();
  });

  it("asks the history again from Actualizar", async () => {
    mount();
    await within(allHistory()).findByText("Café molido 500 g");
    vi.mocked(api.get).mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Actualizar" }));

    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith("/alerts/history?page=1&limit=20"),
    );
    expect(api.get).toHaveBeenCalledWith("/alerts");
  });
});
