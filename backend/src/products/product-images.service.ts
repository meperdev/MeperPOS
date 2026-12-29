import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  CloudinaryService,
  ImageUploadError,
} from '../cloudinary/cloudinary.service';
import { isImageContent, toPublicImageUrl } from '../cloudinary/image-source';
import { recordProtectedDiagnostic } from '../common/errors/protected-diagnostics';
import { PrismaService } from '../prisma/prisma.service';
import { ProductCodeIndex } from './product-code-index';

/** A photo for a product: its bytes, or the public address that holds it. */
export interface ProductImage {
  productId: string;
  source: Buffer | string;
}

export interface ImageResult {
  productId: string;
  status: 'saved' | 'skipped' | 'failed';
  imageUrl?: string;
  message?: string;
}

export type ImageMatch =
  | {
      name: string;
      product: { id: string; name: string; sku: string; hasImage: boolean };
    }
  | {
      name: string;
      reason: 'NOT_FOUND' | 'INACTIVE' | 'AMBIGUOUS';
      message: string;
    };

/** Who the photos are saved for. */
export interface ImageActor {
  userId: string;
  organizationId?: string;
}

const UPLOADS_AT_ONCE = 5;
const IMAGE_EXTENSION =
  /\.(jpe?g|jfif|png|gif|webp|avif|heic|heif|bmp|tiff?)$/i;

const NOT_CONFIGURED =
  'El almacenamiento de fotos no está configurado: no se pueden guardar fotos.';
const MISSING = 'El producto no existe.';
const INACTIVE = 'El producto está desactivado: su foto no se cambia.';

/**
 * Takes items off `queue`, `limit` at a time, until it is empty; what is added
 * while a worker lives is taken too.
 */
export async function drain<T>(
  queue: T[],
  limit: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
        await run(item);
      }
    }),
  );
}

/** The photos of many products at once: by name, and from their addresses. */
@Injectable()
export class ProductImagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  /** Which product each file name is for, or why none. */
  async match(
    names: string[],
    organizationId: string | undefined,
  ): Promise<ImageMatch[]> {
    this.assertConfigured();
    const products = await this.prisma.product.findMany({
      where: { organizationId: this.requireOrganization(organizationId) },
      select: {
        id: true,
        sku: true,
        barcode: true,
        name: true,
        active: true,
        imageUrl: true,
      },
    });
    const codes = new ProductCodeIndex(products);

    return names.map((name): ImageMatch => {
      const code = name.trim().replace(IMAGE_EXTENSION, '');
      let found = codes.match(code, '');
      if (!found) found = codes.match('', code);
      // A SKU that is also another product's barcode is no answer either.
      else if ('product' in found) found = codes.match(code, code);

      if (!found) {
        return {
          name,
          reason: 'NOT_FOUND',
          message: `No hay un producto con el SKU o código de barras «${code}».`,
        };
      }
      if ('conflict' in found) {
        return { name, reason: 'AMBIGUOUS', message: found.conflict };
      }
      const { id, sku, active, imageUrl } = found.product;
      return active
        ? {
            name,
            product: {
              id,
              name: found.product.name,
              sku,
              hasImage: !!imageUrl,
            },
          }
        : {
            name,
            reason: 'INACTIVE',
            message: `«${found.product.name}» está desactivado: su foto no se cambia.`,
          };
    });
  }

  /** One result per item, in order; one that fails does not stop the others. */
  async saveMany(
    items: ProductImage[],
    replace: boolean,
    actor: ImageActor,
  ): Promise<ImageResult[]> {
    this.assertConfigured();
    if (new Set(items.map((item) => item.productId)).size !== items.length) {
      throw new BadRequestException(
        'Un producto aparece dos veces en la misma carga.',
      );
    }
    const results = new Array<ImageResult>(items.length);
    await drain(
      items.map((item, index) => ({ item, index })),
      UPLOADS_AT_ONCE,
      async ({ item, index }) => {
        const { rateLimited, ...result } = await this.save(
          item,
          replace,
          actor,
        );
        results[index] = result;
      },
    );
    return results;
  }

  /**
   * Stores one photo as a new asset and points its product at it, so two
   * uploads at once never mix their bytes. Never throws for the photo itself;
   * `rateLimited` asks the caller to try again later.
   */
  async save(
    { productId, source }: ProductImage,
    replace: boolean,
    actor: ImageActor,
  ): Promise<ImageResult & { rateLimited?: true }> {
    const organizationId = this.requireOrganization(actor.organizationId);
    const failed = (message: string) =>
      ({ productId, status: 'failed', message }) as const;
    const skipped = {
      productId,
      status: 'skipped',
      message: 'El producto ya tiene foto.',
    } as const;

    if (typeof source !== 'string' && !isImageContent(source)) {
      return failed('El archivo no es una imagen jpg, png, webp o gif.');
    }
    if (typeof source === 'string' && !toPublicImageUrl(source)) {
      return failed(
        'La dirección de la foto no es válida: usa una dirección https:// pública.',
      );
    }
    if (!this.cloudinary.isConfigured()) return failed(NOT_CONFIGURED);

    try {
      const product = await this.prisma.product.findFirst({
        where: { id: productId, organizationId },
        select: { active: true, imageUrl: true },
      });
      if (!product) return failed(MISSING);
      if (!product.active) return failed(INACTIVE);
      if (!replace && product.imageUrl) return skipped;

      const folder = `products/${organizationId}/${productId}`;
      const publicId = `${folder}/${randomUUID()}`;
      const imageUrl = await this.cloudinary.storeImage(source, publicId);
      const taken = await this.point(
        productId,
        { imageUrl, publicId },
        replace,
        { ...actor, organizationId },
      );
      if (taken) {
        const old =
          taken.replaced && this.cloudinary.assetUnder(taken.replaced, folder);
        if (old) await this.discard(old, productId);
        return { productId, status: 'saved', imageUrl };
      }
      // It changed while the photo was uploading.
      await this.discard(publicId, productId);
      const still = await this.prisma.product.findFirst({
        where: { id: productId, organizationId, active: true },
        select: { id: true },
      });
      return still ? skipped : failed(INACTIVE);
    } catch (error) {
      recordProtectedDiagnostic(
        { boundary: 'product-image', productId },
        error,
      );
      const code =
        error instanceof ImageUploadError ? error.httpCode : undefined;
      if (code === 420 || code === 429) {
        return {
          ...failed(
            'Se alcanzó el límite del almacenamiento de fotos. Inténtalo más tarde.',
          ),
          rateLimited: true,
        };
      }
      return failed(
        typeof source === 'string'
          ? 'No se pudo copiar la foto desde la dirección: comprueba que sea pública y que apunte a una imagen jpg, png, webp o gif.'
          : 'No se pudo guardar la foto. Inténtalo de nuevo.',
      );
    }
  }

  /**
   * Writes the photo and nothing else of the product (never through `update`,
   * which erases an absent barcode), with the audit entry its edit leaves, and
   * answers the photo it replaced. `undefined` when the product is gone or, not
   * replacing, already has one.
   */
  private async point(
    productId: string,
    { imageUrl, publicId }: { imageUrl: string; publicId: string },
    replace: boolean,
    { userId, organizationId }: Required<ImageActor>,
  ): Promise<{ replaced: string | null } | undefined> {
    let written = false;
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Held until the commit, so the photo read is the one replaced. NO KEY
        // UPDATE, as in updateBatch: FOR UPDATE deadlocks with a sale.
        const [product] = await tx.$queryRaw<
          Array<{ imageUrl: string | null }>
        >`
          SELECT "imageUrl" FROM "Product"
          WHERE "id" = ${productId}
            AND "organizationId" = ${organizationId}
            AND "active"
          FOR NO KEY UPDATE`;
        if (!product || (!replace && product.imageUrl)) return undefined;
        await tx.product.update({
          where: { id: productId, organizationId },
          data: { imageUrl, version: { increment: 1 } },
        });
        await tx.auditLog.create({
          data: {
            userId,
            organizationId,
            action: 'PRODUCT_UPDATE',
            resource: 'Products',
            resourceId: productId,
            metadata: {
              summary: 'PRODUCT_UPDATE via import (imageUrl)',
              timestamp: new Date().toISOString(),
            },
          },
        });
        written = true;
        return { replaced: product.imageUrl };
      });
    } catch (error) {
      // A statement that failed was never committed. Once all of them ran, the
      // failure is the commit's (connection lost, expired transaction) and the
      // write may or may not have happened: neither photo is deleted.
      if (!written) await this.discard(publicId, productId);
      throw error;
    }
  }

  /** Deletes an asset no product points at; a failure is only logged. */
  private async discard(publicId: string, productId: string): Promise<void> {
    try {
      await this.cloudinary.deleteAsset(publicId);
    } catch (error) {
      recordProtectedDiagnostic(
        { boundary: 'product-image', productId },
        error,
      );
    }
  }

  private assertConfigured() {
    if (!this.cloudinary.isConfigured()) {
      throw new ServiceUnavailableException(NOT_CONFIGURED);
    }
  }

  private requireOrganization(organizationId: string | undefined): string {
    // Without it Prisma would drop the filter and answer every organization.
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }
    return organizationId;
  }
}
