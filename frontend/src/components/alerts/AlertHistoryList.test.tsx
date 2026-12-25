import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { StockAlertHistoryItem } from "@/hooks/useAlertNotifications";
import { AlertHistoryList } from "./AlertHistoryList";

const nowIso = new Date().toISOString();
const yesterdayIso = new Date(Date.now() - 86_400_000).toISOString();

function event(
  overrides: Partial<StockAlertHistoryItem> & { id: string },
): StockAlertHistoryItem {
  return {
    product: { id: "p1", name: "Café molido 500 g", sku: "BEB-003" },
    episode: 2,
    kind: "NOTIFIED",
    failureReason: null,
    createdAt: nowIso,
    ...overrides,
  };
}

function renderList(items: StockAlertHistoryItem[]) {
  return render(<AlertHistoryList items={items} />);
}

function rowOf(name: string) {
  return screen.getByRole("link", { name: new RegExp(name) }).closest("li")!;
}

describe("AlertHistoryList", () => {
  it("groups the rows under a day heading and counts each group", () => {
    renderList([
      event({ id: "a" }),
      event({ id: "b", product: { id: "p2", name: "Arroz 1 kg", sku: "ABA-001" } }),
      event({ id: "c", createdAt: yesterdayIso }),
    ]);

    expect(screen.getByRole("heading", { name: "Hoy" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Ayer" })).toBeInTheDocument();

    const today = screen.getByRole("heading", { name: "Hoy" }).closest("section")!;
    expect(within(today).getAllByRole("listitem")).toHaveLength(2);
    expect(within(today).getByText("2")).toHaveClass("tabular-nums");
  });

  it("says in plain words what happened for every kind in the payload", () => {
    renderList([
      event({ id: "1", kind: "OPENED" }),
      event({ id: "2", kind: "RESOLVED" }),
      event({ id: "3", kind: "NOTIFIED" }),
      event({ id: "4", kind: "FAILED", failureReason: "provider_rejected" }),
      event({ id: "5", kind: "SKIPPED", failureReason: "no_recipient" }),
    ]);

    const sentences = screen
      .getAllByRole("link")
      .map((link) => link.closest("p")!.textContent);
    expect(sentences).toEqual([
      "Café molido 500 g quedó con stock bajo",
      "Café molido 500 g ya no tiene stock bajo",
      "Se envió por WhatsApp el aviso de Café molido 500 g",
      "No se pudo enviar por WhatsApp el aviso de Café molido 500 g",
      "No se envió por WhatsApp el aviso de Café molido 500 g",
    ]);
  });

  it("shows a 6px delivery dot only for a sent notice", () => {
    renderList([
      event({ id: "1", kind: "OPENED" }),
      event({ id: "2", kind: "NOTIFIED" }),
      event({ id: "3", kind: "FAILED", failureReason: "send_failed" }),
      event({ id: "4", kind: "SKIPPED", failureReason: "no_recipient" }),
    ]);

    const outcomes = Array.from(
      document.querySelectorAll("[data-outcome]"),
    ).map((element) => element.getAttribute("data-outcome"));
    expect(outcomes).toEqual(["none", "success", "none", "none"]);

    const delivered = document.querySelector('[data-outcome="success"]')!;
    const dot = delivered.querySelector("span.h-1\\.5");
    expect(dot?.className).toContain("rounded-full");
    expect(dot).toHaveAttribute("aria-hidden", "true");
    expect(document.querySelectorAll("span.rounded-full")).toHaveLength(1);
  });

  it("writes the hour in Bogotá on a 12 hour clock", () => {
    renderList([event({ id: "1", createdAt: "2026-11-15T18:25:00.000Z" })]);

    // Exact text, so a non-breaking space in the day period would not pass.
    const time = document.querySelector("time")!;
    expect(time.textContent).toBe("1:25 p. m.");
  });

  it("links the product to the low-stock catalog and keeps a resolved row unfiltered", () => {
    renderList([
      event({ id: "1" }),
      event({ id: "2", kind: "RESOLVED", product: { id: "p2", name: "Arroz 1 kg", sku: "ABA-001" } }),
    ]);

    expect(
      screen.getByRole("link", { name: "Café molido 500 g en inventario" }),
    ).toHaveAttribute("href", "/inventory?filter=lowStock");
    expect(
      screen.getByRole("link", { name: "Arroz 1 kg en inventario" }),
    ).toHaveAttribute("href", "/inventory");
  });

  it("keeps the SKU as an identifier with tabular figures", () => {
    renderList([event({ id: "1" })]);

    const row = rowOf("Café molido 500 g");
    const sku = within(row).getByText("BEB-003");
    expect(sku).toHaveClass("id-text");
    expect(sku).not.toHaveClass("font-mono");
  });

  it("names the failure reason in Spanish instead of the provider code", () => {
    renderList([event({ id: "1", kind: "FAILED", failureReason: "provider_rejected" })]);

    const row = rowOf("Café molido 500 g");
    expect(row).toHaveTextContent("Rechazado por el proveedor");
    expect(row).not.toHaveTextContent("provider_rejected");
  });

  it("keeps a long product name and SKU whole", () => {
    const name = "Pastillas de freno delanteras cerámicas para moto 150 cc";
    const sku = "FRE-DEL-CER-150-000123";
    renderList([event({ id: "1", product: { id: "p9", name, sku } })]);

    const link = screen.getByRole("link", { name: `${name} en inventario` });
    expect(link).toHaveClass("break-words");
    expect(link).not.toHaveClass("truncate");

    expect(link.closest("p")).toHaveClass("break-words");

    const skuLine = screen.getByText(sku).closest("p")!;
    expect(skuLine).toHaveClass("break-words");
    expect(skuLine).not.toHaveClass("truncate");
  });
});
