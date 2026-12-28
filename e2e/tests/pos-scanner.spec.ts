import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures/test";
import { SEED, cop } from "../fixtures/seed";

const { coffee } = SEED;

/**
 * A keyboard-wedge reader: real key events every 5 ms, then Enter.
 *
 * Sent without waiting for the page, as the hardware does. `keyboard.type`
 * waits until each key is handled, so the render of a cart quantity or a
 * payment amount would stretch the burst into something no reader produces.
 */
async function scan(page: Page, code: string) {
  const device = await page.context().newCDPSession(page);
  const sent: Promise<unknown>[] = [];
  for (const key of [...code, "Enter"]) {
    const isEnter = key === "Enter";
    const event = {
      key,
      ...(isEnter ? { code: "Enter", windowsVirtualKeyCode: 13 } : {}),
    };
    sent.push(
      device.send("Input.dispatchKeyEvent", { type: "keyDown", text: isEnter ? "\r" : key, ...event }),
      device.send("Input.dispatchKeyEvent", { type: "keyUp", ...event }),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await Promise.all(sent);
  await device.detach();
}

test.describe("POS barcode reader", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/pos");
    await expect(page.getByTestId("pos-page-root")).toBeVisible();
    await page.getByRole("button", { name: `Agregar al carrito: ${coffee.name}` }).click();
    await expect(page.getByTestId("pos-cart-total")).toHaveText(cop(coffee.salePrice));
  });

  test("adds one unit when the focus is on the cart quantity", async ({ page }) => {
    const quantity = page.getByRole("textbox", { name: "Cantidad" });
    await quantity.click();

    await scan(page, coffee.sku);

    // One more unit, never the whole stock typed into the field.
    await expect(quantity).toHaveValue("2");
    await expect(page.getByTestId("pos-cart-total")).toHaveText(cop(coffee.salePrice * 2));
  });

  test("changes nothing while the payment dialog is open", async ({ page }) => {
    await page.getByRole("button", { name: "Finalizar venta" }).click();
    const payment = page.getByRole("dialog", { name: "Confirmar pago" });
    const cash = payment.getByRole("textbox", { name: "Importe en Efectivo" });
    await cash.click();
    const before = await cash.inputValue();

    await scan(page, coffee.sku);

    await expect(page.getByText(`No se agregó el código ${coffee.sku}`)).toBeVisible();
    await expect(cash).toHaveValue(before);
    await expect(payment).toBeVisible();
    await payment.getByRole("button", { name: "Volver" }).click();
    await expect(page.getByRole("textbox", { name: "Cantidad" })).toHaveValue("1");
    await expect(page.getByTestId("pos-cart-total")).toHaveText(cop(coffee.salePrice));
  });

  test("closes the receipt and starts the next cart", async ({ page }) => {
    await page.getByRole("button", { name: "Finalizar venta" }).click();
    const payment = page.getByRole("dialog", { name: "Confirmar pago" });
    await payment.getByRole("button", { name: /Completar con efectivo/ }).click();
    await payment.getByRole("button", { name: "Confirmar pago" }).click();
    const receipt = page.getByRole("dialog", { name: "Venta registrada" });
    await expect(receipt).toBeVisible();

    await scan(page, coffee.sku);

    await expect(receipt).toBeHidden();
    await expect(page.getByRole("textbox", { name: "Cantidad" })).toHaveValue("1");
    await expect(page.getByTestId("pos-cart-total")).toHaveText(cop(coffee.salePrice));
  });
});

// Outside the block above: its setup adds the first line with the mouse.
test("POS barcode reader: a cash sale with the keyboard only", async ({ page }) => {
  await page.goto("/pos");
  await expect(page.getByTestId("pos-page-root")).toBeVisible();
  const total = page.getByTestId("pos-cart-total");

  await scan(page, coffee.sku);
  await expect(total).toHaveText(cop(coffee.salePrice));

  await page.keyboard.press("F2");
  const payment = page.getByRole("dialog", { name: "Confirmar pago" });
  // The dialog opens on the cash amount, so the cashier just types it.
  await expect(payment.getByRole("textbox", { name: "Importe en Efectivo" })).toBeFocused();
  await page.keyboard.type(String(coffee.salePrice));
  await expect(payment.getByRole("button", { name: "Confirmar pago" })).toBeEnabled();
  await page.keyboard.press("F9");
  const receipt = page.getByRole("dialog", { name: "Venta registrada" });
  await expect(receipt).toBeVisible();

  await scan(page, coffee.sku);

  await expect(receipt).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Cantidad" })).toHaveValue("1");
  await expect(total).toHaveText(cop(coffee.salePrice));
});
