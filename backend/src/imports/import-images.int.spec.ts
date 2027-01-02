import { ConflictException, ValidationPipe } from '@nestjs/common';
import { OrgRole } from '@prisma/client';
import { v2 as cloudinary } from 'cloudinary';
import * as ExcelJS from 'exceljs';
import { MultiSheetImportService } from './multi-sheet-import.service';
import { TemplateService } from './template.service';
import { ProductsService } from '../products/products.service';
import { ProductImagesService } from '../products/product-images.service';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import {
  ConfirmImportDto,
  type ConfirmImportProductsDto,
} from './dto/import.dto';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';

const HEADERS = ['Nombre', 'SKU', 'Precio Venta', 'Stock', 'Imagen'];
const OLD = 'https://res.cloudinary.com/demo/image/upload/v1/old.jpg';
const photo = (name: string) => `https://fotos.example.com/${name}.jpg`;

describe('Import: the photo column', () => {
  let fixture: TwoOrgFixture;
  let prisma: TwoOrgFixture['prisma'];
  let products: ProductsService;
  let service: MultiSheetImportService;
  let actor: RequestUser;
  let orgId: string;
  let categoryId: string;
  let configured: boolean;
  /** Addresses Cloudinary was asked to copy. */
  let copied: string[];
  /** Runs before the fake Cloudinary answers; a truthy result is its error. */
  let onCopy: (address: string) => Promise<unknown>;

  const build = () => {
    const limits = new PlanLimitService(prisma as never);
    const config = {
      get: (name: string) =>
        name === 'LOCAL_UPLOAD_PATH' ? '/tmp' : configured ? 'x' : undefined,
    };
    products = new ProductsService(prisma as never, {} as never, limits);
    return new MultiSheetImportService(
      prisma as never,
      limits,
      products,
      {} as never,
      {} as never,
      {} as never,
      { isEnabled: jest.fn().mockResolvedValue(true) } as never,
      new ProductImagesService(
        prisma as never,
        new CloudinaryService(config as never),
      ),
    );
  };

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('import-images-int');
    prisma = fixture.prisma;
    orgId = fixture.orgAId;
    await prisma.organizationUser.create({
      data: {
        userId: fixture.userAId,
        organizationId: orgId,
        role: OrgRole.ADMIN,
        isPrimaryOwner: true,
      },
    });
    actor = {
      userId: fixture.userAId,
      organizationId: orgId,
      role: OrgRole.ADMIN,
      tokenVersion: 0,
      isSuperAdmin: false,
      email: 'a@example.com',
    };
  });

  async function empty() {
    const where = { organizationId: { in: [fixture.orgAId, fixture.orgBId] } };
    await prisma.inventoryMovement.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.product.deleteMany({ where });
    await prisma.category.deleteMany({ where });
  }

  beforeEach(async () => {
    await empty();
    categoryId = (
      await prisma.category.create({
        data: { name: 'Granos', organizationId: orgId },
      })
    ).id;
    configured = true;
    copied = [];
    onCopy = () => Promise.resolve(undefined);
    jest.spyOn(cloudinary.uploader, 'upload').mockImplementation(((
      address: string,
      options: { public_id: string },
      done: (error: unknown, result?: unknown) => void,
    ) => {
      copied.push(address);
      void onCopy(address).then((error) =>
        error
          ? done(error)
          : done(undefined, {
              secure_url: `https://res.cloudinary.com/demo/${options.public_id}.jpg`,
            }),
      );
    }) as never);
    // Never the real SDK: an asset a product did not take is deleted.
    jest
      .spyOn(cloudinary.uploader, 'destroy')
      .mockImplementation(((
        _publicId: string,
        _options: unknown,
        done: (error: unknown, result?: unknown) => void,
      ) => done(undefined, { result: 'ok' })) as never);
    service = build();
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await fixture.teardown(async () => {
      await empty();
      const where = {
        organizationId: { in: [fixture.orgAId, fixture.orgBId] },
      };
      await prisma.organizationUser.deleteMany({ where });
      await prisma.location.deleteMany({ where });
    });
  });

  const seed = (sku: string, imageUrl?: string) =>
    prisma.product.create({
      data: {
        sku,
        barcode: `bar-${sku}`,
        name: `Producto ${sku}`,
        costPrice: 600,
        salePrice: 1000,
        stock: 10,
        minStock: 2,
        categoryId,
        organizationId: orgId,
        imageUrl,
      },
    });

  const stored = (sku: string) =>
    prisma.product.findFirstOrThrow({
      where: { organizationId: orgId, sku },
    });

  const asStored = (id: string): string =>
    expect.stringMatching(
      new RegExp(
        `^https://res\\.cloudinary\\.com/demo/products/${orgId}/${id}/[0-9a-f-]{36}\\.jpg$`,
      ),
    ) as never;

  async function file(headers: string[], rows: ExcelJS.CellValue[][]) {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Productos');
    worksheet.addRow(headers);
    for (const row of rows) worksheet.addRow(row);
    return {
      buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
      originalname: 'import.xlsx',
    } as Express.Multer.File;
  }

  const preview = async (headers: string[], rows: ExcelJS.CellValue[][]) =>
    service.startPreview(
      await file(headers, rows),
      fixture.userAId,
      orgId,
      OrgRole.ADMIN,
    );

  const confirm = (jobId: string, choice?: ConfirmImportProductsDto) =>
    service.confirmImport(
      jobId,
      fixture.userAId,
      orgId,
      OrgRole.ADMIN,
      ...(choice ? [{ products: choice, actor }] : []),
    );

  const status = (jobId: string) =>
    service.getImportStatus(jobId, fixture.userAId, fixture.orgAId);

  async function until(
    jobId: string,
    done: (current: ReturnType<typeof status>) => boolean,
  ) {
    for (let tries = 0; tries < 500; tries += 1) {
      const current = status(jobId);
      if (done(current)) return current;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Job never got there: ${JSON.stringify(status(jobId))}`);
  }

  /** The job once its rows and its photos ended. */
  const settled = (jobId: string) =>
    until(
      jobId,
      (job) =>
        ['COMPLETED', 'FAILED'].includes(job.status) &&
        job.images?.status !== 'RUNNING',
    );

  async function run(
    headers: string[],
    rows: ExcelJS.CellValue[][],
    choice?: ConfirmImportProductsDto,
  ) {
    const { jobId } = await preview(headers, rows);
    await confirm(jobId, choice);
    return settled(jobId);
  }

  const gate = () => {
    let open!: () => void;
    const held = new Promise<void>((resolve) => (open = resolve));
    return { held, open };
  };

  it('copies the photo of the rows it creates, after writing them', async () => {
    const job = await run(HEADERS, [
      ['Arroz', 'A-1', 1000, 5, photo('arroz')],
      ['Sal', 'S-1', 500, 1, ''],
    ]);

    const rice = await stored('A-1');
    expect(job).toMatchObject({
      status: 'COMPLETED',
      importedCount: 2,
      errorCount: 0,
      images: {
        status: 'COMPLETED',
        total: 1,
        saved: 1,
        skipped: 0,
        failed: 0,
        errors: [],
      },
    });
    expect(copied).toEqual([photo('arroz')]);
    expect(rice.imageUrl).toEqual(asStored(rice.id));
    expect((await stored('S-1')).imageUrl).toBeNull();
  });

  it('reports no photo phase for a file without addresses', async () => {
    const job = await run(HEADERS, [['Arroz', 'A-1', 1000, 5, '']]);

    expect(job.images).toBeNull();
  });

  it('keeps a row with a bad address and names it, without asking for it', async () => {
    const bad = [
      '.env',
      '/etc/passwd',
      'file:///etc/passwd',
      'http://example.com/a.jpg',
      'https://127.0.0.1/a.jpg',
      'https://[::1]/a.jpg',
      'https://localhost/a.jpg',
      'https://user:pass@example.com/a.jpg',
      'data:image/png;base64,iVBORw0KGgo=',
      '#N/A',
    ];

    const job = await run(
      HEADERS,
      bad.map((address, index) => [`P${index}`, `P-${index}`, 100, 1, address]),
    );

    expect(copied).toEqual([]);
    expect(job).toMatchObject({
      importedCount: bad.length,
      errorCount: 0,
      images: { total: bad.length, failed: bad.length, saved: 0 },
    });
    expect(job.images!.errors[0]).toEqual({
      row: 2,
      message:
        'La dirección de la foto no es válida: usa una dirección https:// pública.',
    });
    expect(job.sheets[0].notices).toContainEqual(
      expect.objectContaining({
        code: 'INVALID_IMAGE_URL',
        count: bad.length,
        rows: [2, 3, 4, 5, 6],
      }),
    );
  });

  it('previews the addresses and writes nothing', async () => {
    await seed('A-1');
    await seed('B-1', OLD);

    const result = await preview(HEADERS, [
      ['', 'A-1', '', '', photo('a')],
      ['', 'B-1', '', '', photo('b')],
      ['Nuevo', 'N-1', 100, 1, 'nope'],
      ['Otro', 'N-2', 100, 1, photo('n2')],
    ]);

    const [sheet] = result.sheets;
    // Of the two new rows, one brings an address that cannot be used.
    expect(sheet).toMatchObject({ willCreate: 2, newImages: 1 });
    expect(sheet.existing).toMatchObject({
      matched: 2,
      withImage: { total: 2, alreadyHave: 1 },
      // `willUpdate` speaks of fields and stock; photos are told apart.
      willUpdate: { keep: 0, add: 0, replace: 0 },
    });
    expect(sheet.columns).toContainEqual({ header: 'Imagen', field: 'image' });
    expect(sheet.notices).toContainEqual({
      code: 'INVALID_IMAGE_URL',
      message:
        '1 producto con una dirección de foto no válida: esa foto no se carga. Debe ser una dirección https:// pública.',
      count: 1,
      rows: [4],
      items: [],
    });
    expect(copied).toEqual([]);
    expect(
      await prisma.product.count({ where: { organizationId: orgId } }),
    ).toBe(2);
  });

  it('leaves the products that exist alone unless updating', async () => {
    const before = await seed('A-1');

    const job = await run(HEADERS, [['', 'A-1', '', '', photo('a')]]);

    expect(job).toMatchObject({ skippedCount: 1, images: null });
    expect(copied).toEqual([]);
    expect(await stored('A-1')).toEqual(before);
  });

  it.each([
    ['only those without a photo', undefined, 1, 1],
    ['only those without a photo', 'missing' as const, 1, 1],
    ['all of them when replacing', 'replace' as const, 2, 0],
  ])('gives a photo to %s (images: %s)', async (_, images, saved, skipped) => {
    const empty = await seed('A-1');
    const full = await seed('B-1', OLD);

    // A price list: a code and the photo are enough.
    const job = await run(
      ['SKU', 'Imagen'],
      [
        ['A-1', photo('a')],
        ['B-1', photo('b')],
      ],
      { existing: 'update', images },
    );

    expect(job).toMatchObject({
      unchanged: 2,
      updated: 0,
      errorCount: 0,
      images: { total: 2, saved, skipped, failed: 0 },
    });
    const after = await stored('A-1');
    expect(after).toEqual({
      ...empty,
      imageUrl: asStored(empty.id),
      version: empty.version + 1,
      updatedAt: after.updatedAt,
    });
    expect((await stored('B-1')).imageUrl).toEqual(
      images === 'replace' ? asStored(full.id) : OLD,
    );
  });

  it('writes the other fields of a row as before', async () => {
    const before = await seed('A-1');

    const job = await run(
      ['SKU', 'Precio Venta', 'Foto'],
      [['A-1', 1500, photo('a')]],
      { existing: 'update' },
    );

    expect(job).toMatchObject({ updated: 1, images: { saved: 1 } });
    const after = await stored('A-1');
    expect(Number(after.salePrice)).toBe(1500);
    expect(after).toMatchObject({
      barcode: before.barcode,
      version: before.version + 2,
      imageUrl: asStored(before.id),
    });
  });

  it('finishes the rows before the photos, 5 at a time', async () => {
    const { held, open } = gate();
    let running = 0;
    let most = 0;
    onCopy = async () => {
      most = Math.max(most, (running += 1));
      await held;
      running -= 1;
    };
    const { jobId } = await preview(
      HEADERS,
      Array.from({ length: 12 }, (_, i) => [
        `P${i}`,
        `P-${i}`,
        100,
        1,
        photo(`p${i}`),
      ]),
    );
    await confirm(jobId);

    const rows = await until(
      jobId,
      (job) => job.status === 'COMPLETED' && copied.length === 5,
    );
    expect(rows).toMatchObject({
      importedCount: 12,
      images: { status: 'RUNNING', total: 12, saved: 0, failed: 0 },
    });
    expect(() => service.retryImages(jobId, fixture.userAId, orgId)).toThrow(
      ConflictException,
    );
    open();

    const job = await settled(jobId);
    expect(job.images).toMatchObject({ status: 'COMPLETED', saved: 12 });
    expect(most).toBe(5);
  });

  it('survives a failed photo and retries only the failed ones', async () => {
    let down = true;
    onCopy = (address) =>
      Promise.resolve(
        down && address.includes('b.jpg') ? { http_code: 400 } : undefined,
      );

    const job = await run(HEADERS, [
      ['A', 'A-1', 100, 1, photo('a')],
      ['B', 'B-1', 100, 1, `${photo('b')}?token=secret`],
      ['C', 'C-1', 100, 1, photo('c')],
    ]);

    expect(job.images).toEqual({
      status: 'COMPLETED',
      total: 3,
      saved: 2,
      skipped: 0,
      failed: 1,
      errors: [
        {
          row: 3,
          message:
            'No se pudo copiar la foto desde la dirección: comprueba que sea pública y que apunte a una imagen jpg, png, webp o gif.',
        },
      ],
    });
    down = false;
    copied = [];

    service.retryImages(job.jobId, fixture.userAId, orgId);
    const retried = await settled(job.jobId);

    expect(copied).toEqual([`${photo('b')}?token=secret`]);
    expect(retried.images).toMatchObject({
      total: 3,
      saved: 3,
      failed: 0,
      errors: [],
    });
    const b = await stored('B-1');
    expect(b.imageUrl).toEqual(asStored(b.id));
  });

  it('does not let another user or organization retry the photos', async () => {
    onCopy = () => Promise.resolve({ http_code: 500 });
    const { jobId } = await run(HEADERS, [['A', 'A-1', 100, 1, photo('a')]]);
    copied = [];

    for (const [userId, organizationId] of [
      [fixture.userBId, orgId],
      [fixture.userAId, fixture.orgBId],
    ]) {
      expect(() => service.retryImages(jobId, userId, organizationId)).toThrow(
        'No se encontró la importación solicitada',
      );
    }
    expect(copied).toEqual([]);
  });

  it.each([420, 429])(
    'waits and tries once more when Cloudinary answers %i',
    async (code) => {
      const waits: number[] = [];
      const original = global.setTimeout;
      jest.spyOn(global, 'setTimeout').mockImplementation(((
        callback: () => void,
        ms?: number,
      ) => {
        if (ms !== 30_000) return original(callback, ms);
        waits.push(ms);
        return original(callback, 0);
      }) as typeof setTimeout);
      let asked = 0;
      // The first photo is let through on its second try, the other never.
      onCopy = (address) =>
        Promise.resolve(
          address.includes('b.jpg') || (asked += 1) === 1
            ? { http_code: code }
            : undefined,
        );

      const job = await run(HEADERS, [
        ['A', 'A-1', 100, 1, photo('a')],
        ['B', 'B-1', 100, 1, photo('b')],
      ]);

      expect(job.images).toMatchObject({ saved: 1, failed: 1 });
      expect(job.images!.errors[0].message).toBe(
        'Se alcanzó el límite del almacenamiento de fotos. Inténtalo más tarde.',
      );
      expect(waits).toEqual([30_000, 30_000]);
      expect(copied).toHaveLength(4);
    },
  );

  it('starts no more photos once the module stops', async () => {
    const { held, open } = gate();
    onCopy = () => held;
    const { jobId } = await preview(
      HEADERS,
      Array.from({ length: 8 }, (_, i) => [
        `P${i}`,
        `P-${i}`,
        100,
        1,
        photo(`p${i}`),
      ]),
    );
    await confirm(jobId);
    await until(jobId, () => copied.length === 5);

    service.onModuleDestroy();
    open();
    await settled(jobId);

    expect(copied).toHaveLength(5);
  });

  it('copies the photo of a row corrected by retry', async () => {
    const job = await run(HEADERS, [['A', 'A-1', 0, 1, photo('a')]]);
    expect(job).toMatchObject({ errorCount: 1, images: null });

    await service.retryImportRow(
      job.jobId,
      fixture.userAId,
      fixture.orgAId,
      { rowIndex: 2, sheetId: 'productos', correctedData: { salePrice: 100 } },
      OrgRole.ADMIN,
    );
    const retried = await settled(job.jobId);

    const product = await stored('A-1');
    expect(retried).toMatchObject({
      errorCount: 0,
      images: { total: 1, saved: 1 },
    });
    expect(product.imageUrl).toEqual(asStored(product.id));
  });

  it('imports the rows and fails the photos without Cloudinary', async () => {
    configured = false;

    const job = await run(HEADERS, [['A', 'A-1', 100, 1, photo('a')]]);

    expect(job).toMatchObject({
      importedCount: 1,
      images: {
        failed: 1,
        errors: [
          {
            row: 2,
            message:
              'El almacenamiento de fotos no está configurado: no se pueden guardar fotos.',
          },
        ],
      },
    });
    expect(copied).toEqual([]);
  });

  it('accepts only the two photo choices', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const check = (images: unknown) =>
      pipe.transform(
        { products: { existing: 'update', images } },
        { type: 'body', metatype: ConfirmImportDto },
      );

    await expect(check('replace')).resolves.toBeDefined();
    await expect(check('missing')).resolves.toBeDefined();
    await expect(check('all')).rejects.toThrow();
  });

  it('puts the column in the template and its instructions', () => {
    const workbook = new TemplateService().buildWorkbook();
    const headers = workbook.getWorksheet('Productos')!.getRow(1).values;

    expect(headers).toContain('Imagen');
    const text: string[] = [];
    workbook
      .getWorksheet('Instrucciones')!
      .eachRow((row) => text.push(String(row.getCell(1).value)));
    expect(text.join(' ')).toContain('«Imagen»');
  });
});
