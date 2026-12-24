import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

type AlertFixture = {
  id: string;
  category: "billing" | "limits" | "stock" | "loans" | "tasks";
  severity: "critical" | "warning" | "info";
  title: string;
  detail: string;
  href: string;
  revision: string;
};

const alertsState = vi.hoisted(() => ({
  current: {
    alerts: [] as AlertFixture[],
    unavailable: [] as AlertFixture["category"][],
    isError: false,
    isAnswered: true,
    hasScope: true,
    refetch: () => {},
  },
}));

const authState = vi.hoisted(() => ({
  user: { id: "u1", organizationId: "org-1", role: "ADMIN" },
}));

/** Puts a feed shape behind the mocked hook; omitted fields are the happy path. */
function setFeed(
  next: {
    alerts?: AlertFixture[];
    unavailable?: AlertFixture["category"][];
    isError?: boolean;
    isAnswered?: boolean;
    hasScope?: boolean;
    refetch?: () => void;
  } = {},
) {
  alertsState.current = {
    alerts: next.alerts ?? [],
    unavailable: next.unavailable ?? [],
    isError: next.isError ?? false,
    isAnswered: next.isAnswered ?? !next.isError,
    hasScope: next.hasScope ?? true,
    refetch: next.refetch ?? (() => {}),
  };
}

vi.mock("@/hooks/useAlerts", () => ({ useAlerts: () => alertsState.current }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: authState.user,
    organization: { id: "org-1" },
  }),
}));

import { AlertCenter } from "./AlertCenter";

const twoAlerts: AlertFixture[] = [
  {
    id: "billing:past-due",
    category: "billing",
    severity: "critical",
    title: "Suscripción vencida",
    detail: "Regulariza el pago.",
    href: "/settings/billing",
    revision: "rev-billing",
  },
  {
    id: "tasks:overdue",
    category: "tasks",
    severity: "warning",
    title: "2 tareas vencidas",
    detail: "Tienen fecha límite pasada.",
    href: "/tasks",
    revision: "rev-tasks",
  },
];

const LEDGER_KEY = "meperpos:alerts-seen:u1:org-1";

/** Which revision of each notice this user has read. */
const ledger = () =>
  Object.fromEntries(
    Object.entries(
      JSON.parse(localStorage.getItem(LEDGER_KEY) ?? "{}") as Record<
        string,
        { revision: string }
      >,
    ).map(([id, mark]) => [id, mark.revision]),
  );

const markAll = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "Marcar todas como leídas" }),
  );

describe("AlertCenter", () => {
  beforeEach(() => {
    localStorage.clear();
    setFeed({ alerts: twoAlerts });
  });

  afterEach(() => cleanup());

  it("announces the unread count and lists the alerts", () => {
    render(<AlertCenter />);

    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));

    expect(screen.getByRole("dialog", { name: "Notificaciones" })).toBeInTheDocument();
    expect(screen.getByText("Suscripción vencida")).toBeInTheDocument();
    expect(screen.getByText("2 tareas vencidas")).toBeInTheDocument();
  });

  it("marks nothing by opening the panel", () => {
    render(<AlertCenter />);

    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));

    expect(
      screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("alert-unread-dot")).toHaveLength(2);
    expect(ledger()).toEqual({});
  });

  it("marks every notice read on request and keeps them listed", () => {
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));

    markAll();

    expect(screen.getByRole("button", { name: "Notificaciones" })).toBeInTheDocument();
    expect(screen.queryByTestId("alert-badge")).not.toBeInTheDocument();
    expect(screen.queryByTestId("alert-unread-dot")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Notificaciones" })).toHaveFocus();
    expect(screen.getByText("Suscripción vencida")).toBeInTheDocument();
    expect(screen.getByText("2 tareas vencidas")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Marcar todas como leídas" }),
    ).not.toBeInTheDocument();
    expect(ledger()).toEqual({
      "billing:past-due": "rev-billing",
      "tasks:overdue": "rev-tasks",
    });
  });

  it("lists unread notices first and read ones quieter", () => {
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));
    fireEvent.click(screen.getByRole("link", { name: /Suscripción vencida/ }));
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 1 sin leer" }));

    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("2 tareas vencidas");
    expect(rows[1]).toHaveTextContent("Suscripción vencida");
    expect(screen.getByText("2 tareas vencidas").className).toContain(
      "text-foreground",
    );
    expect(screen.getByText("Suscripción vencida").className).toContain(
      "text-muted-foreground",
    );
    expect(rows[0]).toHaveTextContent("Sin leer");
    expect(rows[1]).not.toHaveTextContent("Sin leer");
  });

  it("rings again when the facts behind a seen alert change", () => {
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));
    markAll();
    cleanup();

    // Same alert ids; a new low-stock product changed the stock revision.
    setFeed({
      alerts: [
        { ...twoAlerts[0] },
        {
          id: "stock:low",
          category: "stock",
          severity: "warning",
          title: "Stock bajo",
          detail: "3 productos por debajo del mínimo.",
          href: "/inventory?filter=lowStock",
          revision: "rev-stock-2",
        },
      ],
    });

    render(<AlertCenter />);

    expect(
      screen.getByRole("button", { name: "Notificaciones, 1 sin leer" }),
    ).toBeInTheDocument();
  });

  it("does not ring again for an unchanged alert", () => {
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));
    markAll();
    cleanup();

    render(<AlertCenter />);

    expect(screen.getByRole("button", { name: "Notificaciones" })).toBeInTheDocument();
  });

  it("dresses each row with a severity tile and a trailing chevron", () => {
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));

    const critical = screen.getByText("Suscripción vencida").closest("a")!;
    const warning = screen.getByText("2 tareas vencidas").closest("a")!;

    const criticalTile = critical.querySelector("span.grid")!;
    expect(criticalTile.className).toContain("h-8");
    expect(criticalTile.className).toContain("w-8");
    expect(criticalTile.className).toContain("bg-danger/10");
    expect(criticalTile.className).toContain("text-danger-text");

    const warningTile = warning.querySelector("span.grid")!;
    expect(warningTile.className).toContain("bg-warning/10");
    expect(warningTile.className).toContain("text-warning-text");

    // The chevron only appears under the pointer or the keyboard, so the row
    // reads as quiet until it is the row being read.
    const chevron = critical.querySelector("svg.lucide-chevron-right")!;
    expect(chevron.getAttribute("class")).toContain("opacity-0");
    expect(chevron.getAttribute("class")).toContain(
      "group-hover:opacity-100",
    );

    // The unread dot keeps its place, ahead of the chevron.
    const dot = critical.querySelector('[data-testid="alert-unread-dot"]')!;
    expect(
      dot.compareDocumentPosition(chevron) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("closes the panel when following an alert", () => {
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));
    fireEvent.click(screen.getByRole("link", { name: /Suscripción vencida/ }));

    expect(screen.queryByRole("dialog", { name: "Notificaciones" })).not.toBeInTheDocument();
    expect(ledger()).toEqual({ "billing:past-due": "rev-billing" });
  });

  it("links to the notification history from the panel header", () => {
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));

    const history = screen.getByRole("link", {
      name: "Ver todas las notificaciones",
    });
    expect(history).toHaveAttribute("href", "/alerts");
    // The header carries the door now, worded for the space it has; the footer
    // block that used to hold it is gone.
    expect(history.textContent).toBe("Ver todas");
    const panel = screen.getByRole("dialog", { name: "Notificaciones" });
    expect(panel.firstElementChild?.contains(history)).toBe(true);
    expect(panel.lastElementChild?.tagName).toBe("UL");
  });

  it("closes the panel when following the history link", () => {
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));

    fireEvent.click(
      screen.getByRole("link", { name: "Ver todas las notificaciones" }),
    );

    expect(
      screen.queryByRole("dialog", { name: "Notificaciones" }),
    ).not.toBeInTheDocument();
  });

  it("shows the quiet empty state when nothing is pending", () => {
    setFeed();
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones" }));

    expect(screen.getByText("Todo en orden")).toBeInTheDocument();
  });

  it("shows a failure state instead of the empty state when the feed failed", () => {
    setFeed({ isError: true });
    render(<AlertCenter />);

    // An error is not an all-clear, and it never rings the bell.
    const bell = screen.getByRole("button", { name: "Notificaciones" });
    expect(screen.queryByTestId("alert-badge")).not.toBeInTheDocument();

    fireEvent.click(bell);

    expect(
      screen.getByText("No se pudieron cargar las notificaciones"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Revisa tu conexión e inténtalo de nuevo."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Todo en orden")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reintentar" }),
    ).toBeInTheDocument();
  });

  it("asks the feed again from the retry button", () => {
    const refetch = vi.fn();
    setFeed({ isError: true, refetch });
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones" }));

    refetch.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the alerts it already had when a later request fails", () => {
    setFeed({ alerts: twoAlerts, isError: true });
    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));

    expect(screen.getByText("Suscripción vencida")).toBeInTheDocument();
    expect(
      screen.queryByText("No se pudieron cargar las notificaciones"),
    ).not.toBeInTheDocument();
  });

  it("keeps both acknowledgements made in the same tick", () => {
    // Nothing to acknowledge yet, so opening the panel writes no ledger entry.
    setFeed();
    const { rerender } = render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones" }));
    expect(ledger()).toEqual({});

    // A refetch brings the alerts in while the panel is already open: two rows
    // can now be followed before React re-renders, which is how the header and
    // the rail (one ledger, two bells) race each other.
    setFeed({ alerts: twoAlerts });
    rerender(<AlertCenter />);

    const first = screen.getByText("Suscripción vencida").closest("a")!;
    const second = screen.getByText("2 tareas vencidas").closest("a")!;
    act(() => {
      first.click();
      second.click();
    });

    expect(ledger()).toEqual({
      "billing:past-due": "rev-billing",
      "tasks:overdue": "rev-tasks",
    });
  });
});

describe("AlertCenter notifications", () => {
  beforeEach(() => {
    localStorage.clear();
    authState.user = { id: "u1", organizationId: "org-1", role: "ADMIN" };
    setFeed({ alerts: twoAlerts });
  });

  afterEach(() => {
    cleanup();
    authState.user = { id: "u1", organizationId: "org-1", role: "ADMIN" };
  });

  const bell = () => screen.getByRole("button", { name: /^Notificaciones/ });
  const many = (count: number): AlertFixture[] =>
    Array.from({ length: count }, (_, index) => ({
      ...twoAlerts[1],
      id: `notice-${index}`,
      title: `Aviso ${index}`,
    }));

  it("asks the feed again each time the panel opens", () => {
    const refetch = vi.fn();
    setFeed({ alerts: twoAlerts, refetch });
    render(<AlertCenter />);
    expect(refetch).not.toHaveBeenCalled();

    fireEvent.click(bell());
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Suscripción vencida")).toBeInTheDocument();

    fireEvent.click(bell());
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows how many are unread, nine plus from ten, and nothing at zero", () => {
    const { rerender } = render(<AlertCenter />);
    expect(screen.getByTestId("alert-badge")).toHaveTextContent(/^2$/);

    setFeed({ alerts: many(9) });
    rerender(<AlertCenter />);
    expect(screen.getByTestId("alert-badge")).toHaveTextContent(/^9$/);
    expect(bell()).toHaveAccessibleName("Notificaciones, 9 sin leer");

    setFeed({ alerts: many(10) });
    rerender(<AlertCenter />);
    expect(screen.getByTestId("alert-badge")).toHaveTextContent(/^9\+$/);
    expect(bell()).toHaveAccessibleName("Notificaciones, 9+ sin leer");

    setFeed();
    rerender(<AlertCenter />);
    expect(screen.queryByTestId("alert-badge")).not.toBeInTheDocument();
  });

  it("keeps the number live while the panel is open", () => {
    const { rerender } = render(<AlertCenter />);
    fireEvent.click(bell());

    setFeed({ alerts: many(3) });
    rerender(<AlertCenter />);

    expect(bell()).toHaveAccessibleName("Notificaciones, 3 sin leer");
    expect(screen.getByTestId("alert-badge")).toHaveTextContent(/^3$/);
  });

  it("does not inherit another user's read marks", () => {
    render(<AlertCenter />);
    fireEvent.click(bell());
    markAll();
    cleanup();

    authState.user = { id: "u2", organizationId: "org-1", role: "ADMIN" };
    render(<AlertCenter />);

    expect(bell()).toHaveAccessibleName("Notificaciones, 2 sin leer");
  });

  it("follows the marks another tab writes, without overwriting them", () => {
    render(<AlertCenter />);

    act(() => {
      localStorage.setItem(
        LEDGER_KEY,
        JSON.stringify({
          "billing:past-due": {
            revision: "rev-billing",
            category: "billing",
          },
        }),
      );
      window.dispatchEvent(new StorageEvent("storage", { key: LEDGER_KEY }));
    });

    expect(bell()).toHaveAccessibleName("Notificaciones, 1 sin leer");
    fireEvent.click(bell());
    fireEvent.click(screen.getByRole("link", { name: /2 tareas vencidas/ }));
    expect(ledger()).toEqual({
      "billing:past-due": "rev-billing",
      "tasks:overdue": "rev-tasks",
    });
  });

  it("says which part could not be checked instead of an all-clear", () => {
    const refetch = vi.fn();
    setFeed({ unavailable: ["loans", "tasks"], refetch });
    render(<AlertCenter />);
    fireEvent.click(bell());

    expect(screen.queryByText("Todo en orden")).not.toBeInTheDocument();
    expect(
      screen.getByText("No se pudo revisar: préstamos, tareas."),
    ).toBeInTheDocument();
    refetch.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("says which part could not be checked above the notices it did read", () => {
    setFeed({ alerts: twoAlerts, unavailable: ["stock"] });
    render(<AlertCenter />);
    fireEvent.click(bell());

    expect(
      screen.getByText("No se pudo revisar: inventario."),
    ).toBeInTheDocument();
    expect(screen.getByText("Suscripción vencida")).toBeInTheDocument();
  });

  it("claims nothing before the server has answered", () => {
    setFeed({ isAnswered: false });
    render(<AlertCenter />);
    fireEvent.click(bell());

    expect(screen.getByText("Cargando notificaciones…")).toBeInTheDocument();
    expect(screen.queryByText("Todo en orden")).not.toBeInTheDocument();
  });

  it("claims nothing for a session without an organization", () => {
    setFeed({ isAnswered: false, hasScope: false });
    render(<AlertCenter />);
    fireEvent.click(bell());

    expect(
      screen.getByText("Sin organización seleccionada"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Todo en orden")).not.toBeInTheDocument();
  });

  const everyPath: AlertFixture[] = [
    "/settings/billing",
    "/inventory?filter=lowStock",
    "/loans",
    "/tasks",
  ].map((href, index) => ({
    ...twoAlerts[1],
    id: `notice-${index}`,
    title: `Aviso ${index}`,
    href,
  }));

  it.each([
    ["ADMIN", [true, true, true, true], true],
    ["CASHIER", [false, true, true, true], false],
    ["INVENTORY_USER", [false, true, false, true], true],
  ] as const)(
    "links %s only where it can enter",
    (role, linked, history) => {
      authState.user = { id: "u1", organizationId: "org-1", role };
      setFeed({ alerts: everyPath });
      render(<AlertCenter />);
      fireEvent.click(bell());

      linked.forEach((expected, index) => {
        expect(
          screen.getByText(`Aviso ${index}`).closest("a") !== null,
        ).toBe(expected);
      });
      expect(
        screen.queryByRole("link", {
          name: "Ver todas las notificaciones",
        }) !== null,
      ).toBe(history);
    },
  );

  it("wraps a long notice text instead of cutting it", () => {
    const detail =
      "Detergente líquido concentrado para ropa oscura 3 L, Suavizante 3 L y 4 más";
    setFeed({ alerts: [{ ...twoAlerts[1], detail }] });
    render(<AlertCenter />);
    fireEvent.click(bell());

    const text = screen.getByText(detail);
    expect(text.className).not.toMatch(/truncate|line-clamp|whitespace-nowrap/);
    expect(text.parentElement).toHaveClass("min-w-0", "break-words");
  });

  it("reads a notice that leads nowhere and marks it read", () => {
    authState.user = {
      id: "u1",
      organizationId: "org-1",
      role: "INVENTORY_USER",
    };
    setFeed({ alerts: [{ ...twoAlerts[0], category: "loans", href: "/loans" }] });
    render(<AlertCenter />);
    fireEvent.click(bell());

    const row = screen.getByRole("button", { name: /Suscripción vencida/ });
    expect(row).toHaveTextContent("Marcar como leída");
    fireEvent.click(row);

    expect(screen.getByRole("dialog", { name: "Notificaciones" })).toBeInTheDocument();
    expect(ledger()).toEqual({ "billing:past-due": "rev-billing" });
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row).not.toHaveTextContent("Marcar como leída");
    expect(bell()).toHaveAccessibleName("Notificaciones");
  });
});

describe("AlertCenter mobile panel", () => {
  afterEach(() => {
    cleanup();
    Object.defineProperty(window, "innerWidth", {
      value: 1024,
      configurable: true,
      writable: true,
    });
  });

  it("opens below the mobile header and pays the side insets", () => {
    Object.defineProperty(window, "innerWidth", {
      value: 390,
      configurable: true,
      writable: true,
    });
    setFeed({ alerts: twoAlerts });
    localStorage.clear();
    render(<AlertCenter />);

    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));

    const panel = screen.getByRole("dialog", { name: "Notificaciones" });
    expect(panel.className).toContain("var(--mobile-header)");
    expect(panel.className).toContain("var(--safe-top)");
    expect(panel.className).toContain("var(--safe-left)");
    expect(panel.className).toContain("var(--safe-right)");
    // Never taller than the viewport it is pinned into.
    expect(panel.className).toContain("100dvh");
  });
});

function setViewport(width: number, height: number) {
  for (const [key, value] of [
    ["innerWidth", width],
    ["innerHeight", height],
  ] as const) {
    Object.defineProperty(window, key, {
      value,
      configurable: true,
      writable: true,
    });
  }
}

function domRect(top: number, bottom: number, left: number, right: number) {
  return {
    top,
    bottom,
    left,
    right,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({}),
  } as DOMRect;
}

/**
 * The desktop header mounts the bell at the top of the screen, where the rail
 * flyout math would open the panel over the header and hide the bell and the
 * avatar next to it. The mount site names that placement, so the panel hangs
 * under its own trigger and ends on the account menu's right edge.
 */
describe("AlertCenter header placement", () => {
  beforeEach(() => {
    localStorage.clear();
    setFeed({ alerts: twoAlerts });
    setViewport(1590, 913);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setViewport(1024, 768);
  });

  it("opens below the bell, aligned with the header's right content edge", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.hasAttribute("data-app-header-actions")) {
          return domRect(0, 56, 1500, 1566);
        }
        if (this.getAttribute("aria-label")?.startsWith("Notificaciones")) {
          return domRect(12, 44, 1468, 1500);
        }
        return domRect(0, 0, 0, 0);
      },
    );

    render(
      <div data-app-header-actions="">
        <AlertCenter placement="header" />
      </div>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));

    const panel = screen.getByRole("dialog", { name: "Notificaciones" });
    // 8px under the bell's own bottom edge.
    expect(panel.style.top).toBe("52px");
    // Right edge on the same line as the account menu.
    expect(panel.style.left).toBe("1214px");
    expect(panel.style.bottom).toBe("");
    // Same width as the rail flyout, capped by the space left below.
    expect(panel.className).toContain("w-[22rem]");
    expect(panel.style.maxHeight).toBe("849px");
  });

  it("gives the focus back to the bell on Escape", () => {
    render(<AlertCenter placement="header" />);

    const bell = screen.getByRole("button", { name: "Notificaciones, 2 sin leer" });
    fireEvent.click(bell);
    expect(screen.getByRole("dialog", { name: "Notificaciones" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(
      screen.queryByRole("dialog", { name: "Notificaciones" }),
    ).not.toBeInTheDocument();
    expect(bell).toHaveFocus();
  });

  it("keeps the rail flyout for a mount that names no placement", () => {
    setViewport(1440, 900);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.getAttribute("aria-label")?.startsWith("Notificaciones")) {
          return domRect(768, 800, 268, 300);
        }
        return domRect(0, 0, 0, 0);
      },
    );

    render(<AlertCenter />);
    fireEvent.click(screen.getByRole("button", { name: "Notificaciones, 2 sin leer" }));

    const panel = screen.getByRole("dialog", { name: "Notificaciones" });
    // Right of the rail and growing upward, exactly as the footer bell does.
    expect(panel.style.left).toBe("312px");
    expect(panel.style.bottom).toBe("100px");
  });
});
