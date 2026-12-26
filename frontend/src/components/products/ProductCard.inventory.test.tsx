import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProductCard } from "@/components/products/ProductCard";
import { formatCurrency } from "@/lib/utils";

const baseProduct = {
  id: "p-1",
  name: "Camisa de lino natural",
  sku: "SKU-0001",
  imageUrl: null,
  stock: 20,
  salePrice: 45000,
  // The server ships the low-stock flag; the card renders it and never re-derives it.
  isLowStock: false,
  category: { name: "Ropa" },
  active: true,
};

describe("ProductCard inventory mode — status chip", () => {
  it("prints no status chip, nor an empty chip row, on a healthy product", () => {
    const { container } = render(<ProductCard product={baseProduct} mode="inventory" />);

    expect(screen.queryByText("Activo")).toBeNull();
    // The overlay host goes with it: a card without marks has no chip row at all.
    expect(container.querySelector('[class*="left-2"]')).toBeNull();
  });

  it("shows 'Stock bajo' chip with alert dot when the server flags low stock", () => {
    render(
      <ProductCard
        product={{ ...baseProduct, stock: 3, isLowStock: true }}
        mode="inventory"
      />,
    );

    expect(screen.getByText("Stock bajo")).toBeInTheDocument();
    expect(screen.getByTestId("stock-alert-icon")).toBeInTheDocument();
  });

  it("does not show 'Stock bajo' when the numbers would qualify but the server flag is false", () => {
    // The drift this guards: an untracked product can carry stale stock/minStock. The
    // server rule says false, so the card must read the flag, not the arithmetic.
    render(
      <ProductCard
        product={{ ...baseProduct, stock: 1, isLowStock: false }}
        mode="inventory"
      />,
    );

    expect(screen.queryByText("Stock bajo")).toBeNull();
    expect(screen.queryByTestId("stock-alert-icon")).toBeNull();
  });

  it("shows 'Agotado' chip when stock is 0", () => {
    render(
      <ProductCard
        // A tracked product at zero IS low on stock server-side, so the flag is true here:
        // "Agotado" must still win the status chain over the lower-severity low stock.
        product={{ ...baseProduct, stock: 0, isLowStock: true }}
        mode="inventory"
      />,
    );

    expect(screen.getByText("Agotado")).toBeInTheDocument();
    expect(screen.getByTestId("stock-alert-icon")).toBeInTheDocument();
  });

  it("shows a 'Servicio' chip instead of an 'Agotado' chip when the item is a service", () => {
    render(
      <ProductCard
        product={{ ...baseProduct, type: "SERVICE", stock: 0 }}
        mode="inventory"
      />,
    );

    const chip = screen.getByTestId("service-chip");
    expect(chip.textContent?.trim()).toBe("Servicio");

    // A service is sold labour: it can never be out of stock, so neither the out-of-stock
    // nor the low-stock chip may appear, and the stock badge must not read "0 uds.".
    expect(screen.queryByText("Agotado")).toBeNull();
    expect(screen.queryByText("Stock bajo")).toBeNull();
    expect(screen.queryByTestId("stock-alert-icon")).toBeNull();

    // The chip already carries the fact: no duplicate stock pill for a service.
    expect(screen.queryByTestId("product-stock")).toBeNull();
    expect(screen.queryByText("0 uds.")).toBeNull();
  });

  it("shows a 'Sin inventario' chip instead of an 'Agotado' chip when the product is untracked", () => {
    render(
      <ProductCard
        product={{
          ...baseProduct,
          type: "PRODUCT",
          tracksStock: false,
          stock: 0,
        }}
        mode="inventory"
      />,
    );

    const chip = screen.getByTestId("untracked-chip");
    expect(chip.textContent?.trim()).toBe("Sin inventario");

    // An untracked product is real merchandise nobody counts: it can never be out of
    // stock nor low on stock, so no stock alert chip may appear, and the stock badge
    // must not read the stored "0 uds.".
    expect(screen.queryByText("Agotado")).toBeNull();
    expect(screen.queryByText("Stock bajo")).toBeNull();
    expect(screen.queryByTestId("stock-alert-icon")).toBeNull();

    // The chip already says it: no duplicate "Sin inventario" stock pill, and never "0 uds.".
    expect(screen.queryByTestId("product-stock")).toBeNull();
    expect(screen.queryByText("0 uds.")).toBeNull();
  });

  it("does not show stock alerts for untracked goods even when stored stock is low", () => {
    render(
      <ProductCard product={{ ...baseProduct, tracksStock: false, stock: 3 }} mode="inventory" />,
    );

    expect(screen.getByTestId("untracked-chip")).toHaveTextContent("Sin inventario");
    expect(screen.queryByTestId("product-stock")).toBeNull();
    expect(screen.queryByText("3 uds.")).toBeNull();
    expect(screen.queryByTestId("stock-alert-icon")).toBeNull();
  });

  it.each([true, null, undefined])("shows stored stock for tracked goods with tracksStock=%s", (flag) => {
    render(
      <ProductCard product={{ ...baseProduct, tracksStock: flag, stock: 7 }} mode="inventory" />,
    );

    expect(screen.getByText("7 uds.")).toBeInTheDocument();
    expect(screen.queryByTestId("untracked-chip")).toBeNull();
  });

  it("keeps service status ahead of the untracked flag", () => {
    render(
      <ProductCard product={{ ...baseProduct, type: "SERVICE", tracksStock: false, stock: 0 }} mode="inventory" />,
    );

    expect(screen.getByTestId("service-chip")).toHaveTextContent("Servicio");
    expect(screen.queryByTestId("product-stock")).toBeNull();
    expect(screen.queryByTestId("untracked-chip")).toBeNull();
  });

  it("keeps inactive status ahead of the untracked flag", () => {
    render(
      <ProductCard product={{ ...baseProduct, tracksStock: false, stock: 0, active: false }} mode="inventory" />,
    );

    expect(screen.getByText("Inactivo")).toBeInTheDocument();
    expect(screen.queryByTestId("untracked-chip")).toBeNull();
    expect(screen.queryByTestId("stock-alert-icon")).toBeNull();
  });

  it("shows 'Inactivo' rather than 'Servicio' when a service has been deactivated", () => {
    render(
      <ProductCard
        product={{
          ...baseProduct,
          type: "SERVICE",
          stock: 0,
          active: false,
        }}
        mode="inventory"
      />,
    );

    // Deactivating a service must stay visible: a service is sold labour that can never be
    // out of stock, but the inactive state still wins over the type, so the state chip is
    // neither the service chip nor an out-of-stock chip.
    expect(screen.getByText("Inactivo")).toBeInTheDocument();
    expect(screen.queryByTestId("service-chip")).toBeNull();
    expect(screen.queryByTestId("stock-alert-icon")).toBeNull();
  });
});

describe("ProductCard inventory mode — separate price and stock", () => {
  it("renders stock count apart from the price panel", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);
    expect(screen.getByText("20 uds.")).toBeInTheDocument();
    expect(screen.getByTestId("product-price-panel")).not.toContainElement(screen.getByTestId("product-stock"));
  });

  it("renders the formatted COP price", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);
    expect(screen.getByText("$ 45.000")).toBeInTheDocument();
  });
});

describe("ProductCard inventory mode — inactive state", () => {
  it("renders 'Inactivo' badge and dims the card when product.active === false", () => {
    const { container } = render(
      <ProductCard
        product={{ ...baseProduct, active: false }}
        mode="inventory"
      />,
    );

    expect(screen.getByText("Inactivo")).toBeInTheDocument();
    expect(container.firstChild).toHaveClass("opacity-60");
  });

  it("does NOT render 'Inactivo' badge when product is active", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);
    expect(screen.queryByText("Inactivo")).toBeNull();
  });
});

describe("ProductCard inventory mode — sku below the name", () => {
  it("renders the SKU under the product name", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);
    expect(screen.getByText("SKU-0001")).toBeInTheDocument();
  });
});

describe("ProductCard inventory mode — footer action", () => {
  it("does NOT render any footer button when neither onDelete nor onReactivate is provided", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders 'Desactivar' when onDelete is provided and calls it without propagating the click", async () => {
    const onClick = vi.fn();
    const onDelete = vi.fn();
    const user = userEvent.setup();

    render(
      <ProductCard
        product={baseProduct}
        mode="inventory"
        onClick={onClick}
        onDelete={onDelete}
      />,
    );

    const button = screen.getByRole("button", { name: /desactivar producto/i });
    await user.click(button);

    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("renders 'Reactivar' when onReactivate is provided (and onDelete is not)", async () => {
    const onReactivate = vi.fn();
    const user = userEvent.setup();

    render(
      <ProductCard
        product={{ ...baseProduct, active: false }}
        mode="inventory"
        onReactivate={onReactivate}
      />,
    );

    const button = screen.getByRole("button", { name: /reactivar producto/i });
    await user.click(button);

    expect(onReactivate).toHaveBeenCalledTimes(1);
  });
});

describe("ProductCard inventory mode — full-card edit target", () => {
  it("exposes an edge-to-edge edit button over the media, details, and empty card space", async () => {
    const onEdit = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <ProductCard product={baseProduct} mode="inventory" onClick={onEdit} />,
    );

    const card = container.firstElementChild;
    // With the explicit rail edit button gone, exactly one control opens the editor.
    const editTarget = screen.getByRole("button", { name: /editar producto: camisa de lino natural/i });
    expect(screen.queryByRole("button", { name: /^editar producto$/i })).toBeNull();
    // JSDOM cannot hit-test CSS. An absolute inset-0 button is the full-card
    // interaction surface, including blank space that has no content element.
    expect(card).toHaveClass("relative");
    expect(editTarget).toHaveClass("absolute", "inset-0", "z-10", "rounded-[inherit]");
    expect(editTarget.parentElement).toBe(card);
    await user.click(editTarget);
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("keeps deactivation outside the full-card edit target", async () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <ProductCard product={baseProduct} mode="inventory" onClick={onEdit} onDelete={onDelete} />,
    );

    const editTarget = screen.getByRole("button", { name: /editar producto: camisa de lino natural/i });
    const deactivate = screen.getByRole("button", { name: /desactivar producto/i });
    expect(editTarget).not.toContainElement(deactivate);
    expect(container.querySelector("button button")).toBeNull();
    await user.click(deactivate);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onEdit).not.toHaveBeenCalled();
    await user.click(editTarget);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("keeps reactivation outside the full-card edit target for inactive products", async () => {
    const onEdit = vi.fn();
    const onReactivate = vi.fn();
    const user = userEvent.setup();
    render(
      <ProductCard product={{ ...baseProduct, active: false }} mode="inventory" onClick={onEdit} onReactivate={onReactivate} />,
    );

    const editTarget = screen.getByRole("button", { name: /editar producto: camisa de lino natural/i });
    const reactivate = screen.getByRole("button", { name: /reactivar producto/i });
    expect(editTarget).toHaveClass("absolute", "inset-0");
    expect(editTarget).not.toContainElement(reactivate);
    await user.click(reactivate);
    expect(onReactivate).toHaveBeenCalledTimes(1);
    expect(onEdit).not.toHaveBeenCalled();
  });
});

describe("ProductCard inventory mode — keyboard accessibility", () => {
  it("activates onClick with Enter key when focused", async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();

    render(
      <ProductCard product={baseProduct} mode="inventory" onClick={onClick} />,
    );

    const card = screen.getByRole("button", {
      name: /editar producto: camisa de lino natural/i,
    });
    card.focus();
    await user.keyboard("{Enter}");

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("activates onClick with Space key when focused", async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();

    render(
      <ProductCard product={baseProduct} mode="inventory" onClick={onClick} />,
    );

    const card = screen.getByRole("button", {
      name: /editar producto: camisa de lino natural/i,
    });
    card.focus();
    await user.keyboard(" ");

    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("ProductCard inventory mode — category chip", () => {
  it("renders the category name when provided", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);
    expect(screen.getByText("Ropa")).toBeInTheDocument();
  });

  it("renders 'Sin categoría' when category is null", () => {
    render(
      <ProductCard
        product={{ ...baseProduct, category: null }}
        mode="inventory"
      />,
    );
    expect(screen.getByText("Sin categoría")).toBeInTheDocument();
  });
});

describe("ProductCard — offer badge and strikethrough (#74)", () => {
  it("renders an 'Oferta' badge and strikes through the list price when a promo is active", () => {
    render(
      <ProductCard
        product={{
          ...baseProduct,
          salePrice: 10000,
          effectiveSalePrice: 8000,
          promotionType: "PERCENTAGE",
          promotionValue: 20,
        }}
        mode="inventory"
      />,
    );

    expect(screen.getByText(/Oferta/)).toBeInTheDocument();
    // The tag carries the approximate discount %.
    expect(screen.getByText(/Oferta/).textContent).toContain("-20%");

    const listPrice = screen.getByTestId("offer-list-price");
    expect(listPrice).toHaveClass("line-through");
    expect(listPrice.textContent).toContain(formatCurrency(10000));
    expect(screen.getByTestId("offer-effective-price").textContent).toContain(
      formatCurrency(8000),
    );
  });

  it("detects the offer even when salePrice arrives as a numeric string (Decimal)", () => {
    render(
      <ProductCard
        product={{
          ...baseProduct,
          salePrice: "10000" as unknown as number,
          effectiveSalePrice: 8000,
          promotionType: "PERCENTAGE",
          promotionValue: 20,
        }}
        mode="inventory"
      />,
    );

    expect(screen.getByText(/Oferta/)).toBeInTheDocument();
    expect(screen.getByText(/Oferta/).textContent).toContain("-20%");
    expect(screen.getByTestId("offer-list-price").textContent).toContain(
      formatCurrency(10000),
    );
    expect(screen.getByTestId("offer-effective-price").textContent).toContain(
      formatCurrency(8000),
    );
  });

  it("renders neither the 'Oferta' badge nor a strikethrough without an active promo", () => {
    render(
      <ProductCard
        product={{ ...baseProduct, salePrice: 45000 }}
        mode="inventory"
      />,
    );

    expect(screen.queryByText(/Oferta/)).toBeNull();
    expect(screen.queryByTestId("offer-list-price")).toBeNull();
    expect(screen.queryByTestId("offer-effective-price")).toBeNull();
  });

  it("shows the offer price and badge in POS mode too", () => {
    render(
      <ProductCard
        product={{
          ...baseProduct,
          salePrice: 19900,
          effectiveSalePrice: 16915,
          promotionType: "PERCENTAGE",
          promotionValue: 15,
        }}
        mode="pos"
        onClick={() => {}}
      />,
    );

    // The overlay badge stays for pointer widths; the phone tile shows the same
    // discount compactly at the end of the stock line.
    expect(screen.getByText(/Oferta/).textContent).toContain("-15%");
    expect(screen.getByTestId("offer-compact").textContent).toContain("-15%");
    expect(screen.getByTestId("offer-list-price").textContent).toContain(
      formatCurrency(19900),
    );
    expect(screen.getByTestId("offer-effective-price").textContent).toContain(
      formatCurrency(16915),
    );
  });
});

describe("ProductCard — responsive action and price hierarchy", () => {
  it("gives POS a full-card add button that invokes the cart action once without a duplicate rail add button", async () => {
    const onAdd = vi.fn();
    const user = userEvent.setup();
    render(<ProductCard product={baseProduct} mode="pos" onClick={onAdd} />);

    const add = screen.getByRole("button", { name: /agregar al carrito: camisa de lino natural/i });
    expect(add.tagName).toBe("BUTTON");
    expect(screen.queryByRole("button", { name: /^\+ agregar$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /editar producto/i })).toBeNull();
    await user.click(add);
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("keeps the POS media/body clickable and keyboard-operable without nesting action buttons", async () => {
    const onAdd = vi.fn();
    const onToggleFavorite = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <ProductCard product={baseProduct} mode="pos" onClick={onAdd} onToggleFavorite={onToggleFavorite} />,
    );

    const cardAction = screen.getByRole("button", { name: /agregar al carrito: camisa de lino natural/i });
    expect(cardAction.tagName).toBe("BUTTON");
    expect(container.querySelector("button button")).toBeNull();
    await user.click(cardAction);
    cardAction.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onAdd).toHaveBeenCalledTimes(3);
    expect(onToggleFavorite).not.toHaveBeenCalled();
  });

  it("keeps inventory management actions separate from POS add", async () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const user = userEvent.setup();
    render(
      <ProductCard
        product={baseProduct}
        mode="inventory"
        onClick={onEdit}
        onDelete={onDelete}
      />,
    );

    expect(screen.queryByRole("button", { name: /^\+ agregar$/i })).toBeNull();
    // The full-card button is the only edit control; the rail keeps deactivation alone.
    const edit = screen.getByRole("button", { name: /editar producto: camisa de lino natural/i });
    expect(screen.queryByRole("button", { name: /^editar producto$/i })).toBeNull();
    const deactivate = screen.getByRole("button", { name: /desactivar producto/i });
    expect(deactivate).toHaveAttribute("title", "Desactivar producto");
    expect(deactivate).toHaveClass("h-11", "w-11");
    expect(deactivate).not.toHaveTextContent("Desactivar");
    await user.click(edit);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it.each(["pos", "inventory"] as const)(
    "prioritizes the promotional selling price and keeps quiet stock out of the price panel in %s mode",
    (mode) => {
      render(
        <ProductCard
          product={{
            ...baseProduct,
            salePrice: 10000,
            effectiveSalePrice: 8000,
            promotionType: "PERCENTAGE",
            promotionValue: 20,
          }}
          mode={mode}
        />,
      );

      const sellingPrice = screen.getByTestId("offer-effective-price");
      const listPrice = screen.getByTestId("offer-list-price");
      const stock = screen.getByText("20 uds.");
      // Keep the actual NBSP emitted by Intl.NumberFormat; the matcher normalizes it.
      expect(sellingPrice.textContent).toContain(formatCurrency(8000));
      expect(listPrice.textContent).toContain(formatCurrency(10000));
      expect(listPrice.tagName).toBe("S");
      expect(sellingPrice.compareDocumentPosition(listPrice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // Stock lives on the SKU line above the price block, never inside the price panel.
      expect(screen.getByTestId("product-price-panel")).not.toContainElement(stock);
      // A two-column phone card must not clip the actual selling price.
      expect(sellingPrice).not.toHaveClass("truncate");
    },
  );

  it.each(["pos", "inventory"] as const)(
    "allows a long SKU to wrap or ellipsize inside a narrow %s card",
    (mode) => {
      const longSku = "CAMISA-LINO-NATURAL-EXTRA-LARGA-SKU-000001";
      render(
        <ProductCard product={{ ...baseProduct, sku: longSku }} mode={mode} />,
      );

      const sku = screen.getByText(longSku);
      // JSDOM has no layout engine: assert the intrinsic overflow guard, not pixels.
      expect(sku.className).toMatch(/(?:^|\s)(?:break-all|break-words|truncate|overflow-hidden|\[overflow-wrap:anywhere\])(?=\s|$)/);
    },
  );

  it("toggles a POS favorite by keyboard without adding the product", async () => {
    const onAdd = vi.fn();
    const onToggleFavorite = vi.fn();
    const user = userEvent.setup();
    render(
      <ProductCard
        product={baseProduct}
        mode="pos"
        onClick={onAdd}
        onToggleFavorite={onToggleFavorite}
      />,
    );

    const favorite = screen.getByRole("button", { name: /agregar a favoritos/i });
    favorite.focus();
    await user.keyboard("{Enter}");
    await user.click(favorite);
    expect(onToggleFavorite).toHaveBeenCalledTimes(2);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("does not add inactive POS products on click or keyboard activation", async () => {
    const onAdd = vi.fn();
    const user = userEvent.setup();
    render(
      <ProductCard
        product={{ ...baseProduct, active: false }}
        mode="pos"
        onClick={onAdd}
      />,
    );

    const card = screen.getByRole("button", { name: /agregar al carrito: camisa de lino natural/i });
    expect(card).toHaveAttribute("aria-disabled", "true");
    await user.click(card);
    card.focus();
    await user.keyboard("{Enter}");
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("allows untracked goods at zero stock through POS add action", async () => {
    const onAdd = vi.fn();
    const user = userEvent.setup();
    render(
      <ProductCard product={{ ...baseProduct, tracksStock: false, stock: 0 }} mode="pos" onClick={onAdd} />,
    );

    const card = screen.getByRole("button", { name: /agregar al carrito/i });
    expect(card).not.toBeDisabled();
    expect(card).toHaveAttribute("aria-disabled", "false");
    expect(screen.getByTestId("untracked-chip")).toHaveTextContent("Sin inventario");
    expect(screen.queryByTestId("product-stock")).toBeNull();
    expect(screen.queryByText("0 uds.")).toBeNull();
    expect(screen.queryByTestId("stock-alert-icon")).toBeNull();
    await user.click(card);
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("disables POS add action for inactive untracked goods", () => {
    render(
      <ProductCard product={{ ...baseProduct, tracksStock: false, stock: 0, active: false }} mode="pos" onClick={vi.fn()} />,
    );

    const card = screen.getByRole("button", { name: /agregar al carrito/i });
    expect(card).toBeDisabled();
    expect(card).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Inactivo")).toBeInTheDocument();
    expect(screen.queryByTestId("untracked-chip")).toBeNull();
  });

  it("disables cart addition for depleted goods but not stockless services", async () => {
    const onAdd = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(
      <ProductCard product={{ ...baseProduct, stock: 0 }} mode="pos" onClick={onAdd} />,
    );

    const depletedCard = screen.getByRole("button", { name: /agregar al carrito/i });
    expect(depletedCard).toHaveAttribute("disabled");
    expect(depletedCard).toHaveAttribute("aria-disabled", "true");
    await user.click(depletedCard);
    expect(onAdd).not.toHaveBeenCalled();
    rerender(
      <ProductCard
        product={{ ...baseProduct, type: "SERVICE", stock: 0 }}
        mode="pos"
        onClick={onAdd}
      />,
    );
    await user.click(screen.getByRole("button", { name: /agregar al carrito/i }));
    expect(onAdd).toHaveBeenCalledTimes(1);
  });
});

describe("ProductCard — inventory fills the stretched grid row", () => {
  it("grows to its row height at lg while keeping the 216px floor", () => {
    const { container } = render(<ProductCard product={baseProduct} mode="inventory" />);

    // /inventory stretches every row to the space above the pager. The card gives up
    // its poster aspect and its height cap there, so the row decides its height; below
    // lg the poster shape and the minimum height are exactly what they were.
    expect(container.firstElementChild).toHaveClass(
      "min-h-[13.5rem]",
      "lg:h-full",
      "lg:aspect-auto",
      "lg:max-h-none",
    );
  });

  it("gives the extra height to the media band, not to the text block", () => {
    const { container } = render(<ProductCard product={baseProduct} mode="inventory" />);

    const card = container.firstElementChild as HTMLElement;
    const media = screen.getByTestId("product-media");
    const sheet = screen.getByTestId("product-sheet");

    // The photo layer is edge to edge, so a taller card shows more photo — that is
    // what "the media band grows" means for an absolutely positioned layer.
    expect(media).toHaveClass("absolute", "inset-0");
    // The information block stays docked to the bottom at its content height.
    expect(sheet).toHaveClass("mt-auto");
    expect(sheet).not.toHaveClass("flex-1");
    expect(card.lastElementChild).toBe(sheet);
  });

  it("leaves the POS poster card's shape exactly as it was", () => {
    const { container } = render(
      <ProductCard product={baseProduct} mode="pos" onClick={vi.fn()} />,
    );

    const card = container.firstElementChild as HTMLElement;
    expect(card).toHaveClass("aspect-[4/5]", "min-h-[15.5rem]", "max-h-[22rem]");
    expect(card).not.toHaveClass("lg:h-full");
    expect(card).not.toHaveClass("lg:aspect-auto");
    expect(card).not.toHaveClass("lg:max-h-none");
  });
});

describe("ProductCard — premium layout contract", () => {
  it("lays the photo over the whole card frame instead of an inset sub-frame", () => {
    const { container } = render(
      <ProductCard product={baseProduct} mode="inventory" />,
    );

    const card = container.firstElementChild;
    const media = screen.getByTestId("product-media");

    // The photo is the card's own background layer: a direct child, edge to edge,
    // clipped by the card radius so no inner frame ever shows around it.
    expect(card).toHaveClass("relative", "overflow-hidden");
    expect(media).toHaveClass("absolute", "inset-0");
    expect(media.parentElement).toBe(card);
  });

  it("parks status and offer chips top-left as click-through overlays, off the media layer and the content", () => {
    const { container } = render(
      <ProductCard
        product={{
          ...baseProduct,
          stock: 3,
          isLowStock: true,
          salePrice: 10000,
          effectiveSalePrice: 8000,
          promotionType: "PERCENTAGE",
          promotionValue: 20,
        }}
        mode="inventory"
      />,
    );

    const card = container.firstElementChild as HTMLElement;
    const media = screen.getByTestId("product-media");
    const sheet = screen.getByTestId("product-sheet");
    const status = screen.getByText("Stock bajo");
    const offer = screen.getByText(/Oferta/);

    for (const chip of [status, offer]) {
      // A chip inside the content block would push the layout; inside the media layer it
      // would not be a sibling overlay. Neither may hold a chip.
      expect(media).not.toContainElement(chip);
      expect(sheet).not.toContainElement(chip);
      // Either the chip or one chip container is a direct child of the card, and that host
      // is absolute and click-through so it never resizes the card nor steals the click.
      const host = chip.parentElement === card ? chip : (chip.parentElement as HTMLElement);
      expect(host.parentElement).toBe(card);
      expect(host).toHaveClass("absolute", "pointer-events-none");
    }

    // One stacked container holds both chips so they never overlap each other.
    expect(status.parentElement).toBe(offer.parentElement);
    expect(status.parentElement).not.toBe(card);
    expect(status.parentElement).toHaveClass("absolute", "left-2", "top-2", "z-20", "flex", "flex-col");
  });

  it("docks the content sheet as the last layer of the card", () => {
    const { container } = render(
      <ProductCard product={baseProduct} mode="inventory" />,
    );

    const card = container.firstElementChild;
    const sheet = screen.getByTestId("product-sheet");

    expect(sheet.parentElement).toBe(card);
    expect(sheet).toHaveClass("relative", "mt-auto");
    // Reading order matches visual order: the sheet paints above the photo layer.
    expect(
      sheet.compareDocumentPosition(screen.getByTestId("product-media")) &
        Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
  });

  it("highlights the category with the price and keeps stock outside that panel", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);

    const panel = screen.getByTestId("product-price-panel");

    const category = screen.getByText("Ropa");
    const price = screen.getByText("$ 45.000");

    expect(panel).toContainElement(category);
    expect(panel).toContainElement(price);
    // Category reads first, the price right under it, as one highlighted unit.
    expect(category.compareDocumentPosition(price) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // No eyebrow caption and no bordered box: the unit sits straight on the photo scrim.
    expect(screen.queryByText("Precio")).toBeNull();
    expect(panel.className).not.toMatch(/(?:^|\s)border(?:-\S+)?(?=\s|$)/);
    // Stock is its own fact, never a caption of the price.
    expect(panel).not.toContainElement(screen.getByTestId("product-stock"));
  });

  it("exposes the full-card click surface as the single POS add control without a redundant rail button", () => {
    const onAdd = vi.fn();
    render(<ProductCard product={baseProduct} mode="pos" onClick={onAdd} />);

    const add = screen.getByRole("button", { name: /agregar al carrito: camisa de lino natural/i });
    expect(add).toHaveClass("absolute", "inset-0");
    expect(screen.queryByRole("button", { name: /^\+ agregar$/i })).toBeNull();
  });
});

type CardProduct = ComponentProps<typeof ProductCard>["product"];

const promoProduct: CardProduct = {
  ...baseProduct,
  salePrice: 10000,
  effectiveSalePrice: 8000,
  promotionType: "PERCENTAGE",
  promotionValue: 20,
};

describe("ProductCard — premium card v2: shape and layers", () => {
  it("keeps the inventory card short enough for three rows in a 1080p viewport", () => {
    const { container } = render(<ProductCard product={baseProduct} mode="inventory" />);

    // A fixed shape means content can never resize the card: a card stretched by its
    // grid row just shows more photo. Inventory is the short one (three rows between
    // the header and the pager); POS keeps its taller poster.
    expect(container.firstElementChild).toHaveClass(
      "relative",
      "isolate",
      "overflow-hidden",
      "rounded-2xl",
      "aspect-[4/5]",
      "min-h-[13.5rem]",
      "max-h-[22rem]",
    );
    // The sheet is the tight one too: it is what leaves the media band its height.
    expect(screen.getByTestId("product-sheet")).toHaveClass("pt-2.5", "pb-2.5");
  });

  it("keeps the POS card's taller height guard and padding", () => {
    const { container } = render(<ProductCard product={baseProduct} mode="pos" />);

    expect(container.firstElementChild).toHaveClass("min-h-[15.5rem]");
    expect(screen.getByTestId("product-sheet")).toHaveClass("pt-3", "pb-3");
  });

  it.each([
    { label: "service", product: { ...baseProduct, type: "SERVICE", stock: 0 } },
    { label: "untracked", product: { ...baseProduct, tracksStock: false, stock: 0 } },
    { label: "depleted", product: { ...baseProduct, stock: 0, isLowStock: true } },
    { label: "low-stock", product: { ...baseProduct, stock: 3, isLowStock: true } },
    { label: "promotional", product: promoProduct },
    {
      label: "long-named",
      product: {
        ...baseProduct,
        name: "Camisa de lino natural con cuello mao y botones de coco tallados a mano",
        sku: "CAMISA-LINO-NATURAL-EXTRA-LARGA-SKU-000001",
      },
    },
  ] satisfies Array<{ label: string; product: CardProduct }>)(
    "renders a $label POS card with the exact root shape of a plain card",
    ({ product }) => {
      const plain = render(<ProductCard product={baseProduct} mode="pos" onClick={vi.fn()} />);
      const plainClassName = plain.container.firstElementChild?.className;
      plain.unmount();

      const { container } = render(<ProductCard product={product} mode="pos" onClick={vi.fn()} />);

      // The chip (or the name, or the promo) never changes the card shape.
      expect(container.firstElementChild).toHaveClass("aspect-[4/5]");
      expect(container.firstElementChild?.className).toBe(plainClassName);
    },
  );

  it.each(["pos", "inventory"] as const)("paints no backdrop filter anywhere in a %s card", (mode) => {
    const { container } = render(
      <ProductCard
        product={{ ...promoProduct, stock: 3, isLowStock: true }}
        mode={mode}
        onClick={vi.fn()}
        onDelete={vi.fn()}
        onToggleFavorite={vi.fn()}
        isFavorite
      />,
    );

    // backdrop-blur under overflow-hidden + rounded + a hover transform is what leaves a
    // grey wedge in the rounded corner, so no layer of the card may use one.
    const card = container.firstElementChild as HTMLElement;
    const nodes = [card, ...Array.from(card.querySelectorAll("*"))];
    expect(nodes.length).toBeGreaterThan(10);
    for (const node of nodes) {
      expect(node.getAttribute("class") ?? "").not.toMatch(/backdrop-/);
    }
  });

  it("paints a flat dark placeholder with a centered icon when there is no photo", () => {
    render(<ProductCard product={baseProduct} mode="pos" />);

    const media = screen.getByTestId("product-media");

    expect(media).toHaveClass("absolute", "inset-0", "rounded-[inherit]");
    expect(media.querySelector('[class*="bg-muted"]')).not.toBeNull();
    expect(media.querySelector("svg")).not.toBeNull();
  });

  it.each(["pos", "inventory"] as const)("uses no gradient anywhere in the %s card", (mode) => {
    const { container } = render(<ProductCard product={promoProduct} mode={mode} onClick={vi.fn()} />);

    for (const node of [container.firstElementChild!, ...Array.from(container.querySelectorAll("*"))]) {
      expect(node.getAttribute("class") ?? "").not.toMatch(/(?:^|\s)(?:bg-gradient|from-|via-|to-)/);
    }
  });

  it("sets the info as a flat dark panel docked last, with no glass layer", () => {
    const { container } = render(<ProductCard product={promoProduct} mode="pos" onClick={vi.fn()} />);

    const card = container.firstElementChild;
    const sheet = screen.getByTestId("product-sheet");

    expect(card?.lastElementChild).toBe(sheet);
    expect(sheet).toHaveClass("relative", "mt-auto", "px-3", "pb-3", "pt-3", "bg-card", "text-foreground");
    expect(sheet.className).not.toMatch(/backdrop-/);
    expect(Array.from(sheet.children).some((child) => child.classList.contains("absolute"))).toBe(false);
  });
});

describe("ProductCard — premium card v2: chips", () => {
  const chipCases: Array<{ label: string; product: CardProduct }> = [
    { label: "Inactivo", product: { ...baseProduct, active: false } },
    { label: "Agotado", product: { ...baseProduct, stock: 0, isLowStock: true } },
    { label: "Stock bajo", product: { ...baseProduct, stock: 3, isLowStock: true } },
    { label: "Servicio", product: { ...baseProduct, type: "SERVICE", stock: 0 } },
    { label: "Sin inventario", product: { ...baseProduct, tracksStock: false, stock: 0 } },
  ];

  it.each(chipCases)("renders the '$label' chip as a compact, photo-safe soft rectangle, never a pill", ({ label, product }) => {
    render(<ProductCard product={product} mode="inventory" />);

    const chip = screen.getByText(label);

    expect(chip).toHaveClass("rounded-md", "bg-card/90");
    expect(chip).not.toHaveClass("rounded-full");
  });

  it("renders the offer badge as a compact, photo-safe soft rectangle, never a pill", () => {
    render(<ProductCard product={promoProduct} mode="inventory" />);

    const offer = screen.getByText(/Oferta/);

    expect(offer).toHaveClass("rounded-md", "bg-card/90");
    expect(offer).not.toHaveClass("rounded-full");
  });

  it("renders the category as a tinted soft-rectangle chip in pos mode", () => {
    render(<ProductCard product={baseProduct} mode="pos" />);

    const category = screen.getByText("Ropa");

    expect(category).toHaveClass("rounded-md", "max-w-full", "truncate", "border", "border-primary/40", "bg-primary/15", "text-primary-text");
    expect(category).not.toHaveClass("rounded-full");
  });

  it("falls back to 'General' for an uncategorized POS card", () => {
    render(<ProductCard product={{ ...baseProduct, category: null }} mode="pos" />);

    expect(screen.getByText("General")).toBeInTheDocument();
    expect(screen.queryByText("Sin categoría")).toBeNull();
  });

  it("never prints an 'Activo' chip in POS mode", () => {
    render(<ProductCard product={baseProduct} mode="pos" onClick={vi.fn()} />);
    expect(screen.queryByText("Activo")).toBeNull();
  });

  it.each([
    { label: "Inactivo", product: { ...baseProduct, active: false } },
    { label: "Agotado", product: { ...baseProduct, stock: 0, isLowStock: true } },
    { label: "Stock bajo", product: { ...baseProduct, stock: 3, isLowStock: true } },
    { label: "Sin inventario", product: { ...baseProduct, tracksStock: false, stock: 0 } },
  ] satisfies Array<{ label: string; product: CardProduct }>)("still shows the '$label' chip in POS mode", ({ label, product }) => {
    render(<ProductCard product={product} mode="pos" onClick={vi.fn()} />);

    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it("shows a POS 'Servicio' chip as a click-through overlay and no stock element", () => {
    const { container } = render(
      <ProductCard product={{ ...baseProduct, type: "SERVICE", stock: 0 }} mode="pos" onClick={vi.fn()} />,
    );

    const card = container.firstElementChild as HTMLElement;
    const chip = screen.getByTestId("service-chip");
    const host = chip.parentElement === card ? chip : (chip.parentElement as HTMLElement);

    expect(chip.textContent?.trim()).toBe("Servicio");
    expect(host.parentElement).toBe(card);
    expect(host).toHaveClass("absolute", "pointer-events-none");
    expect(screen.queryByTestId("product-stock")).toBeNull();
    expect(screen.queryByText("0 uds.")).toBeNull();
  });
});

describe("ProductCard — premium card v2: content block", () => {
  it("sets the name, SKU and price in theme text tokens without truncating the price", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);

    const name = screen.getByRole("heading", { name: "Camisa de lino natural" });
    const sku = screen.getByText("SKU-0001");
    const price = screen.getByText("$ 45.000");

    expect(name).toHaveClass("line-clamp-2", "break-words", "text-sm", "font-semibold", "text-foreground");
    expect(sku).toHaveClass("min-w-0", "id-text", "text-muted-foreground");
    expect(price).toHaveClass("text-xl", "font-semibold", "tabular-nums", "whitespace-nowrap", "text-foreground");
    expect(price).not.toHaveClass("truncate");
  });

  it("keeps the SKU in tabular sans and money out of any mono face", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);

    // Identifiers ride the one loaded family with tabular figures: no second face.
    expect(screen.getByText("SKU-0001")).toHaveClass("id-text");
    expect(screen.getByText("SKU-0001")).not.toHaveClass("font-mono");
    expect(screen.getByText("20 uds.")).toHaveClass("tabular-nums");
    expect(screen.getByText("20 uds.")).not.toHaveClass("font-mono");
  });

  it("shows the stock of tracked goods on the SKU line, outside the price panel", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);

    const sku = screen.getByText("SKU-0001");
    const stock = screen.getByTestId("product-stock");

    expect(stock).toHaveTextContent("20 uds.");
    expect(stock).toHaveClass("shrink-0");
    expect(stock.parentElement).toBe(sku.parentElement);
    // SKU on the left, stock on the right.
    expect(sku.compareDocumentPosition(stock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("product-sheet")).toContainElement(stock);
    expect(screen.getByTestId("product-price-panel")).not.toContainElement(stock);
  });

  it.each([
    { label: "healthy", product: baseProduct, tone: /(?:^|\s)text-muted-foreground(?=\s|$)/ },
    { label: "low", product: { ...baseProduct, stock: 3, isLowStock: true }, tone: /(?:^|\s)text-warning-text(?=\s|$)/ },
    { label: "depleted", product: { ...baseProduct, stock: 0, isLowStock: true }, tone: /(?:^|\s)text-danger-text(?=\s|$)/ },
  ] satisfies Array<{ label: string; product: CardProduct; tone: RegExp }>)(
    "tones the stock count of a $label tracked good by its resolved status",
    ({ product, tone }) => {
      render(<ProductCard product={product} mode="inventory" />);

      expect(screen.getByTestId("product-stock").className).toMatch(tone);
    },
  );

  it("keeps the list price after the effective price and lets it wrap below on a narrow card", () => {
    render(<ProductCard product={promoProduct} mode="pos" />);

    const effective = screen.getByTestId("offer-effective-price");
    const list = screen.getByTestId("offer-list-price");

    expect(list.tagName).toBe("S");
    expect(list).toHaveClass("line-through", "text-muted-foreground");
    expect(effective.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.parentElement).toBe(effective.parentElement);
    expect(effective.parentElement).toHaveClass("flex", "flex-wrap", "items-baseline");
    expect(effective).not.toHaveClass("truncate");
  });
});

describe("ProductCard — premium card v2: control rail", () => {
  it("reveals the inventory deactivate control on hover-capable devices and keeps it visible on touch", () => {
    render(<ProductCard product={baseProduct} mode="inventory" onClick={vi.fn()} onDelete={vi.fn()} />);

    const deactivate = screen.getByRole("button", { name: /desactivar producto/i });
    const rail = deactivate.parentElement as HTMLElement;

    expect(rail).toHaveClass(
      "absolute",
      "right-1.5",
      "top-1.5",
      "z-20",
      "flex-col",
      "transition-opacity",
      "[@media(hover:hover)]:opacity-0",
      "[@media(hover:hover)]:group-hover:opacity-100",
      "focus-within:opacity-100",
    );
    // 44px hit area around a small, flat, quiet disc.
    expect(deactivate).toHaveClass("h-11", "w-11");
    expect(deactivate.firstElementChild).toHaveClass("h-7", "w-7", "bg-card/90", "border-border", "text-muted-foreground");
  });

  it("renders no rail at all in inventory when there is no deactivate or reactivate handler", () => {
    render(<ProductCard product={baseProduct} mode="inventory" onClick={vi.fn()} />);

    // Only the full-card edit button remains.
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /desactivar producto|reactivar producto/i })).toBeNull();
  });

  it("keeps the POS favorite control always visible in one quiet rail without a redundant add button", () => {
    render(<ProductCard product={baseProduct} mode="pos" onClick={vi.fn()} onToggleFavorite={vi.fn()} />);

    const favorite = screen.getByRole("button", { name: /agregar a favoritos/i });

    expect(screen.queryByRole("button", { name: /^\+ agregar$/i })).toBeNull();
    expect(favorite.parentElement?.className).not.toMatch(/opacity-0/);
    expect(favorite).toHaveClass("h-11", "w-11");
    expect(favorite.firstElementChild).toHaveClass("h-7", "w-7", "bg-card/90", "border-border", "text-muted-foreground");
  });

  it("keeps the warning fill on an active favorite star, with a theme-aware glyph", () => {
    render(<ProductCard product={baseProduct} mode="pos" onClick={vi.fn()} isFavorite onToggleFavorite={vi.fn()} />);

    const favorite = screen.getByRole("button", { name: /quitar de favoritos/i });

    expect(favorite.firstElementChild).toHaveClass("bg-warning/35", "border-warning/60", "text-warning-text");
    expect(favorite.firstElementChild?.className).not.toMatch(/(?:^|\s)text-white(?=\s|$)/);
  });
});

describe("ProductCard — theme tokens only", () => {
  // Matches base (unprefixed) utilities that paint a literal palette hue or white/black.
  // Variant-prefixed tokens (e.g. group-hover/rail:text-white on a solid fill) are allowed.
  const LITERAL_COLOR = /^(?:bg|text|border)-(?:white|black|zinc|gray|neutral|stone|slate)(?:\/|-|$)/;

  it.each([
    { label: "POS", props: { mode: "pos" as const, onClick: vi.fn(), onToggleFavorite: vi.fn(), isFavorite: false } },
    { label: "POS favorite", props: { mode: "pos" as const, onClick: vi.fn(), onToggleFavorite: vi.fn(), isFavorite: true } },
    { label: "inventory", props: { mode: "inventory" as const, onClick: vi.fn(), onDelete: vi.fn() } },
  ])("paints the $label card without literal palette or white/black surfaces", ({ props }) => {
    const { container } = render(<ProductCard product={promoProduct} {...props} />);

    const offending = Array.from(container.querySelectorAll("*"))
      .flatMap((node) => Array.from(node.classList))
      .filter((token) => LITERAL_COLOR.test(token));

    expect(offending).toEqual([]);
  });
});

describe("ProductCard — compact POS card on phones (S3.3)", () => {
  it("keeps the add-to-cart target labelled and gives it a pressed state", () => {
    render(<ProductCard product={baseProduct} mode="pos" onClick={vi.fn()} onToggleFavorite={vi.fn()} />);

    const add = screen.getByRole("button", { name: `Agregar al carrito: ${baseProduct.name}` });
    // The aria-label is the documented contract every POS screen reader path uses.
    expect(add.getAttribute("aria-label")).toBe(`Agregar al carrito: ${baseProduct.name}`);
    expect(add.className).toContain("active:bg-muted/20");
  });

  it("shrinks to a phone-sized card while the desktop shape stays as it was", () => {
    render(<ProductCard product={baseProduct} mode="pos" onClick={vi.fn()} onToggleFavorite={vi.fn()} />);

    const card = screen
      .getByRole("button", { name: `Agregar al carrito: ${baseProduct.name}` })
      .parentElement as HTMLElement;

    // Phone: a short card. Wider viewports keep the 4/5 poster shape.
    expect(card.className).toContain("max-sm:min-h-[7rem]");
    expect(card.className).toContain("max-sm:aspect-auto");
    expect(card.className).toContain("aspect-[4/5]");
  });

  it("hides the media strip so the tile starts at the name", () => {
    render(<ProductCard product={baseProduct} mode="pos" onClick={vi.fn()} onToggleFavorite={vi.fn()} />);

    const add = screen.getByRole("button", { name: `Agregar al carrito: ${baseProduct.name}` });
    const card = add.parentElement as HTMLElement;

    // No grey well and no divider line above the name on a phone tile: the whole
    // media layer stays unpainted and the sheet carries the tile from its top edge.
    expect(screen.getByTestId("product-media").className).toContain("max-sm:hidden");
    const sheet = screen.getByTestId("product-sheet");
    expect(sheet.className).toContain("max-sm:border-t-0");
    expect(sheet.className).toContain("max-sm:mt-0");
    // The sheet owns the whole tile, so name, stock and price spread instead of
    // leaving a dead band under the price.
    expect(sheet.className).toContain("max-sm:h-full");
    expect(sheet.className).toContain("max-sm:justify-between");
    expect(card.className).toContain("max-sm:bg-card");
  });

  it("keeps the name full width, the stock under it and the star in the price row", () => {
    render(<ProductCard product={baseProduct} mode="pos" onClick={vi.fn()} onToggleFavorite={vi.fn()} />);

    const name = screen.getByRole("heading", { name: baseProduct.name });
    // Two lines of the tile's full width, broken between words only.
    expect(name.className).toContain("line-clamp-2");
    expect(name.className).toContain("break-words");
    expect(name.className).not.toContain("break-all");
    expect(name.className).not.toContain("pr-11");

    // The stock count starts its own line under the name.
    const stock = screen.getByTestId("product-stock");
    expect(stock.className).toContain("max-sm:ml-0");

    // The price owns the left of the bottom row and yields the star's disc on the right.
    const priceRow = screen.getByTestId("product-price-row");
    expect(priceRow.className).toContain("max-sm:pr-8");
    expect(priceRow.className).toContain("max-sm:min-h-11");
    expect(priceRow.className).toContain("max-sm:items-center");

    // One favourite control, still a 44px target, drawn as a small disc in the
    // tile's bottom corner so it cannot sit on the price or the name.
    const favorite = screen.getByRole("button", { name: /agregar a favoritos/i });
    expect(favorite.className).toContain("h-11");
    expect(favorite.className).toContain("w-11");
    const rail = favorite.parentElement as HTMLElement;
    expect(rail.className).toContain("max-sm:top-auto");
    expect(rail.className).toContain("max-sm:bottom-1.5");
    expect(favorite.firstElementChild?.className).toContain("max-sm:h-6");
    expect(favorite.firstElementChild?.className).toContain("max-sm:w-6");
  });

  it("shows name, price and stock on a phone", () => {
    render(<ProductCard product={baseProduct} mode="pos" onClick={vi.fn()} onToggleFavorite={vi.fn()} />);

    const name = screen.getByRole("heading", { name: baseProduct.name });
    expect(name.className).toContain("line-clamp-2");
    expect(name.className).toContain("max-sm:text-[13px]");

    expect(screen.getByTestId("product-stock")).toBeInTheDocument();
    expect(screen.getByTestId("product-price-panel")).toBeInTheDocument();
  });
});

describe("ProductCard — POS tile lines survive the tighter desktop grid", () => {
  const longSku = "CAMISA-LINO-NATURAL-EXTRA-LARGA-SKU-000001";

  it("keeps a long SKU whole and lets the units drop under it", () => {
    render(<ProductCard product={{ ...baseProduct, sku: longSku, stock: 1240 }} mode="pos" onClick={vi.fn()} />);

    const sku = screen.getByTestId("product-sku");
    const stock = screen.getByTestId("product-stock");

    // Neither is cut: the line wraps, and only an identifier wider than the tile breaks.
    expect(stock.parentElement).toBe(sku.parentElement);
    expect(sku).toHaveClass("min-w-0", "[overflow-wrap:anywhere]");
    expect(sku).not.toHaveClass("truncate");
    expect(sku.parentElement).toHaveClass("flex-wrap");
    expect(sku).not.toHaveClass("shrink-0");
    expect(stock).toHaveClass("shrink-0", "whitespace-nowrap");
    // The pill is the line's right-hand fact: its count sits after the SKU.
    expect(sku.compareDocumentPosition(stock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(stock).toHaveTextContent("1240 uds.");
  });

  it("gives the category chip its own line at the tile's full width", () => {
    render(
      <ProductCard
        product={{ ...baseProduct, category: { name: "Panadería y Pastelería" } }}
        mode="pos"
        onClick={vi.fn()}
      />,
    );

    const chip = screen.getByTestId("product-category");
    const priceRow = screen.getByTestId("product-price-row");

    // A long category name is not squeezed by the price: it owns a whole line,
    // may use every pixel the tile gives it, and ellipsizes beyond that.
    expect(chip).toHaveTextContent("Panadería y Pastelería");
    expect(chip).toHaveClass("block", "w-fit", "max-w-full", "truncate");
    expect(chip.parentElement).toBe(priceRow.parentElement);
    expect(chip.nextElementSibling).toBe(priceRow);
    // The price row keeps its own line underneath, prices intact.
    expect(priceRow).toHaveClass("flex", "flex-wrap", "items-baseline");
    expect(screen.getByText("$ 45.000")).not.toHaveClass("truncate");
  });

  it("keeps the inventory tile's lines exactly as they were", () => {
    render(<ProductCard product={{ ...baseProduct, sku: longSku }} mode="inventory" />);

    expect(screen.getByTestId("product-sku")).toHaveClass("min-w-0", "id-text");
    expect(screen.getByTestId("product-stock")).toHaveClass("shrink-0");
    expect(screen.getByTestId("product-category")).toHaveClass("max-w-full", "truncate");
  });
});


describe("ProductCard inventory mode — S24 hierarchy and tones", () => {
  const COLOUR = /(?:success|warning|danger|info|primary)/;

  it("keeps the price larger than the name on a phone, apart from the category", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);

    const price = screen.getByText("$ 45.000");
    expect(price).toHaveClass("text-xl", "font-semibold");
    expect(price.className).not.toMatch(/max-sm:text-/);
    expect(screen.getByTestId("product-price-row")).toHaveClass("mt-1.5");
    expect(screen.getByTestId("product-price-row").className).not.toMatch(/max-sm:mt-0/);
  });

  it("writes the category as neutral text that may truncate, with its whole name as title", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);

    const category = screen.getByTestId("product-category");
    expect(category).toHaveClass("truncate", "text-muted-foreground");
    expect(category).toHaveAttribute("title", "Ropa");
    expect(category.className).not.toMatch(COLOUR);
    expect(category.className).not.toMatch(/(?:^|\s)(?:border|bg-|rounded)/);
  });

  it("writes normal units without a coloured plate", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);

    const stock = screen.getByTestId("product-stock");
    expect(stock.className).not.toMatch(COLOUR);
    expect(stock.className).not.toMatch(/(?:^|\s)bg-/);
  });

  it.each([
    { testId: "service-chip", product: { ...baseProduct, type: "SERVICE", stock: 0 } },
    { testId: "untracked-chip", product: { ...baseProduct, tracksStock: false, stock: 0 } },
  ])("paints the $testId neutral: a kind of product is not a status", ({ testId, product }) => {
    render(<ProductCard product={product} mode="inventory" />);

    const chip = screen.getByTestId(testId);
    expect(chip).toHaveClass("border-border", "text-muted-foreground");
    expect(chip.className).not.toMatch(COLOUR);
  });

  it("never cuts the SKU", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);

    const sku = screen.getByTestId("product-sku");
    expect(sku).not.toHaveClass("truncate");
    expect(sku).toHaveClass("[overflow-wrap:anywhere]");
  });

  it("marks a missing photo with a muted icon alone", () => {
    render(<ProductCard product={baseProduct} mode="inventory" />);

    const icon = screen.getByTestId("product-media").querySelector("svg") as SVGElement;
    expect(icon).toHaveClass("text-muted-foreground");
    expect((icon.parentElement as HTMLElement).className).not.toMatch(/(?:^|\s)(?:border|bg-|rounded)/);
  });
});

describe("ProductCard POS mode — S34 narrow tile", () => {
  it("writes normal units as quiet text", () => {
    render(<ProductCard product={baseProduct} mode="pos" />);

    const stock = screen.getByTestId("product-stock");
    expect(stock).toHaveClass("border-transparent", "px-0", "text-muted-foreground");
    expect(stock.className).not.toMatch(/(?:success|warning|danger)|(?:^|\s)bg-/);
  });

  it.each([
    { label: "low", stock: 3, tone: "text-warning-text" },
    { label: "depleted", stock: 0, tone: "text-danger-text" },
  ])("keeps the colour of $label stock", ({ stock, tone }) => {
    render(<ProductCard product={{ ...baseProduct, stock, isLowStock: true }} mode="pos" />);

    expect(screen.getByTestId("product-stock")).toHaveClass(tone, "px-2");
  });

  it("holds the marks inside their chips and short of the favorite button", () => {
    render(
      <ProductCard
        product={{ ...promoProduct, stock: 3, isLowStock: true }}
        mode="pos"
        onToggleFavorite={vi.fn()}
      />,
    );

    const status = screen.getByTestId("stock-alert-icon");
    // 0.375rem of inset plus the chips stops where the 44px button (and its 0.375rem) starts.
    expect(status.parentElement).toHaveClass("left-1.5", "max-w-[calc(100%-3.5rem)]");
    for (const chip of [status, screen.getByText(/Oferta -/)]) {
      // A label wider than the tile wraps inside the chip instead of running out of it.
      expect(chip).toHaveClass("max-w-full", "whitespace-normal", "px-1.5", "sm:text-xs");
      expect(chip).not.toHaveClass("whitespace-nowrap", "sm:text-[13px]");
    }
  });

  it("leaves the inventory chips as they were", () => {
    render(<ProductCard product={{ ...promoProduct, stock: 3, isLowStock: true }} mode="inventory" />);

    const status = screen.getByTestId("stock-alert-icon");
    expect(status.parentElement).toHaveClass("left-2", "max-w-[calc(100%-3.75rem)]");
    for (const chip of [status, screen.getByText(/Oferta -/)]) {
      expect(chip).toHaveClass("whitespace-nowrap", "px-2", "sm:text-[13px]");
    }
  });
});

// /pos draws this same component and S24 is inventory-only, so these pin its whole markup.
describe("ProductCard — POS markup is pinned", () => {
  const posMarkup = (product: CardProduct) =>
    render(
      <ProductCard product={product} mode="pos" onClick={vi.fn()} onToggleFavorite={vi.fn()} />,
    ).container.innerHTML.replace(/></g, ">\n<");

  it("pins a normal product", () => {
    expect(posMarkup(baseProduct)).toMatchInlineSnapshot(`
      "<div class="group relative isolate flex w-full max-w-[22rem] aspect-[4/5] max-h-[22rem] min-w-0 flex-col overflow-hidden rounded-2xl border border-border/60 bg-muted shadow-2xs transition-colors duration-150 hover:border-primary/40 min-h-[15.5rem] max-sm:min-h-[7rem] max-sm:max-h-none max-sm:aspect-auto max-sm:max-w-none max-sm:rounded-xl max-sm:bg-card">
      <div data-testid="product-media" class="absolute inset-0 overflow-hidden rounded-[inherit] bg-muted max-sm:hidden">
      <div class="absolute inset-0 rounded-[inherit] bg-muted" aria-hidden="true">
      </div>
      <div class="absolute inset-x-0 top-0 bottom-[8.25rem] flex items-center justify-center">
      <div class="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-card/60">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-package h-5 w-5 stroke-[1.5] text-muted-foreground" aria-hidden="true">
      <path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z">
      </path>
      <path d="M12 22V12">
      </path>
      <polyline points="3.29 7 12 12 20.71 7">
      </polyline>
      <path d="m7.5 4.27 9 5.15">
      </path>
      </svg>
      </div>
      </div>
      </div>
      <button type="button" aria-label="Agregar al carrito: Camisa de lino natural" aria-disabled="false" class="absolute inset-0 z-10 rounded-[inherit] transition-colors duration-150 active:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40">
      </button>
      <div class="absolute right-1.5 top-1.5 z-20 flex flex-col items-center max-sm:top-auto max-sm:bottom-1.5 max-sm:right-1">
      <button type="button" title="Agregar a favoritos" aria-label="Agregar a favoritos" class="group/rail flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-40">
      <span class="flex h-7 w-7 items-center justify-center rounded-full border border-border bg-card/90 text-muted-foreground transition-colors max-sm:h-6 max-sm:w-6 group-hover/rail:text-foreground">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-star h-3.5 w-3.5 max-sm:h-3 max-sm:w-3" aria-hidden="true">
      <path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z">
      </path>
      </svg>
      </span>
      </button>
      </div>
      <div data-testid="product-sheet" class="relative mt-auto flex w-full min-w-0 flex-col border-t border-border bg-card px-3 text-foreground pb-3 pt-3 max-sm:px-2 max-sm:pb-1.5 max-sm:pt-1.5 max-sm:mt-0 max-sm:h-full max-sm:justify-between max-sm:border-t-0">
      <h3 class="line-clamp-2 min-h-[2.25rem] min-w-0 break-words text-sm font-semibold leading-snug text-foreground sm:text-[15px] max-sm:min-h-0 max-sm:text-[13px]">Camisa de lino natural</h3>
      <div class="mt-1 flex min-w-0 items-center justify-between gap-2 max-sm:mt-0.5 max-sm:flex-wrap flex-wrap gap-y-0.5">
      <span data-testid="product-sku" class="min-w-0 [overflow-wrap:anywhere] id-text text-xs text-muted-foreground max-sm:hidden">SKU-0001</span>
      <span data-testid="product-stock" class="ml-auto shrink-0 whitespace-nowrap rounded-md border py-0.5 text-xs font-medium leading-none tabular-nums max-sm:ml-0 border-transparent px-0 text-muted-foreground">20 uds.</span>
      </div>
      <div data-testid="product-price-panel" class="min-w-0 mt-2 max-sm:mt-1">
      <span data-testid="product-category" class="block w-fit max-w-full truncate rounded-md border border-primary/40 bg-primary/15 px-2 py-1 text-xs font-semibold leading-none text-primary-text max-sm:hidden">Ropa</span>
      <div data-testid="product-price-row" class="mt-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 max-sm:mt-0 max-sm:min-h-11 max-sm:items-center max-sm:pr-8">
      <span class="whitespace-nowrap text-xl font-semibold leading-none tabular-nums tracking-tight text-foreground max-sm:text-[13px]">$&nbsp;45.000</span>
      </div>
      </div>
      </div>
      </div>"
    `);
  });

  it("pins a low stock product", () => {
    expect(posMarkup({ ...baseProduct, stock: 3, isLowStock: true })).toMatchInlineSnapshot(`
      "<div class="group relative isolate flex w-full max-w-[22rem] aspect-[4/5] max-h-[22rem] min-w-0 flex-col overflow-hidden rounded-2xl border border-border/60 bg-muted shadow-2xs transition-colors duration-150 hover:border-primary/40 min-h-[15.5rem] max-sm:min-h-[7rem] max-sm:max-h-none max-sm:aspect-auto max-sm:max-w-none max-sm:rounded-xl max-sm:bg-card">
      <div data-testid="product-media" class="absolute inset-0 overflow-hidden rounded-[inherit] bg-muted max-sm:hidden">
      <div class="absolute inset-0 rounded-[inherit] bg-muted" aria-hidden="true">
      </div>
      <div class="absolute inset-x-0 top-0 bottom-[8.25rem] flex items-center justify-center">
      <div class="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-card/60">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-package h-5 w-5 stroke-[1.5] text-muted-foreground" aria-hidden="true">
      <path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z">
      </path>
      <path d="M12 22V12">
      </path>
      <polyline points="3.29 7 12 12 20.71 7">
      </polyline>
      <path d="m7.5 4.27 9 5.15">
      </path>
      </svg>
      </div>
      </div>
      </div>
      <button type="button" aria-label="Agregar al carrito: Camisa de lino natural" aria-disabled="false" class="absolute inset-0 z-10 rounded-[inherit] transition-colors duration-150 active:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40">
      </button>
      <div class="pointer-events-none absolute top-2 z-20 flex flex-col items-start gap-1 left-1.5 max-w-[calc(100%-3.5rem)] max-sm:hidden">
      <span data-testid="stock-alert-icon" class="inline-flex max-w-full items-center gap-1 rounded-md border py-1 text-xs font-medium border-warning/30 bg-card/90 text-warning-text whitespace-normal px-1.5 leading-tight sm:text-xs">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-triangle-alert h-2.5 w-2.5 shrink-0" aria-hidden="true">
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3">
      </path>
      <path d="M12 9v4">
      </path>
      <path d="M12 17h.01">
      </path>
      </svg>Stock bajo</span>
      </div>
      <div class="absolute right-1.5 top-1.5 z-20 flex flex-col items-center max-sm:top-auto max-sm:bottom-1.5 max-sm:right-1">
      <button type="button" title="Agregar a favoritos" aria-label="Agregar a favoritos" class="group/rail flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-40">
      <span class="flex h-7 w-7 items-center justify-center rounded-full border border-border bg-card/90 text-muted-foreground transition-colors max-sm:h-6 max-sm:w-6 group-hover/rail:text-foreground">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-star h-3.5 w-3.5 max-sm:h-3 max-sm:w-3" aria-hidden="true">
      <path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z">
      </path>
      </svg>
      </span>
      </button>
      </div>
      <div data-testid="product-sheet" class="relative mt-auto flex w-full min-w-0 flex-col border-t border-border bg-card px-3 text-foreground pb-3 pt-3 max-sm:px-2 max-sm:pb-1.5 max-sm:pt-1.5 max-sm:mt-0 max-sm:h-full max-sm:justify-between max-sm:border-t-0">
      <h3 class="line-clamp-2 min-h-[2.25rem] min-w-0 break-words text-sm font-semibold leading-snug text-foreground sm:text-[15px] max-sm:min-h-0 max-sm:text-[13px]">Camisa de lino natural</h3>
      <div class="mt-1 flex min-w-0 items-center justify-between gap-2 max-sm:mt-0.5 max-sm:flex-wrap flex-wrap gap-y-0.5">
      <span data-testid="product-sku" class="min-w-0 [overflow-wrap:anywhere] id-text text-xs text-muted-foreground max-sm:hidden">SKU-0001</span>
      <span data-testid="product-stock" class="ml-auto shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium leading-none tabular-nums max-sm:ml-0 border-warning/35 bg-warning/15 text-warning-text">3 uds.</span>
      </div>
      <div data-testid="product-price-panel" class="min-w-0 mt-2 max-sm:mt-1">
      <span data-testid="product-category" class="block w-fit max-w-full truncate rounded-md border border-primary/40 bg-primary/15 px-2 py-1 text-xs font-semibold leading-none text-primary-text max-sm:hidden">Ropa</span>
      <div data-testid="product-price-row" class="mt-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 max-sm:mt-0 max-sm:min-h-11 max-sm:items-center max-sm:pr-8">
      <span class="whitespace-nowrap text-xl font-semibold leading-none tabular-nums tracking-tight text-foreground max-sm:text-[13px]">$&nbsp;45.000</span>
      </div>
      </div>
      </div>
      </div>"
    `);
  });

  it("pins a service", () => {
    expect(posMarkup({ ...baseProduct, type: "SERVICE", stock: 0 })).toMatchInlineSnapshot(`
      "<div class="group relative isolate flex w-full max-w-[22rem] aspect-[4/5] max-h-[22rem] min-w-0 flex-col overflow-hidden rounded-2xl border border-border/60 bg-muted shadow-2xs transition-colors duration-150 hover:border-primary/40 min-h-[15.5rem] max-sm:min-h-[7rem] max-sm:max-h-none max-sm:aspect-auto max-sm:max-w-none max-sm:rounded-xl max-sm:bg-card">
      <div data-testid="product-media" class="absolute inset-0 overflow-hidden rounded-[inherit] bg-muted max-sm:hidden">
      <div class="absolute inset-0 rounded-[inherit] bg-muted" aria-hidden="true">
      </div>
      <div class="absolute inset-x-0 top-0 bottom-[8.25rem] flex items-center justify-center">
      <div class="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-card/60">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-package h-5 w-5 stroke-[1.5] text-muted-foreground" aria-hidden="true">
      <path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z">
      </path>
      <path d="M12 22V12">
      </path>
      <polyline points="3.29 7 12 12 20.71 7">
      </polyline>
      <path d="m7.5 4.27 9 5.15">
      </path>
      </svg>
      </div>
      </div>
      </div>
      <button type="button" aria-label="Agregar al carrito: Camisa de lino natural" aria-disabled="false" class="absolute inset-0 z-10 rounded-[inherit] transition-colors duration-150 active:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40">
      </button>
      <div class="pointer-events-none absolute top-2 z-20 flex flex-col items-start gap-1 left-1.5 max-w-[calc(100%-3.5rem)] max-sm:hidden">
      <span data-testid="service-chip" class="inline-flex max-w-full items-center gap-1 rounded-md border py-1 text-xs font-medium border-info/30 bg-card/90 text-info-text whitespace-normal px-1.5 leading-tight sm:text-xs">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-wrench h-2.5 w-2.5 shrink-0" aria-hidden="true">
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z">
      </path>
      </svg>Servicio</span>
      </div>
      <div class="absolute right-1.5 top-1.5 z-20 flex flex-col items-center max-sm:top-auto max-sm:bottom-1.5 max-sm:right-1">
      <button type="button" title="Agregar a favoritos" aria-label="Agregar a favoritos" class="group/rail flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-40">
      <span class="flex h-7 w-7 items-center justify-center rounded-full border border-border bg-card/90 text-muted-foreground transition-colors max-sm:h-6 max-sm:w-6 group-hover/rail:text-foreground">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-star h-3.5 w-3.5 max-sm:h-3 max-sm:w-3" aria-hidden="true">
      <path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z">
      </path>
      </svg>
      </span>
      </button>
      </div>
      <div data-testid="product-sheet" class="relative mt-auto flex w-full min-w-0 flex-col border-t border-border bg-card px-3 text-foreground pb-3 pt-3 max-sm:px-2 max-sm:pb-1.5 max-sm:pt-1.5 max-sm:mt-0 max-sm:h-full max-sm:justify-between max-sm:border-t-0">
      <h3 class="line-clamp-2 min-h-[2.25rem] min-w-0 break-words text-sm font-semibold leading-snug text-foreground sm:text-[15px] max-sm:min-h-0 max-sm:text-[13px]">Camisa de lino natural</h3>
      <div class="mt-1 flex min-w-0 items-center justify-between gap-2 max-sm:mt-0.5 max-sm:flex-wrap flex-wrap gap-y-0.5">
      <span data-testid="product-sku" class="min-w-0 [overflow-wrap:anywhere] id-text text-xs text-muted-foreground max-sm:hidden">SKU-0001</span>
      </div>
      <div data-testid="product-price-panel" class="min-w-0 mt-2 max-sm:mt-1">
      <span data-testid="product-category" class="block w-fit max-w-full truncate rounded-md border border-primary/40 bg-primary/15 px-2 py-1 text-xs font-semibold leading-none text-primary-text max-sm:hidden">Ropa</span>
      <div data-testid="product-price-row" class="mt-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 max-sm:mt-0 max-sm:min-h-11 max-sm:items-center max-sm:pr-8">
      <span class="whitespace-nowrap text-xl font-semibold leading-none tabular-nums tracking-tight text-foreground max-sm:text-[13px]">$&nbsp;45.000</span>
      </div>
      </div>
      </div>
      </div>"
    `);
  });

  it("pins an offer product", () => {
    expect(posMarkup(promoProduct)).toMatchInlineSnapshot(`
      "<div class="group relative isolate flex w-full max-w-[22rem] aspect-[4/5] max-h-[22rem] min-w-0 flex-col overflow-hidden rounded-2xl border border-border/60 bg-muted shadow-2xs transition-colors duration-150 hover:border-primary/40 min-h-[15.5rem] max-sm:min-h-[7rem] max-sm:max-h-none max-sm:aspect-auto max-sm:max-w-none max-sm:rounded-xl max-sm:bg-card">
      <div data-testid="product-media" class="absolute inset-0 overflow-hidden rounded-[inherit] bg-muted max-sm:hidden">
      <div class="absolute inset-0 rounded-[inherit] bg-muted" aria-hidden="true">
      </div>
      <div class="absolute inset-x-0 top-0 bottom-[8.25rem] flex items-center justify-center">
      <div class="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-card/60">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-package h-5 w-5 stroke-[1.5] text-muted-foreground" aria-hidden="true">
      <path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z">
      </path>
      <path d="M12 22V12">
      </path>
      <polyline points="3.29 7 12 12 20.71 7">
      </polyline>
      <path d="m7.5 4.27 9 5.15">
      </path>
      </svg>
      </div>
      </div>
      </div>
      <button type="button" aria-label="Agregar al carrito: Camisa de lino natural" aria-disabled="false" class="absolute inset-0 z-10 rounded-[inherit] transition-colors duration-150 active:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40">
      </button>
      <div class="pointer-events-none absolute top-2 z-20 flex flex-col items-start gap-1 left-1.5 max-w-[calc(100%-3.5rem)] max-sm:hidden">
      <span class="inline-flex max-w-full items-center rounded-md border border-danger/30 bg-card/90 py-1 text-xs font-medium tabular-nums text-danger-text whitespace-normal px-1.5 leading-tight sm:text-xs">Oferta -20%</span>
      </div>
      <div class="absolute right-1.5 top-1.5 z-20 flex flex-col items-center max-sm:top-auto max-sm:bottom-1.5 max-sm:right-1">
      <button type="button" title="Agregar a favoritos" aria-label="Agregar a favoritos" class="group/rail flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-40">
      <span class="flex h-7 w-7 items-center justify-center rounded-full border border-border bg-card/90 text-muted-foreground transition-colors max-sm:h-6 max-sm:w-6 group-hover/rail:text-foreground">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-star h-3.5 w-3.5 max-sm:h-3 max-sm:w-3" aria-hidden="true">
      <path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z">
      </path>
      </svg>
      </span>
      </button>
      </div>
      <div data-testid="product-sheet" class="relative mt-auto flex w-full min-w-0 flex-col border-t border-border bg-card px-3 text-foreground pb-3 pt-3 max-sm:px-2 max-sm:pb-1.5 max-sm:pt-1.5 max-sm:mt-0 max-sm:h-full max-sm:justify-between max-sm:border-t-0">
      <h3 class="line-clamp-2 min-h-[2.25rem] min-w-0 break-words text-sm font-semibold leading-snug text-foreground sm:text-[15px] max-sm:min-h-0 max-sm:text-[13px]">Camisa de lino natural</h3>
      <div class="mt-1 flex min-w-0 items-center justify-between gap-2 max-sm:mt-0.5 max-sm:flex-wrap flex-wrap gap-y-0.5">
      <span data-testid="product-sku" class="min-w-0 [overflow-wrap:anywhere] id-text text-xs text-muted-foreground max-sm:hidden">SKU-0001</span>
      <span data-testid="product-stock" class="ml-auto shrink-0 whitespace-nowrap rounded-md border py-0.5 text-xs font-medium leading-none tabular-nums max-sm:ml-0 border-transparent px-0 text-muted-foreground">20 uds.</span>
      <span data-testid="offer-compact" class="ml-auto hidden shrink-0 items-center rounded-md border border-danger/30 bg-danger/10 px-1.5 py-0.5 text-xs font-semibold leading-none tabular-nums text-danger-text max-sm:inline-flex">-20%</span>
      </div>
      <div data-testid="product-price-panel" class="min-w-0 mt-2 max-sm:mt-1">
      <span data-testid="product-category" class="block w-fit max-w-full truncate rounded-md border border-primary/40 bg-primary/15 px-2 py-1 text-xs font-semibold leading-none text-primary-text max-sm:hidden">Ropa</span>
      <div data-testid="product-price-row" class="mt-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 max-sm:mt-0 max-sm:min-h-11 max-sm:items-center max-sm:pr-8">
      <span data-testid="offer-effective-price" class="whitespace-nowrap text-xl font-semibold leading-none tabular-nums tracking-tight text-foreground max-sm:text-[13px]">$&nbsp;8.000</span>
      <s data-testid="offer-list-price" class="whitespace-nowrap text-[13px] tabular-nums text-muted-foreground line-through">$&nbsp;10.000</s>
      </div>
      </div>
      </div>
      </div>"
    `);
  });
});
