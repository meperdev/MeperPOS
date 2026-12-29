import type { PrismaService } from '../../prisma/prisma.service';
import type { StoredProduct } from '../../products/products.service';
import {
  isOperationalSite,
  siteLimitForPlan,
} from '../../locations/authorized-site';
import {
  ProductCodeIndex,
  type CodeMatch,
} from '../../products/product-code-index';
import { normalizeLookupKey } from '../helpers/row-validator';

/** A stored product with what matching and the before/after need. */
export type CatalogProduct = StoredProduct & {
  sku: string;
  category: { name: string } | null;
  imageUrl?: string | null;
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

export type ProductMatch = CodeMatch<CatalogProduct>;

/** The organization's products, read once per sheet, and how a row finds one. */
export class ProductCatalog extends ProductCodeIndex<CatalogProduct> {
  private readonly names = new Set<string>();
  /** SKUs no generated number may take: stored ones and the file's own. */
  private readonly takenSkus = new Set<string>();
  readonly ids: ReadonlySet<string>;

  constructor(products: CatalogProduct[]) {
    super(products);
    this.ids = new Set(products.map((product) => product.id));
    for (const product of products) {
      this.names.add(normalizeLookupKey(product.name));
      this.takenSkus.add(normalizeLookupKey(product.sku));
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
        imageUrl: true,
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
