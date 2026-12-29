import { normalizeLookupKey } from '../imports/helpers/row-validator';

/** What a product is found by. */
export interface CodedProduct {
  sku: string;
  barcode: string | null;
  name: string;
}

export type CodeMatch<T> =
  | { product: T; by: 'sku' | 'barcode' }
  | { conflict: string; field: 'sku' | 'barcode' };

const listSkus = (products: CodedProduct[]) =>
  products.map((product) => `«${product.sku}»`).join(', ');

function append<T>(index: Map<string, T[]>, key: string, product: T) {
  const products = index.get(key);
  if (products) products.push(product);
  else index.set(key, [product]);
}

/**
 * How a written code finds a product, one rule for the importer and the photos
 * matched by name.
 */
export class ProductCodeIndex<T extends CodedProduct> {
  private readonly bySku = new Map<string, T>();
  private readonly byCaselessSku = new Map<string, T[]>();
  /** Also without accents: alike, but another code. */
  private readonly byFoldedSku = new Map<string, T[]>();
  private readonly byBarcode = new Map<string, T>();

  constructor(products: T[]) {
    for (const product of products) {
      this.bySku.set(product.sku, product);
      append(this.byCaselessSku, product.sku.toLowerCase(), product);
      append(this.byFoldedSku, normalizeLookupKey(product.sku), product);
      if (product.barcode) this.byBarcode.set(product.barcode, product);
    }
  }

  /**
   * By the written SKU first (exact, else ignoring case when only one product
   * fits), then by barcode. Never a guess: codes that point at two products,
   * or a SKU alike only without accents, are a conflict. `undefined` is a
   * product that does not exist.
   */
  match(sku: string, barcode: string): CodeMatch<T> | undefined {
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
