import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";

vi.mock("@/lib/api", () => ({
  api: { get: vi.fn(), post: vi.fn() },
}));

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ error: toastError }),
}));

const authState = vi.hoisted(() => ({
  current: { user: { organizationId: "org-1" } } as {
    user: { id?: string; role?: string; organizationId?: string | null };
  },
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => authState.current }));

import { api } from "@/lib/api";
import { AlertCenter } from "@/components/layout/AlertCenter";
import { useAlerts, type AppAlert } from "./useAlerts";

const alert: AppAlert = {
  id: "stock:low",
  category: "stock",
  severity: "warning",
  title: "Stock bajo",
  detail: "2 productos por debajo del mínimo.",
  href: "/inventory?filter=lowStock",
  revision: "abc123",
};

/** A response envelope is all the hook reads from the axios instance. */
const respond = (data: AppAlert[], headers: Record<string, string> = {}) =>
  ({ data, headers }) as unknown as Awaited<ReturnType<typeof api.get>>;

let client: QueryClient;
let wrapper: ({ children }: { children: React.ReactNode }) => React.ReactElement;

describe("useAlerts", () => {
  beforeEach(() => {
    authState.current = { user: { organizationId: "org-1" } };
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    wrapper = ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(api.get).mockReset();
  });

  afterEach(() => cleanup());

  it("asks the backend for the organization feed", async () => {
    vi.mocked(api.get).mockResolvedValue(respond([alert]));

    const { result } = renderHook(() => useAlerts(), { wrapper });

    await waitFor(() => expect(result.current.alerts).toEqual([alert]));
    expect(api.get).toHaveBeenCalledWith("/alerts");
  });

  it("reports the failure instead of pretending the feed is empty", async () => {
    vi.mocked(api.get).mockRejectedValue(new Error("network"));

    const { result } = renderHook(() => useAlerts(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.alerts).toEqual([]);
  });

  it("stays error-free while the feed is still loading", async () => {
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useAlerts(), { wrapper });

    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(result.current.isError).toBe(false);
    expect(result.current.alerts).toEqual([]);
  });

  it("re-asks the backend when the caller retries", async () => {
    vi.mocked(api.get)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(respond([alert]));

    const { result } = renderHook(() => useAlerts(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));

    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => expect(result.current.alerts).toEqual([alert]));
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("returns each alert with its revision", async () => {
    vi.mocked(api.get).mockResolvedValue(respond([alert]));

    const { result } = renderHook(() => useAlerts(), { wrapper });

    await waitFor(() =>
      expect(result.current.alerts[0]?.revision).toBe("abc123"),
    );
  });

  it("does not ask for a feed without an organization scope", async () => {
    authState.current = { user: { organizationId: undefined } };

    const { result } = renderHook(() => useAlerts(), { wrapper });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(api.get).not.toHaveBeenCalled();
    // A disabled query is not a failure: the bell shows the empty state.
    expect(result.current.alerts).toEqual([]);
    expect(result.current.isError).toBe(false);
  });

  it("keys the cache by organization so a switch cannot serve the previous tenant", async () => {
    vi.mocked(api.get).mockResolvedValue(respond([alert]));

    const { result, rerender } = renderHook(() => useAlerts(), { wrapper });
    await waitFor(() => expect(result.current.alerts).toEqual([alert]));

    authState.current = { user: { organizationId: "org-2" } };
    rerender();

    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect([...client.getQueryCache().getAll()].map((query) => query.queryKey)).toEqual(
      expect.arrayContaining([
        ["alerts", "org-1"],
        ["alerts", "org-2"],
      ]),
    );
  });

  it("asks again when the tab is focused, even inside the fresh window", async () => {
    vi.mocked(api.get).mockResolvedValue(respond([alert]));
    client.mount();
    const { result } = renderHook(() => useAlerts(), { wrapper });
    await waitFor(() => expect(result.current.alerts).toEqual([alert]));

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    // What was on screen stays while it asks.
    expect(result.current.alerts).toEqual([alert]);
    focusManager.setFocused(undefined);
    client.unmount();
  });

  it("does not ask without an organization, even when told to", async () => {
    authState.current = { user: { organizationId: undefined } };
    const { result } = renderHook(() => useAlerts(), { wrapper });

    await act(async () => {
      result.current.refetch();
    });

    expect(api.get).not.toHaveBeenCalled();
    expect(result.current.hasScope).toBe(false);
    expect(result.current.isAnswered).toBe(false);
  });

  it("reports the categories the server could not read, ignoring unknown names", async () => {
    vi.mocked(api.get).mockResolvedValue(
      respond([], { "x-alerts-unavailable": "loans,payroll,tasks" }),
    );

    const { result } = renderHook(() => useAlerts(), { wrapper });

    await waitFor(() => expect(result.current.isAnswered).toBe(true));
    expect(result.current.unavailable).toEqual(["loans", "tasks"]);
  });

  it("does not take an unexpected body for an answer", async () => {
    vi.mocked(api.get).mockResolvedValue(
      respond("<html>proxy</html>" as unknown as AppAlert[]),
    );

    const { result } = renderHook(() => useAlerts(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isAnswered).toBe(false);
    expect(result.current.alerts).toEqual([]);
  });
});

describe("read marks kept on the server", () => {
  beforeEach(() => {
    localStorage.clear();
    authState.current = {
      user: { id: "u1", role: "ADMIN", organizationId: "org-1" },
    };
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    wrapper = ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(api.get).mockReset();
    vi.mocked(api.post).mockReset();
    toastError.mockReset();
  });

  afterEach(() => cleanup());

  const lowStock: AppAlert = {
    ...alert,
    members: ["p1", "p2"],
    unread: true,
  };
  const tasks: AppAlert = {
    ...alert,
    id: "tasks:overdue",
    category: "tasks",
    title: "1 tarea vencida",
    href: "/tasks",
    revision: "t1",
    unread: false,
  };
  const bell = () => screen.getByRole("button", { name: /^Notificaciones/ });
  const posted = () =>
    ({ data: undefined }) as unknown as Awaited<ReturnType<typeof api.post>>;

  async function openBell(notices: AppAlert[]) {
    vi.mocked(api.get).mockResolvedValue(respond(notices));
    render(<AlertCenter />, { wrapper });
    await screen.findByRole("button", { name: /^Notificaciones/ });
    fireEvent.click(bell());
    await screen.findByText(notices[0].title);
  }
  const markAll = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Marcar todas como leídas" }),
    );

  it("sends what the person saw, and only what was unread", async () => {
    vi.mocked(api.post).mockResolvedValue(posted());
    await openBell([lowStock, tasks]);

    markAll();

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/alerts/read", {
        notices: [{ id: "stock:low", revision: "abc123", members: ["p1", "p2"] }],
      }),
    );
  });

  it("sends only the revision of a set too large for one request", async () => {
    vi.mocked(api.post).mockResolvedValue(posted());
    const members = Array.from({ length: 2001 }, (_, i) => `p${i}`);
    await openBell([{ ...lowStock, members }]);

    markAll();

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/alerts/read", {
        notices: [{ id: "stock:low", revision: "abc123", members: undefined }],
      }),
    );
  });

  it("sends nothing when an already read notice is opened", async () => {
    await openBell([tasks]);

    fireEvent.click(screen.getByRole("link", { name: /1 tarea vencida/ }));

    expect(api.post).not.toHaveBeenCalled();
  });

  it("reads at once, before the server answers", async () => {
    vi.mocked(api.post).mockReturnValue(new Promise(() => {}));
    await openBell([lowStock]);
    expect(bell()).toHaveAccessibleName("Notificaciones, 1 sin leer");

    markAll();

    await waitFor(() => expect(bell()).toHaveAccessibleName("Notificaciones"));
    expect(screen.getByText("Stock bajo")).toBeInTheDocument();
  });

  it("undoes the mark and says so when it cannot be saved", async () => {
    let fail: (error: Error) => void = () => {};
    vi.mocked(api.post).mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    await openBell([lowStock]);
    markAll();
    await waitFor(() => expect(bell()).toHaveAccessibleName("Notificaciones"));
    vi.mocked(api.get).mockRejectedValue(new Error("network"));

    await act(async () => fail(new Error("network")));

    await waitFor(() =>
      expect(bell()).toHaveAccessibleName("Notificaciones, 1 sin leer"),
    );
    expect(toastError).toHaveBeenCalledWith(
      "No se pudo marcar como leída. Inténtalo de nuevo.",
    );
  });

  it("keeps no mark in the browser and tells the other tabs", async () => {
    vi.mocked(api.post).mockResolvedValue(posted());
    await openBell([lowStock]);

    markAll();

    await waitFor(() => expect(localStorage.length).toBe(1));
    expect(localStorage.key(0)).toBe("meperpos:alerts-read-signal");
    expect(localStorage.getItem("meperpos:alerts-read-signal")).not.toContain(
      "stock",
    );
  });

  it("asks again when another tab read something", async () => {
    await openBell([lowStock]);
    vi.mocked(api.get).mockResolvedValue(
      respond([{ ...lowStock, unread: false }]),
    );

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "meperpos:alerts-read-signal" }),
      );
    });

    await waitFor(() => expect(bell()).toHaveAccessibleName("Notificaciones"));
  });

  it("claims nothing when the server could not read the marks", async () => {
    const unknown: AppAlert = { ...lowStock, unread: undefined };
    await openBell([unknown]);

    expect(bell()).toHaveAccessibleName("Notificaciones");
    expect(
      screen.getByText("No se pudo comprobar qué ya leíste."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Marcar todas como leídas" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Stock bajo").className).toContain(
      "text-foreground",
    );
  });
});
