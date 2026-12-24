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
  api: { get: vi.fn() },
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

describe("a read notice across answers", () => {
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
  });

  afterEach(() => cleanup());

  const bell = () => screen.getByRole("button", { name: /^Notificaciones/ });
  const ask = () =>
    act(async () => {
      await client.refetchQueries({ queryKey: ["alerts"] });
    });

  async function readTheOnlyNotice() {
    vi.mocked(api.get).mockResolvedValue(respond([alert]));
    render(<AlertCenter />, { wrapper });
    await waitFor(() =>
      expect(bell()).toHaveAccessibleName("Notificaciones, 1 sin leer"),
    );
    fireEvent.click(bell());
    fireEvent.click(
      screen.getByRole("button", { name: "Marcar todas como leídas" }),
    );
    expect(bell()).toHaveAccessibleName("Notificaciones");
  }

  it("is unread again when it was solved and came back with the same revision", async () => {
    await readTheOnlyNotice();

    vi.mocked(api.get).mockResolvedValue(respond([]));
    await ask();
    vi.mocked(api.get).mockResolvedValue(respond([alert]));
    await ask();

    await waitFor(() =>
      expect(bell()).toHaveAccessibleName("Notificaciones, 1 sin leer"),
    );
  });

  it("stays read when its category could not be read", async () => {
    await readTheOnlyNotice();

    vi.mocked(api.get).mockResolvedValue(
      respond([], { "x-alerts-unavailable": "stock" }),
    );
    await ask();
    await waitFor(() =>
      expect(screen.queryByText("Stock bajo")).not.toBeInTheDocument(),
    );
    vi.mocked(api.get).mockResolvedValue(respond([alert]));
    await ask();

    await waitFor(() =>
      expect(screen.getByText("Stock bajo")).toBeInTheDocument(),
    );
    expect(bell()).toHaveAccessibleName("Notificaciones");
  });

  it("stays read when the request fails", async () => {
    await readTheOnlyNotice();

    vi.mocked(api.get).mockRejectedValue(new Error("network"));
    await ask();
    vi.mocked(api.get).mockResolvedValue(respond([alert]));
    await ask();

    expect(bell()).toHaveAccessibleName("Notificaciones");
  });

  it("is not forgotten by an older answer that arrives late", async () => {
    await readTheOnlyNotice();

    let answerLate: (value: ReturnType<typeof respond>) => void = () => {};
    vi.mocked(api.get).mockReturnValueOnce(
      new Promise((resolve) => {
        answerLate = resolve;
      }),
    );
    act(() => {
      void client.refetchQueries({ queryKey: ["alerts"] });
    });
    // A second request replaces the one in flight, as a saved change does.
    await ask();
    await act(async () => {
      answerLate(respond([]));
    });
    await ask();

    expect(bell()).toHaveAccessibleName("Notificaciones");
  });

  /** The low stock notice for a set of products; its revision follows the set. */
  const lowStock = (...members: string[]): AppAlert => ({
    ...alert,
    revision: members.join("+"),
    detail: members.join(" y "),
    members,
  });
  const answer = async (notice: AppAlert) => {
    vi.mocked(api.get).mockResolvedValue(respond([notice]));
    await ask();
    // The bell is only worth reading once the new answer is on screen.
    await screen.findByText(notice.detail);
  };
  async function readLowStock(...members: string[]) {
    vi.mocked(api.get).mockResolvedValue(respond([lowStock(...members)]));
    render(<AlertCenter />, { wrapper });
    await waitFor(() =>
      expect(bell()).toHaveAccessibleName("Notificaciones, 1 sin leer"),
    );
    fireEvent.click(bell());
    fireEvent.click(
      screen.getByRole("button", { name: "Marcar todas como leídas" }),
    );
  }

  it("stays read when a product is restocked and leaves the set", async () => {
    await readLowStock("p1", "p2");

    await answer(lowStock("p2"));

    expect(bell()).toHaveAccessibleName("Notificaciones");
  });

  it("is unread when a product joins the set the person read", async () => {
    await readLowStock("p1", "p2");

    await answer(lowStock("p2", "p3"));

    await waitFor(() =>
      expect(bell()).toHaveAccessibleName("Notificaciones, 1 sin leer"),
    );
  });

  it("is news when a restocked product falls again", async () => {
    await readLowStock("p1", "p2");

    await answer(lowStock("p2"));
    await answer(lowStock("p1", "p2"));

    await waitFor(() =>
      expect(bell()).toHaveAccessibleName("Notificaciones, 1 sin leer"),
    );
  });
});
