import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";

/** S12 and S16: the category list's icons, figures and empty states. */

const useCategoriesMock = vi.fn();

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/components/categories/CategoryProductsModal", () => ({
  CategoryProductsModal: ({ category }: { category: { name: string } | null }) =>
    category ? <div role="dialog" aria-label={`Productos de ${category.name}`} /> : null,
}));

vi.mock("@/hooks/useCategories", () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useCategories: (params: unknown) => useCategoriesMock(params),
    useCreateCategory: mutation,
    useUpdateCategory: mutation,
    useDeleteCategory: mutation,
  };
});

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

vi.mock("@/lib/api", () => ({
  getApiErrorMessage: () => "Error",
}));

import CategoriesPage from "./page";

const NAMES = ["Servicios", "Electrónica", "Papelería", "Aseo", "Alimentos", "Bebidas"];

function category(name: string, index: number) {
  return {
    id: `category-${index}`,
    name,
    description: null,
    defaultTaxRate: index === 1 ? null : 19,
    productCount: index + 2,
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function answer(rows: ReturnType<typeof category>[]) {
  useCategoriesMock.mockReturnValue({
    data: {
      data: rows,
      meta: { total: rows.length, page: 1, limit: 10, totalPages: 1 },
    },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  });
}

function renderView(view: "grid" | "table") {
  window.localStorage.setItem("meperpos:view-mode:categories", view);
  return render(<CategoriesPage />);
}

beforeEach(() => {
  answer(NAMES.map(category));
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  useCategoriesMock.mockReset();
});

describe("Categories icons (S16)", () => {
  it.each(["grid", "table"] as const)("uses one neutral treatment for every category in %s view", (view) => {
    const { container } = renderView(view);

    const boxes = Array.from(container.querySelectorAll("svg.lucide-folder-tree"))
      .map((icon) => icon.parentElement!.className)
      // The empty-state and sidebar icons are not category boxes.
      .filter((className) => className.includes("rounded-lg"));
    expect(boxes).toHaveLength(NAMES.length);
    expect(new Set(boxes).size).toBe(1);
    expect(boxes[0]).not.toMatch(/primary|accent|success|warning|danger|info/);
  });
});

describe("Categories table (S12, S16)", () => {
  it("shows the product count as a plain figure that still opens its products", async () => {
    renderView("table");

    const count = screen.getByRole("button", { name: "Ver productos de Servicios" });
    expect(count).toHaveTextContent(/^2$/);
    expect(count.querySelector("svg")).toBeNull();
    expect(count.className).not.toMatch(/(^|\s)(border|bg-)/);
    expect(count.closest("td")!.className).toContain("text-right");
    expect(count.closest("td")!.className).toContain("tabular-nums");

    await userEvent.click(count);
    expect(screen.getByRole("dialog", { name: "Productos de Servicios" })).toBeInTheDocument();
    expect(screen.queryByText("Editar categoría")).toBeNull();
  });

  it("shows the tax as a plain figure without a second percent sign", () => {
    renderView("table");

    const row = screen.getByRole("button", { name: "Editar Servicios" }).closest("tr")!;
    const cell = within(row).getByText("19%");
    expect(cell.tagName).toBe("TD");
    expect(cell.className).toContain("text-right");
    expect(cell.className).toContain("tabular-nums");
    expect(cell.querySelector("svg")).toBeNull();

    const without = screen.getByText("Sin impuesto");
    expect(without.className).not.toMatch(/(^|\s)(border|bg-)/);
  });

  it("right-aligns the headers of the two figure columns", () => {
    renderView("table");

    for (const name of ["Productos", "Impuesto por defecto"]) {
      const header = screen.getByRole("columnheader", { name });
      expect(header.className).toContain("text-right");
      expect(header.className).toContain("tabular-nums");
    }
  });

  it("ends the table card at its last row", () => {
    renderView("table");

    const card = screen.getByRole("table").parentElement!.parentElement!;
    expect(card.className).not.toContain("flex-1");
  });
});

describe("Categories cards (S16)", () => {
  it("does not repeat the percent sign of the tax with an icon", () => {
    renderView("grid");

    const chip = screen.getAllByText("19%")[0];
    expect(chip.querySelector("svg")).toBeNull();
  });
});

describe("Categories empty states (S12.5)", () => {
  it("offers to clear a search with no results", async () => {
    answer([]);
    renderView("table");

    await userEvent.type(screen.getByRole("searchbox"), "zzz");
    expect(screen.getByText("Sin resultados para tu búsqueda")).toBeInTheDocument();
    expect(screen.queryByText("No hay categorías registradas")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Limpiar filtros" }));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    const query = useCategoriesMock.mock.calls.at(-1)![0] as { search?: string; page: number };
    expect(query.search).toBeUndefined();
    expect(query.page).toBe(1);
  });

  it("claims nothing about the list while the previous answer is still on screen", () => {
    useCategoriesMock.mockReturnValue({
      data: { data: [], meta: { total: 0, page: 1, limit: 10, totalPages: 1 } },
      isLoading: false,
      isFetching: true,
      isPlaceholderData: true,
      refetch: vi.fn(),
    });
    renderView("table");

    expect(screen.queryByText("No hay categorías registradas")).toBeNull();
  });

  it("offers nothing to clear when the list is truly empty", () => {
    answer([]);
    renderView("table");

    expect(screen.getByText("No hay categorías registradas")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Limpiar filtros" })).toBeNull();
  });
});
