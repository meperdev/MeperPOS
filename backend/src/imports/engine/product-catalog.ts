import type { PrismaService } from '../../prisma/prisma.service';
import type { StoredProduct } from '../../products/products.service';
import {
  isOperationalSite,
  siteLimitForPlan,
} from '../../locations/authorized-site';
import { normalizeLookupKey } from '../helpers/row-validator';

/** A stored product with what matching and the before/after need. */
export type CatalogProduct = StoredProduct & {
  sku: string;
  category: { name: string } | null;
  locationStocks: Array<{
    locationId: string;
    stock: number;
    reservedStock: number;
  }>;
};

/** A site the importing administrator may move stock at. */
export interface ImportSite {
  id: string;
  name: string;
  isDefault: boolean;
}

export type ProductMatch =
  | { product: CatalogProduct; by: 'sku' | 'barcode' }
  | { conflict: string; field: 'sku' | 'barcode' };

const listSkus = (products: CatalogProduct[]) =>
  products.map((product) => `«${product.sku}»`).join(', ');

function append(
  index: Map<string, CatalogProduct[]>,
  key: string,
  product: CatalogProduct,
) {
  const products = index.get(key);
  if (products) products.push(product);
  else index.set(key, [product]);
}

/** The organization's products, read once per sheet, and how a row finds one. */
export class ProductCatalog {
  private readonly bySku = new Map<string, CatalogProduct>();
  private readonly byCaselessSku = new Map<string, CatalogProduct[]>();
  /** Also without accents: alike, but another code. */
  private readonly byFoldedSku = new Map<string, CatalogProduct[]>();
  private readonly byBarcode = new Map<string, CatalogProduct>();
  private readonly names = new Set<string>();
  /** SKUs no generated number may take: stored ones and the file's own. */
  private readonly takenSkus = new Set<string>();
  readonly ids: ReadonlySet<string>;

  constructor(products: CatalogProduct[]) {
    this.ids = new Set(products.map((product) => product.id));
    for (const product of products) {
      const folded = normalizeLookupKey(product.sku);
      this.bySku.set(product.sku, product);
      append(this.byCaselessSku, product.sku.toLowerCase(), product);
      append(this.byFoldedSku, folded, product);
      if (product.barcode) this.byBarcode.set(product.barcode, product);
      this.names.add(normalizeLookupKey(product.name));
      this.takenSkus.add(folded);
    }
  }

  reserveSku(sku: string): void {
    this.takenSkus.add(normalizeLookupKey(sku));
  }

  isSkuTaken(sku: string): boolean {
    return this.takenSkus.has(normalizeLookupKey(sku));
  }

  hasName(name: string): boolean {
    return this.names.has(normalizeLookupKey(name));
  }

  /**
   * By the written SKU first (exact, else ignoring case when only one product
   * fits), then by barcode. Never a guess: codes that point at two products,
   * or a SKU alike only without accents, are a conflict. `undefined` is a
   * product that does not exist.
   */
  match(sku: string, barcode: string): ProductMatch | undefined {
    let found = sku ? this.bySku.get(sku) : undefined;
    if (sku && !found) {
      const caseless = this.byCaselessSku.get(sku.toLowerCase()) ?? [];
      if (caseless.length > 1) {
        return {
          conflict: `Hay varios productos cuyo SKU solo cambia en mayúsculas: ${listSkus(caseless)}. Escribe el SKU exactamente.`,
          field: 'sku',
        };
      }
      found = caseless[0];
      const alike = this.byFoldedSku.get(normalizeLookupKey(sku));
      if (!found && alike) {
        return {
          conflict: `El SKU ${sku} no existe, pero se parece a ${listSkus(alike)}: las tildes y la ñ lo hacen otro código. Escribe el SKU exactamente.`,
          field: 'sku',
        };
      }
    }

    const holder = barcode ? this.byBarcode.get(barcode) : undefined;
    if (found) {
      return holder && holder !== found
        ? {
            conflict: `El SKU es de «${found.name}» y el código de barras es de «${holder.name}» (SKU ${holder.sku}).`,
            field: 'barcode',
          }
        : { product: found, by: 'sku' };
    }
    if (!holder) return undefined;
    return sku
      ? {
          conflict: `El código de barras es de «${holder.name}», que tiene el SKU ${holder.sku} y no ${sku}.`,
          field: 'sku',
        }
      : { product: holder, by: 'barcode' };
  }
}

export async function loadProductCatalog(
  prisma: PrismaService,
  organizationId: string,
): Promise<ProductCatalog> {
  // The balances and the categories are read apart, by organization: asked for
  // as relations, Prisma names every product in one condition, and PostgreSQL
  // refuses it from a few thousand on.
  const [products, balances, categories] = await Promise.all([
    prisma.product.findMany({
      where: { organizationId },
      select: {
        id: true,
        sku: true,
        barcode: true,
        name: true,
        description: true,
        costPrice: true,
        salePrice: true,
        taxable: true,
        taxRate: true,
        taxCode: true,
        minStock: true,
        categoryId: true,
        type: true,
        tracksStock: true,
        active: true,
        stock: true,
        reservedStock: true,
        promotionType: true,
        promotionValue: true,
      },
    }),
    prisma.productStock.findMany({
      where: { organizationId },
      select: {
        productId: true,
        locationId: true,
        stock: true,
        reservedStock: true,
      },
    }),
    prisma.category.findMany({
      where: { organizationId },
      select: { id: true, name: true },
    }),
  ]);

  const categoryById = new Map(categories.map((item) => [item.id, item]));
  const stocksByProduct = new Map<string, CatalogProduct['locationStocks']>();
  for (const { productId, ...balance } of balances) {
    const stocks = stocksByProduct.get(productId);
    if (stocks) stocks.push(balance);
    else stocksByProduct.set(productId, [balance]);
  }
  return new ProductCatalog(
    products.map((product) => ({
      ...product,
      category: categoryById.get(product.categoryId) ?? null,
      locationStocks: stocksByProduct.get(product.id) ?? [],
    })),
  );
}

/** The operational sites of the organization, the default one first. */
export async function loadWritableSites(
  prisma: PrismaService,
  organizationId: string,
): Promise<ImportSite[]> {
  const [organization, locations] = await Promise.all([
    prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { plan: true },
    }),
    prisma.location.findMany({
      where: { organizationId },
      select: { id: true, name: true, isDefault: true, active: true },
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    }),
  ]);
  const activeCount = locations.filter((location) => location.active).length;
  const limit = siteLimitForPlan(organization.plan);
  return locations
    .filter((location) => isOperationalSite(location, activeCount, limit))
    .map(({ id, name, isDefault }) => ({ id, name, isDefault }));
}
