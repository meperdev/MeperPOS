import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ImportSheetErrors } from "./ImportSheetErrors";
import type { ImportSheetRowError } from "@/types";

function makeError(overrides: Partial<ImportSheetRowError> = {}): ImportSheetRowError {
  return {
    row: 5,
    sheetId: "clientes",
    code: "DUPLICATE_DOCUMENT",
    message: "Documento duplicado",
    field: "documentNumber",
    editableFields: ["documentNumber"],
    retried: false,
    retriedSuccess: false,
    correlationId: "request-123",
    ...overrides,
  };
}

describe("ImportSheetErrors", () => {
  it("does not render anything when there are no errors", () => {
    render(<ImportSheetErrors errors={[]} onRetry={vi.fn()} />);
    expect(screen.queryByText(/Fila/)).not.toBeInTheDocument();
  });

  it("groups errors by their originating sheet", () => {
    render(
      <ImportSheetErrors
        errors={[
          makeError({ sheetId: "clientes" }),
          makeError({ row: 9, sheetId: "productos", code: "INVALID_PRICE" }),
        ]}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText("Clientes")).toBeInTheDocument();
    expect(screen.getByText("Productos")).toBeInTheDocument();
    expect(screen.getByText("Fila 5")).toBeInTheDocument();
    expect(screen.getByText("Fila 9")).toBeInTheDocument();
  });

  it("shows the Spanish label for the error code and never the raw code", () => {
    render(
      <ImportSheetErrors
        errors={[
          makeError({ code: "DUPLICATE_DOCUMENT" }),
          makeError({ row: 9, sheetId: "productos", code: undefined, errorCode: "INVALID_PRICE", field: undefined, editableFields: [] }),
        ]}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText("Documento ya registrado")).toBeInTheDocument();
    expect(screen.getByText("Precio inválido")).toBeInTheDocument();
    expect(screen.queryByText("DUPLICATE_DOCUMENT")).not.toBeInTheDocument();
    expect(screen.queryByText("INVALID_PRICE")).not.toBeInTheDocument();
  });

  it("renders the error message and editable fields", () => {
    render(<ImportSheetErrors errors={[makeError()]} onRetry={vi.fn()} />);

    expect(screen.getByText("Documento duplicado")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Editar/i }));
    expect(screen.getByLabelText("N° documento")).toBeInTheDocument();
  });

  it("calls onRetry with the error and the edited corrected data", () => {
    const onRetry = vi.fn();
    render(<ImportSheetErrors errors={[makeError()]} onRetry={onRetry} />);

    fireEvent.click(screen.getByRole("button", { name: /Editar/i }));
    fireEvent.change(screen.getByLabelText("N° documento"), {
      target: { value: "2020202" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Reintentar fila/i }));

    expect(onRetry).toHaveBeenCalledOnce();
    const [error, correctedData] = onRetry.mock.calls[0] as [
      ImportSheetRowError,
      Record<string, unknown>,
    ];
    expect(error.row).toBe(5);
    expect(error.sheetId).toBe("clientes");
    expect(correctedData).toEqual({ documentNumber: "2020202" });
  });

  it("does not offer retry for a sanitized issue without a field", () => {
    render(
      <ImportSheetErrors
        errors={[makeError({ field: undefined, editableFields: [] })]}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: /Editar/i })).not.toBeInTheDocument();
  });

  it.each([
    ["MATCH_CONFLICT", "Códigos de productos distintos"],
    ["INACTIVE_PRODUCT", "Producto desactivado"],
    ["DUPLICATE_NAME", "Nombre ya registrado"],
    ["STOCK_BELOW_RESERVED", "Stock menor a lo reservado"],
    ["UNCONFIRMED", "Sin confirmar"],
  ])("labels %s", (code, label) => {
    render(<ImportSheetErrors errors={[makeError({ code })]} onRetry={vi.fn()} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it("offers no edit for a row that may already be saved", () => {
    render(
      <ImportSheetErrors
        errors={[makeError({ code: "UNCONFIRMED", field: undefined, editableFields: [] })]}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /Editar/i })).toBeNull();
  });

  const priceError = (overrides: Partial<ImportSheetRowError> = {}) =>
    makeError({
      row: 63,
      sheetId: "productos",
      code: "INVALID_PRICE",
      field: "salePrice",
      message: "No es un número claro. Escríbelo completo, por ejemplo 25000.",
      subject: "Producto con precio dudoso (X-1)",
      value: "25 mil",
      rowData: { name: "Producto con precio dudoso", sku: "X-1", salePrice: "25 mil", stock: "4" },
      editableFields: ["name", "sku", "salePrice", "stock"],
      ...overrides,
    });
  const edit = () => fireEvent.click(screen.getByRole("button", { name: "Editar" }));

  it("shows which record failed, what the cell said and what to write", () => {
    render(<ImportSheetErrors errors={[priceError()]} onRetry={vi.fn()} />);

    expect(screen.getByTestId("import-error-row-63")).toHaveTextContent(
      "Fila 63 · Producto con precio dudoso (X-1)",
    );
    expect(screen.getByText("Precio venta dice «25 mil»")).toBeInTheDocument();
    expect(screen.getByText(/Escríbelo completo, por ejemplo 25000\./)).toBeInTheDocument();
  });

  it("says that a cell is empty, and never shows a password", () => {
    render(
      <ImportSheetErrors
        errors={[
          priceError({ value: "" }),
          priceError({ row: 3, sheetId: "usuarios", field: "password", value: undefined }),
        ]}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText("Precio venta: la celda está vacía")).toBeInTheDocument();
    expect(screen.getByText("Contraseña: no se muestra por seguridad")).toBeInTheDocument();
  });

  it("edits the value of the file, selected, next to the rest of the row", () => {
    render(<ImportSheetErrors errors={[priceError()]} onRetry={vi.fn()} />);
    edit();

    const field = screen.getByLabelText<HTMLInputElement>("Precio venta");
    expect(field).toHaveValue("25 mil");
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 6]);
    expect(screen.getByText(/^Resto de la fila:/)).toHaveTextContent(
      "Resto de la fila: Nombre Producto con precio dudoso · SKU X-1 · Stock 4",
    );
  });

  it("opens a password empty and hidden", () => {
    render(
      <ImportSheetErrors
        errors={[
          priceError({
            sheetId: "usuarios",
            field: "password",
            value: undefined,
            rowData: { email: "a@x.co" },
          }),
        ]}
        onRetry={vi.fn()}
      />,
    );
    edit();

    expect(screen.getByLabelText("Contraseña")).toHaveValue("");
    expect(screen.getByLabelText("Contraseña")).toHaveAttribute("type", "password");
  });

  it("submits with Enter", async () => {
    const onRetry = vi.fn();
    render(<ImportSheetErrors errors={[priceError()]} onRetry={onRetry} />);
    edit();

    await userEvent.keyboard("25000{Enter}");

    expect(onRetry).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ row: 63 }), {
      salePrice: "25000",
    });
  });

  it("cancels with Escape and goes back to «Editar»", async () => {
    const onRetry = vi.fn();
    render(<ImportSheetErrors errors={[priceError()]} onRetry={onRetry} />);
    edit();

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByLabelText("Precio venta")).toBeNull();
    expect(screen.getByRole("button", { name: "Editar" })).toHaveFocus();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("opens only the row of the sheet that was asked for", () => {
    render(
      <ImportSheetErrors
        errors={[priceError(), priceError({ sheetId: "clientes", field: "name" })]}
        onRetry={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Editar" })[0]);

    expect(screen.getAllByRole("button", { name: /Reintentar fila/ })).toHaveLength(1);
  });

  it("closes a row once its retry worked", () => {
    const { rerender } = render(<ImportSheetErrors errors={[priceError()]} onRetry={vi.fn()} />);
    edit();

    rerender(
      <ImportSheetErrors
        errors={[
          priceError({ retried: true, retriedSuccess: true, message: "Fila corregida e importada correctamente" }),
        ]}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: /Editar|Reintentar fila/ })).toBeNull();
    expect(screen.queryByText(/dice «/)).toBeNull();
    expect(screen.getByText("Corregida")).toBeInTheDocument();
    expect(screen.queryByText("Precio inválido")).toBeNull();
  });
});
