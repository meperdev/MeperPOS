import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type {
  CanActivate,
  ExecutionContext,
  INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { OrgRole } from '@prisma/client';
import { v2 as cloudinary } from 'cloudinary';
import request from 'supertest';
import { configureApp, configureErrorHandling } from '../app-configuration';
import { JwtAuthGuard } from '../auth/jwt.strategy';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';
import { ProductImagesController } from './product-images.controller';
import { ProductImagesService } from './product-images.service';

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const GIF = Buffer.from('GIF89a-data');
const WEBP = Buffer.from('RIFF0000WEBPdata');
const OLD = 'https://res.cloudinary.com/demo/image/upload/v1/old.jpg';
const CLOUD = 'https://res.cloudinary.com/demo/image/upload';
const addressOf = (publicId: string) => `${CLOUD}/v1/${publicId}.jpg`;

const TOO_LARGE =
  'La carga es demasiado grande: envía como máximo 10 fotos de 5 MB cada una por solicitud.';
const UPLOAD_SHAPE =
  'No se pudo leer la carga: envía de 1 a 10 fotos en el campo «files», en «productIds» un producto por cada una en el mismo orden y en «replace» true o false, sin otros campos.';
const MATCH_SHAPE =
  'Envía en «names» de 1 a 200 nombres de archivo de hasta 255 caracteres cada uno, sin otros campos.';

describe('Product photos in bulk', () => {
  let fixture: TwoOrgFixture;
  let prisma: TwoOrgFixture['prisma'];
  let app: INestApplication;
  let orgId: string;
  let categoryId: string;
  let directory: string;
  let user: { userId: string; organizationId: string; role: OrgRole };
  let configured: boolean;
  /** Public ids sent to Cloudinary. */
  let uploaded: string[];
  /** Runs before the fake Cloudinary answers; a truthy result is its error. */
  let onUpload: (publicId: string, content: Buffer) => Promise<unknown>;
  /** What the fake Cloudinary holds, by public id. */
  let assets: Map<string, Buffer>;
  /** Public ids asked to be deleted. */
  let deleted: string[];
  let deleteError: unknown;

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('product-images-int');
    prisma = fixture.prisma;
    orgId = fixture.orgAId;
    directory = mkdtempSync(join(tmpdir(), 'product-images-'));
    const env: Record<string, string> = {
      CLOUDINARY_CLOUD_NAME: 'demo',
      CLOUDINARY_API_SECRET: 'secret',
      // The local fallback must never be used by this feature.
      CLOUDINARY_FALLBACK_LOCAL: 'true',
      LOCAL_UPLOAD_PATH: directory,
    };
    const signIn: CanActivate = {
      canActivate: (context: ExecutionContext) => {
        context.switchToHttp().getRequest<{ user?: unknown }>().user = user;
        return true;
      },
    };
    const module = await Test.createTestingModule({
      controllers: [ProductImagesController],
      providers: [
        ProductImagesService,
        CloudinaryService,
        {
          provide: ConfigService,
          useValue: {
            get: (name: string) =>
              name === 'CLOUDINARY_API_KEY'
                ? configured === false
                  ? undefined
                  : 'key'
                : env[name],
          },
        },
        { provide: PrismaService, useValue: prisma },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signIn)
      .compile();
    app = module.createNestApplication();
    configureApp(app);
    configureErrorHandling(app);
    // Listening: two requests built before either is sent share the server.
    await app.listen(0);
  });

  async function empty() {
    const where = { organizationId: { in: [fixture.orgAId, fixture.orgBId] } };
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
    user = { userId: fixture.userAId, organizationId: orgId, role: 'ADMIN' };
    configured = true;
    uploaded = [];
    onUpload = () => Promise.resolve(undefined);
    assets = new Map();
    deleted = [];
    deleteError = undefined;
    jest.spyOn(cloudinary.uploader, 'destroy').mockImplementation(((
      publicId: string,
      _options: unknown,
      done: (error: unknown, result?: unknown) => void,
    ) => {
      deleted.push(publicId);
      if (deleteError) return done(deleteError);
      assets.delete(publicId);
      done(undefined, { result: 'ok' });
    }) as never);
    jest.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(((
      options: { public_id: string },
      done: (error: unknown, result?: unknown) => void,
    ) => ({
      end: (content: Buffer) => {
        uploaded.push(options.public_id);
        void onUpload(options.public_id, content).then((error) => {
          if (error) return done(error);
          assets.set(options.public_id, content);
          done(undefined, { secure_url: addressOf(options.public_id) });
        });
      },
    })) as never);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await app.close();
    await fixture.teardown(async () => {
      await empty();
      await prisma.location.deleteMany({
        where: { organizationId: { in: [fixture.orgAId, fixture.orgBId] } },
      });
    });
    rmSync(directory, { recursive: true, force: true });
  });

  async function product(
    sku: string,
    extra: {
      barcode?: string;
      imageUrl?: string;
      active?: boolean;
      organizationId?: string;
    } = {},
  ) {
    const organizationId = extra.organizationId ?? orgId;
    const category =
      organizationId === orgId
        ? categoryId
        : (
            await prisma.category.upsert({
              where: {
                organizationId_name: { organizationId, name: 'Granos' },
              },
              update: {},
              create: { organizationId, name: 'Granos' },
            })
          ).id;
    return prisma.product.create({
      data: {
        sku,
        name: `Producto ${sku}`,
        description: 'Original',
        costPrice: 600,
        salePrice: 1000,
        stock: 10,
        minStock: 2,
        categoryId: category,
        organizationId,
        ...extra,
      },
    });
  }

  const stored = (id: string) =>
    prisma.product.findUniqueOrThrow({ where: { id } });
  /** The id of a new asset of a product: its own path and a random name. */
  const ownAsset = (id: string) =>
    new RegExp(`^products/${orgId}/${id}/[0-9a-f-]{36}$`);
  /** The public id behind the photo a product points at. */
  const pointed = async (id: string) =>
    (await stored(id)).imageUrl!.slice(`${CLOUD}/v1/`.length, -'.jpg'.length);
  /** A photo this feature stored earlier. */
  function earlier(productId: string) {
    const publicId = `products/${orgId}/${productId}/earlier`;
    assets.set(publicId, GIF);
    return { publicId, imageUrl: addressOf(publicId) };
  }
  function gate() {
    let open!: () => void;
    const passed = new Promise<void>((done) => (open = done));
    return { open, passed };
  }
  const audits = () =>
    prisma.auditLog.findMany({ where: { organizationId: orgId } });

  const match = (names: unknown) =>
    request(app.getHttpServer()).post('/api/products/images/match').send({
      names,
    });

  function upload(
    items: Array<{ id: string; content?: Buffer; name?: string }>,
    fields: Record<string, string> = {},
  ) {
    const call = request(app.getHttpServer()).post('/api/products/images');
    for (const { content = JPG, name = 'foto.jpg' } of items) {
      void call.attach('files', content, name);
    }
    for (const [key, value] of Object.entries({
      productIds: JSON.stringify(items.map(({ id }) => id)),
      ...fields,
    })) {
      void call.field(key, value);
    }
    return call;
  }

  describe('match', () => {
    it('matches by SKU or barcode, ignoring the image extension, in order', async () => {
      const oil = await product('ACE-001', { imageUrl: OLD });
      const rice = await product('arroz.1kg', { barcode: '7701234567890' });

      const names = [
        'ACE-001.jpg',
        'ace-001.PNG',
        '7701234567890.webp',
        'arroz.1kg',
      ];
      const { body } = await match(names).expect(200);

      const of = (
        item: { id: string; name: string; sku: string },
        has = false,
      ) => ({
        id: item.id,
        name: item.name,
        sku: item.sku,
        hasImage: has,
      });
      expect(body).toEqual({
        results: [
          { name: names[0], product: of(oil, true) },
          { name: names[1], product: of(oil, true) },
          { name: names[2], product: of(rice) },
          { name: names[3], product: of(rice) },
        ],
      });
    });

    it('never guesses, and says why', async () => {
      await product('ACE-001');
      await product('OLD-1', { active: false });
      await product('abc');
      await product('ABC');
      await product('779');
      await product('OTRO', { barcode: '779' });
      await product('AJENO-1', { organizationId: fixture.orgBId });

      const { body } = await match([
        'ACE-001 (1).jpg',
        'ACE-001_2.jpg',
        'AJENO-1.jpg',
        'OLD-1.jpg',
        'Abc.jpg',
        '779.jpg',
      ]).expect(200);

      const results = body.results as Array<{
        reason: string;
        message: string;
      }>;
      expect(results.map(({ reason }) => reason)).toEqual([
        'NOT_FOUND',
        'NOT_FOUND',
        'NOT_FOUND',
        'INACTIVE',
        'AMBIGUOUS',
        'AMBIGUOUS',
      ]);
      expect(results[0].message).toBe(
        'No hay un producto con el SKU o código de barras «ACE-001 (1)».',
      );
      expect(results[3].message).toBe(
        '«Producto OLD-1» está desactivado: su foto no se cambia.',
      );
      expect(results[5].message).toContain('código de barras');
    });

    it('takes 1 to 200 names of up to 255 characters', async () => {
      const names = (count: number) =>
        Array.from({ length: count }, (_, i) => `n${i}`);
      for (const bad of [[], ['a'.repeat(256)], names(201), [1], 'A']) {
        const { body } = await match(bad).expect(400);
        expect(body).toMatchObject({
          code: 'VALIDATION_ERROR',
          message: MATCH_SHAPE,
        });
      }
      const extra = await request(app.getHttpServer())
        .post('/api/products/images/match')
        .send({ names: ['A'], extra: true })
        .expect(400);
      expect(extra.body.message).toBe(MATCH_SHAPE);

      const { body } = await match(names(200)).expect(200);
      expect(body.results).toHaveLength(200);
    });
  });

  describe('upload', () => {
    it('changes only the photo, keeps the barcode and leaves the audit entry', async () => {
      const before = await product('ACE-001', { barcode: '770' });

      const { body } = await upload([{ id: before.id }]).expect(200);

      expect(uploaded).toEqual([expect.stringMatching(ownAsset(before.id))]);
      const imageUrl = addressOf(uploaded[0]);
      expect(body).toEqual({
        results: [{ productId: before.id, status: 'saved', imageUrl }],
      });
      expect(deleted).toEqual([]);
      const after = await stored(before.id);
      expect(after).toEqual({
        ...before,
        imageUrl,
        version: before.version + 1,
        updatedAt: after.updatedAt,
      });
      expect(after.updatedAt.getTime()).toBeGreaterThan(
        before.updatedAt.getTime(),
      );
      expect(await audits()).toEqual([
        expect.objectContaining({
          userId: fixture.userAId,
          action: 'PRODUCT_UPDATE',
          resource: 'Products',
          resourceId: before.id,
          metadata: expect.objectContaining({
            summary: 'PRODUCT_UPDATE via import (imageUrl)',
          }),
        }),
      ]);
    });

    it('takes jpg, png, gif and webp by their bytes, and fails only a bad one', async () => {
      const items: Array<{ id: string; content?: Buffer }> = [];
      for (const [index, content] of [JPG, PNG, GIF, WEBP].entries()) {
        items.push({ id: (await product(`P${index}`)).id, content });
      }
      const bad = await product('BAD');

      const { body } = await upload([
        ...items,
        { id: bad.id, content: Buffer.from('not a photo'), name: 'a.jpg' },
      ]).expect(200);

      expect(
        (body.results as Array<{ status: string }>).map((r) => r.status),
      ).toEqual(['saved', 'saved', 'saved', 'saved', 'failed']);
      expect(body.results[4].message).toBe(
        'El archivo no es una imagen jpg, png, webp o gif.',
      );
      expect(uploaded).toHaveLength(4);
      expect((await stored(bad.id)).imageUrl).toBeNull();
    });

    it('leaves a product with a photo alone unless replacing', async () => {
      const item = await product('A', { imageUrl: OLD });

      const kept = await upload([{ id: item.id }]).expect(200);
      expect(kept.body.results).toEqual([
        {
          productId: item.id,
          status: 'skipped',
          message: 'El producto ya tiene foto.',
        },
      ]);
      await upload([{ id: item.id }], { replace: 'false' }).expect(200);
      expect(uploaded).toEqual([]);
      expect(await stored(item.id)).toEqual(item);

      const replaced = await upload([{ id: item.id }], {
        replace: 'true',
      }).expect(200);
      expect(replaced.body.results[0].status).toBe('saved');
      expect((await stored(item.id)).imageUrl).not.toBe(OLD);
    });

    it('keeps the photo a product got while this one was uploading', async () => {
      const item = await product('A');
      onUpload = async () => {
        await prisma.product.update({
          where: { id: item.id },
          data: { imageUrl: OLD },
        });
      };

      const { body } = await upload([{ id: item.id }]).expect(200);

      expect(body.results[0].status).toBe('skipped');
      const after = await stored(item.id);
      expect(after).toMatchObject({ imageUrl: OLD, version: item.version });
      expect(await audits()).toEqual([]);
      expect(deleted).toEqual(uploaded);
      expect(assets.size).toBe(0);
    });

    it('never touches another organization or a deactivated product', async () => {
      const foreign = await product('X', { organizationId: fixture.orgBId });
      const inactive = await product('Y', { active: false });

      const { body } = await upload([{ id: foreign.id }, { id: inactive.id }], {
        replace: 'true',
      }).expect(200);

      expect(body.results).toEqual([
        {
          productId: foreign.id,
          status: 'failed',
          message: 'El producto no existe.',
        },
        {
          productId: inactive.id,
          status: 'failed',
          message: 'El producto está desactivado: su foto no se cambia.',
        },
      ]);
      expect(uploaded).toEqual([]);
      expect(await stored(foreign.id)).toEqual(foreign);
      expect(await stored(inactive.id)).toEqual(inactive);
    });

    it('keeps the stored photo and writes no file when Cloudinary fails', async () => {
      const item = await product('A', { imageUrl: OLD });
      const other = await product('B');
      onUpload = (publicId) =>
        Promise.resolve(
          publicId.includes(`/${item.id}/`) ? { http_code: 500 } : undefined,
        );

      const { body } = await upload([{ id: item.id }, { id: other.id }], {
        replace: 'true',
      }).expect(200);

      expect(body.results[0]).toEqual({
        productId: item.id,
        status: 'failed',
        message: 'No se pudo guardar la foto. Inténtalo de nuevo.',
      });
      expect(body.results[1].status).toBe('saved');
      expect(await stored(item.id)).toEqual(item);
      expect(readdirSync(directory)).toEqual([]);
    });

    it('uploads 5 at a time', async () => {
      const items: Array<{ id: string; content?: Buffer }> = [];
      for (let i = 0; i < 10; i += 1) {
        items.push({ id: (await product(`P${i}`)).id });
      }
      let running = 0;
      let most = 0;
      // Held until five are in flight, so the count does not depend on timing.
      let release!: () => void;
      const five = new Promise<void>((done) => (release = done));
      onUpload = async () => {
        most = Math.max(most, (running += 1));
        if (running === 5) setTimeout(release, 100);
        await five;
        running -= 1;
      };

      const { body } = await upload(items).expect(200);

      expect(body.results).toHaveLength(10);
      expect(most).toBe(5);
    });

    it('refuses more than 10 files or one over 5 MB, in Spanish', async () => {
      const item = await product('A');
      const eleven = Array.from({ length: 11 }, (_, i) => ({ id: `id-${i}` }));
      const big = Buffer.alloc(6 * 1024 * 1024);
      JPG.copy(big);

      for (const call of [
        upload(eleven),
        upload([{ id: item.id, content: big }]),
      ]) {
        const { body } = await call.expect(413);
        expect(body.message).toBe(TOO_LARGE);
      }
      expect(uploaded).toEqual([]);
      expect(await stored(item.id)).toEqual(item);
    });

    it.each([
      ['ids that are not JSON', { productIds: 'nope' }],
      ['ids that are not a list', { productIds: '{}' }],
      ['another number of ids', { productIds: '["a","b"]' }],
      ['an empty id', { productIds: '[""]' }],
      ['an unknown replace', { replace: 'yes' }],
    ])('answers 400 to %s', async (_, fields) => {
      const item = await product('A');

      const { body } = await upload([{ id: item.id }], fields).expect(400);

      expect(body.message).toMatch(/^(Envía las fotos|No se pudo leer)/);
      expect(uploaded).toEqual([]);
      expect(await stored(item.id)).toEqual(item);
    });

    it('answers 400 to no files or a product twice', async () => {
      const item = await product('A');

      await upload([] as Array<{ id: string }>).expect(400);
      await upload([{ id: item.id }, { id: item.id }]).expect(400);

      expect(uploaded).toEqual([]);
    });

    const post = () =>
      request(app.getHttpServer()).post('/api/products/images');
    const raw = (type: string, sent: string) =>
      post().set('Content-Type', type).send(sent);

    it.each([
      [
        'a file in another field',
        () => post().attach('file', JPG, 'a.jpg'),
        400,
        UPLOAD_SHAPE,
      ],
      [
        'a field too long',
        () => post().field('productIds', 'a'.repeat(2049)),
        413,
        TOO_LARGE,
      ],
      [
        'a field name too long',
        () => post().field('a'.repeat(101), 'x'),
        400,
        UPLOAD_SHAPE,
      ],
      [
        'multipart without a boundary',
        () => raw('multipart/form-data', 'x'),
        400,
        UPLOAD_SHAPE,
      ],
      [
        'multipart cut short',
        () =>
          raw(
            'multipart/form-data; boundary=x',
            '--x\r\nContent-Disposition: form-data; name="productIds"\r\n\r\n[',
          ),
        400,
        UPLOAD_SHAPE,
      ],
      [
        'a malformed part header',
        () =>
          raw(
            'multipart/form-data; boundary=x',
            '--x\r\nno header at all\u0000\r\n\r\n1\r\n--x--\r\n',
          ),
        400,
        UPLOAD_SHAPE,
      ],
      [
        'no productIds',
        () => post().attach('files', JPG, 'a.jpg'),
        400,
        UPLOAD_SHAPE,
      ],
      [
        'an unknown field',
        () => post().field('productIds', '["a"]').field('other', 'x'),
        400,
        UPLOAD_SHAPE,
      ],
    ])('answers in Spanish to %s', async (_, send, code, message) => {
      const { body } = await send().expect(code);

      expect(body.message).toBe(message);
      expect(uploaded).toEqual([]);
    });
  });

  describe('storage', () => {
    const service = () => app.get(ProductImagesService);

    it('lets the first of two uploads win and deletes the other asset', async () => {
      const item = await product('A');
      const bothUploading = gate();
      const firstSaved = gate();
      onUpload = async (_, content) => {
        if (content === JPG) await bothUploading.passed;
        else {
          bothUploading.open();
          await firstSaved.passed;
        }
        return undefined;
      };

      const first = service().save(
        { productId: item.id, source: JPG },
        false,
        user,
      );
      const second = service().save(
        { productId: item.id, source: PNG },
        false,
        user,
      );
      expect((await first).status).toBe('saved');
      firstSaved.open();
      expect((await second).status).toBe('skipped');

      expect(uploaded).toHaveLength(2);
      const kept = await pointed(item.id);
      expect(assets.get(kept)).toBe(JPG);
      expect([...assets.keys()]).toEqual([kept]);
      expect(deleted).toEqual(uploaded.filter((id) => id !== kept));
      expect(deleted).toHaveLength(1);
    });

    it('leaves one live asset, the pointed one, after two replaces at once', async () => {
      const item = await product('A');
      const old = earlier(item.id);
      await prisma.product.update({
        where: { id: item.id },
        data: { imageUrl: old.imageUrl },
      });
      const both = gate();
      onUpload = async () => {
        if (uploaded.length === 2) both.open();
        await both.passed;
        return undefined;
      };

      const results = await Promise.all(
        [JPG, PNG].map((source) =>
          service().save({ productId: item.id, source }, true, user),
        ),
      );

      expect(results.map(({ status }) => status)).toEqual(['saved', 'saved']);
      expect([...assets.keys()]).toEqual([await pointed(item.id)]);
      expect(deleted).toHaveLength(2);
      expect(deleted).toContain(old.publicId);
      expect((await stored(item.id)).version).toBe(item.version + 2);
    });

    it.each([
      [
        'with a version and an extension',
        (path: string) => `${CLOUD}/v17/${path}/x-1.jpg`,
      ],
      ['without either', (path: string) => `${CLOUD}/${path}/x-1`],
    ])('deletes the photo it replaces, written %s', async (_, address) => {
      const item = await product('A');
      const path = `products/${orgId}/${item.id}`;
      await prisma.product.update({
        where: { id: item.id },
        data: { imageUrl: address(path) },
      });

      await upload([{ id: item.id }], { replace: 'true' }).expect(200);

      expect(deleted).toEqual([`${path}/x-1`]);
    });

    it.each<[string, (path: string) => string]>([
      ['of the product form', () => `${CLOUD}/v1/products/abc123.jpg`],
      ['of a logo', () => `${CLOUD}/v1/logos/abc123.png`],
      ['of another product', () => `${CLOUD}/v1/products/${orgId}/other/x.jpg`],
      [
        'of another organization',
        (path) => `${CLOUD}/v1/${path.replace(orgId, 'other')}/x.jpg`,
      ],
      [
        'of another cloud',
        (path) =>
          `https://res.cloudinary.com/other/image/upload/v1/${path}/x.jpg`,
      ],
      [
        'of another host',
        (path) => `https://example.com/demo/image/upload/v1/${path}/x.jpg`,
      ],
      [
        'over plain http',
        (path) =>
          `http://res.cloudinary.com/demo/image/upload/v1/${path}/x.jpg`,
      ],
      ['deeper than the product', (path) => `${CLOUD}/v1/${path}/more/x.jpg`],
      [
        'at the path of the product itself',
        (path) => `${CLOUD}/v1/${path}.jpg`,
      ],
      ['with a transformation', (path) => `${CLOUD}/w_10/v1/${path}/x.jpg`],
      ['that climbs out', (path) => `${CLOUD}/v1/${path}/../x.jpg`],
      ['that is encoded', (path) => `${CLOUD}/v1/${path}/%2e%2e.jpg`],
      ['with an encoded separator', (path) => `${CLOUD}/v1/${path}%2Fx.jpg`],
      ['with a query', (path) => `${CLOUD}/v1/${path}/x.jpg?a=1`],
      ['with two extensions', (path) => `${CLOUD}/v1/${path}/x.tar.gz`],
      ['that is a local file', () => '/uploads/products/x.jpg'],
    ])('never deletes a replaced photo %s', async (_, address) => {
      const item = await product('A');
      const imageUrl = address(`products/${orgId}/${item.id}`);
      await prisma.product.update({
        where: { id: item.id },
        data: { imageUrl },
      });

      const { body } = await upload([{ id: item.id }], {
        replace: 'true',
      }).expect(200);

      expect(body.results[0].status).toBe('saved');
      expect(deleted).toEqual([]);
    });

    it.each([
      [
        'was deactivated',
        (id: string) =>
          prisma.product.update({ where: { id }, data: { active: false } }),
      ],
      ['was deleted', (id: string) => prisma.product.delete({ where: { id } })],
    ])(
      'deletes its own asset when the product %s meanwhile',
      async (_, change) => {
        const item = await product('A');
        onUpload = async () => {
          await change(item.id);
        };

        const { body } = await upload([{ id: item.id }], {
          replace: 'true',
        }).expect(200);

        expect(body.results[0].status).toBe('failed');
        expect(deleted).toEqual(uploaded);
        expect(deleted).toHaveLength(1);
        expect(await audits()).toEqual([]);
      },
    );

    it('deletes its own asset, never the old one, when the write fails', async () => {
      const item = await product('A');
      const old = earlier(item.id);
      await prisma.product.update({
        where: { id: item.id },
        data: { imageUrl: old.imageUrl },
      });
      const before = await stored(item.id);

      // No such user: the audit entry fails and the transaction rolls back.
      const result = await service().save(
        { productId: item.id, source: JPG },
        true,
        { ...user, userId: 'nobody' },
      );

      expect(result.status).toBe('failed');
      expect(deleted).toEqual(uploaded);
      expect([...assets.keys()]).toEqual([old.publicId]);
      expect(await stored(item.id)).toEqual(before);
    });

    it.each(['happened', 'did not happen'])(
      'deletes neither photo when the commit is lost and the write %s',
      async (outcome) => {
        const item = await product('A');
        const old = earlier(item.id);
        await prisma.product.update({
          where: { id: item.id },
          data: { imageUrl: old.imageUrl },
        });
        const real = prisma.$transaction.bind(prisma) as (
          run: (tx: unknown) => Promise<unknown>,
        ) => Promise<unknown>;
        jest.spyOn(prisma, '$transaction').mockImplementationOnce((async (
          run: (tx: unknown) => Promise<unknown>,
        ) => {
          await real(async (tx) => {
            await run(tx);
            if (outcome === 'did not happen') throw new Error('rolled back');
          });
          throw new Error('Connection lost');
        }) as never);

        const result = await service().save(
          { productId: item.id, source: JPG },
          true,
          user,
        );

        expect(result.status).toBe('failed');
        expect(deleted).toEqual([]);
        expect(assets.size).toBe(2);
      },
    );

    it('only logs a delete that fails', async () => {
      const item = await product('A');
      const old = earlier(item.id);
      await prisma.product.update({
        where: { id: item.id },
        data: { imageUrl: old.imageUrl },
      });
      deleteError = { message: 'refused', http_code: 500 };

      const result = await service().save(
        { productId: item.id, source: JPG },
        true,
        user,
      );

      expect(result).toEqual({
        productId: item.id,
        status: 'saved',
        imageUrl: addressOf(uploaded[0]),
      });
      expect(deleted).toEqual([old.publicId]);
      expect((await stored(item.id)).imageUrl).toBe(result.imageUrl);
    });
  });

  it('answers 503 on both routes without Cloudinary configured', async () => {
    const item = await product('A');
    configured = false;
    const service = app.get(CloudinaryService);
    jest.spyOn(service, 'isConfigured').mockReturnValue(false);

    for (const call of [match(['A']), upload([{ id: item.id }])]) {
      const { body } = await call.expect(503);
      expect(body.message).toBe(
        'El almacenamiento de fotos no está configurado: no se pueden guardar fotos.',
      );
    }
    expect(await stored(item.id)).toEqual(item);
  });

  it('is for administrators only', async () => {
    const item = await product('A');
    user = { ...user, role: 'INVENTORY_USER' };

    await match(['A']).expect(403);
    await upload([{ id: item.id }]).expect(403);

    expect(uploaded).toEqual([]);
  });
});
