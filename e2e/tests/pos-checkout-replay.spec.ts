import { test, expect } from "../fixtures/test";
import { SEED, cop } from "../fixtures/seed";

test("recovers a paid sale after its response is lost and its promotion changes", async ({ page }) => {
  const { coffee } = SEED;
  const attempts: Array<{
    requestKey: string;
    items: Array<{ productId: string; discountAmount: number }>;
    payments: Array<{ method: string; amount: number }>;
  }> = [];
  type Snapshot = { stock: number; price: number; sales: string[] };
  let firstSale: { id: string; saleNumber: number } | undefined;
  let firstStatus: number | undefined;
  let afterCommit: Snapshot | undefined;
  let afterRetry: Snapshot | undefined;
  let updatedPrice: number | undefined;
  let restorePromotion: (() => Promise<number>) | undefined;
  await page.route("**/api/sales", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const attempt = request.postDataJSON() as (typeof attempts)[number];
    attempts.push(attempt);
    const { productId } = attempt.items[0];
    const apiUrl = (path: string) => new URL(`/api${path}`, request.url()).href;
    // These probes use the authenticated, isolated browser request's context.
    // route.fetch forwards it without extracting or logging any session token.
    const products = () => route.fetch({ url: apiUrl(`/products?ids=${productId}&limit=1`), method: "GET" });
    const snapshot = async (): Promise<Snapshot> => {
      const [catalog, sales] = await Promise.all([
        products(), route.fetch({ url: apiUrl("/sales?limit=100"), method: "GET" }),
      ]);
      expect(catalog.status(), "product read status").toBe(200);
      expect(sales.status(), "sales read status").toBe(200);
      const productResult: { data: Array<{ stock: number; effectiveSalePrice: number | null; salePrice: number }> } = await catalog.json();
      const product = productResult.data[0];
      const saleResult: { data: Array<{ id: string }> } = await sales.json();
      return {
        stock: product.stock,
        price: Number(product.effectiveSalePrice ?? product.salePrice),
        sales: saleResult.data.map(({ id }) => id).sort(),
      };
    };
    const promotion = (promotionType: "FIXED_PRICE" | null, promotionValue: number | null) =>
      route.fetch({ url: apiUrl(`/products/${productId}`), method: "PUT", postData: { promotionType, promotionValue } });
    const response = await route.fetch();
    if (attempts.length === 1) {
      firstStatus = response.status();
      firstSale = await response.json();
      afterCommit = await snapshot();
      // Change the catalog after commit and before any retry; only the browser
      // misses the real successful reply.
      restorePromotion = async () => (await promotion(null, null)).status();
      expect((await promotion("FIXED_PRICE", 4000)).status()).toBe(200);
      updatedPrice = (await snapshot()).price;
      await route.abort("connectionreset");
      return;
    }
    afterRetry = await snapshot();
    await route.fulfill({ response });
  });

  await page.goto("/pos");
  await expect(page.getByTestId("pos-page-root")).toBeVisible();
  await page.getByPlaceholder("Escanear o buscar por nombre, SKU o código...").fill(coffee.sku);
  await page.getByRole("button", { name: `Agregar al carrito: ${coffee.name}` }).click();
  await page.getByRole("button", { name: `Descuento para ${coffee.name}` }).click();
  const discount = page.getByRole("dialog", { name: "Agregar descuento" });
  await discount.getByRole("button", { name: "%", exact: true }).click();
  await discount.getByLabel("Monto del descuento").fill("10");
  await discount.getByRole("button", { name: "Aplicar descuento" }).click();
  await expect(page.getByTestId("pos-cart-total")).toHaveText(cop(4500));
  await page.getByRole("button", { name: "Tarjeta", exact: true }).click();
  const checkOut = page.getByRole("button", { name: "Finalizar venta" });
  const payment = page.getByRole("dialog", { name: "Confirmar pago" });
  const confirm = payment.getByRole("button", { name: "Confirmar pago" });
  await checkOut.click();
  try {
    const lost = page.waitForEvent("requestfailed", (request) =>
      request.method() === "POST" && new URL(request.url()).pathname === "/api/sales",
    );
    await confirm.click();
    await lost;
    expect(firstStatus).toBe(201);
    expect(firstSale?.id).toBeTruthy();
    expect(attempts[0].requestKey).toBeTruthy();
    expect(attempts[0].items[0].discountAmount).toBe(500);
    expect(attempts[0].payments).toEqual([{ method: "CARD", amount: 4500 }]);
    await expect(confirm).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(payment).toBeHidden();

    expect(afterCommit?.sales).toContain(firstSale?.id);
    expect(afterCommit?.price).toBe(5000);
    expect(updatedPrice).toBe(4000);
    await checkOut.click();
    const receipt = page.getByRole("dialog", { name: "Venta registrada" });
    // Drive the broken path all the way to its second persisted sale instead of
    // failing merely because it asks for a new confirmation or changes the key.
    const repriced = page.getByTestId("pos-cart-total").filter({ hasText: cop(3600) });
    await expect(receipt.or(repriced).first()).toBeVisible();
    if (await repriced.isVisible()) {
      await checkOut.click();
      await confirm.click();
    }
    await expect(receipt).toBeVisible();

    expect.soft(afterRetry?.sales, "only the first sale is persisted").toEqual(afterCommit?.sales);
    expect.soft(afterRetry?.stock, "stock is not deducted a second time").toBe(afterCommit?.stock);
    expect.soft(attempts, "retry sends the original key, line discount and card amount").toEqual([
      attempts[0], attempts[0],
    ]);
    await expect(receipt.getByText(`Comprobante #${firstSale?.saleNumber}`, { exact: true })).toBeVisible();
  } finally {
    if (restorePromotion) expect(await restorePromotion()).toBe(200);
  }
});
