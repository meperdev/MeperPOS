import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures/test";
import { SEED } from "../fixtures/seed";

/**
 * Sales the API must refuse, sent through the frontend's `/api` proxy with the
 * signed-in owner's session. `page.request` shares the browser's cookies but
 * adds no header of its own, so each test decides what the request carries.
 */

/** Opens the app and returns the Bearer header its own API calls carry. */
async function signedInHeaders(page: Page): Promise<{ authorization: string }> {
  const appRequest = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/api/sales" &&
      Boolean(request.headers().authorization),
  );
  await page.goto("/sales");
  return { authorization: (await appRequest).headers().authorization };
}

/** What a rejected sale must leave alone: the product's stock and the sales list. */
async function snapshot(page: Page, headers: { authorization: string }) {
  const [catalog, sales] = await Promise.all([
    page.request.get(`/api/products?search=${SEED.coffee.sku}&limit=1`, { headers }),
    page.request.get("/api/sales?limit=100", { headers }),
  ]);
  expect(catalog.status(), "product read status").toBe(200);
  expect(sales.status(), "sales read status").toBe(200);
  const products: { data: Array<{ id: string; sku: string; stock: number }> } = await catalog.json();
  const list: { data: Array<{ id: string }> } = await sales.json();
  const [product] = products.data;
  expect(product.sku).toBe(SEED.coffee.sku);
  return { productId: product.id, stock: product.stock, sales: list.data.map(({ id }) => id) };
}

const cashSale = (productId: string, quantity: number) => ({
  items: [{ productId, quantity }],
  payments: [{ method: "CASH", amount: SEED.coffee.salePrice }],
});

test("refuses a sale that carries only the session cookies", async ({ page, context, baseURL }) => {
  const headers = await signedInHeaders(page);
  const before = await snapshot(page, headers);
  const cookies = (await context.cookies(`${baseURL}/api/sales`)).map(({ name }) => name);
  expect(cookies).toEqual(expect.arrayContaining(["access_token", "csrf_token"]));

  // A valid sale, but with neither the Bearer header nor x-csrf-token: what a
  // third-party site could make the browser send.
  const response = await page.request.post("/api/sales", { data: cashSale(before.productId, 1) });

  expect(response.status()).toBe(403);
  expect(await response.json()).toMatchObject({ message: "CSRF token mismatch" });
  expect(await snapshot(page, headers)).toEqual(before);
});

test("refuses a sale with an invalid DTO", async ({ page }) => {
  const headers = await signedInHeaders(page);
  const before = await snapshot(page, headers);

  const response = await page.request.post("/api/sales", {
    headers,
    data: cashSale(before.productId, 0),
  });

  expect(response.status()).toBe(400);
  expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  expect(await snapshot(page, headers)).toEqual(before);
});
