import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryService, ImageUploadError } from './cloudinary.service';

const URL_OF = 'https://res.cloudinary.com/demo/image/upload/v1/x.jpg';

/** Answers the SDK callback of both upload calls. */
function sdk(error?: unknown) {
  const answer = (callback: (...args: unknown[]) => void) =>
    error ? callback(error) : callback(undefined, { secure_url: URL_OF });
  const upload = jest.spyOn(cloudinary.uploader, 'upload').mockImplementation(((
    _file: string,
    _options: unknown,
    done: never,
  ) => {
    answer(done);
  }) as never);
  const uploadStream = jest
    .spyOn(cloudinary.uploader, 'upload_stream')
    .mockImplementation(((_options: unknown, done: never) => ({
      end: () => answer(done),
    })) as never);
  return { upload, uploadStream };
}

describe('CloudinaryService.storeImage', () => {
  let directory: string;

  const service = (env: Record<string, string> = {}) => {
    const values: Record<string, string> = {
      CLOUDINARY_CLOUD_NAME: 'demo',
      CLOUDINARY_API_KEY: 'key',
      CLOUDINARY_API_SECRET: 'secret',
      CLOUDINARY_FALLBACK_LOCAL: 'true',
      LOCAL_UPLOAD_PATH: directory,
      ...env,
    };
    return new CloudinaryService({
      get: (name: string) => values[name],
    } as never);
  };

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'store-image-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  const options = {
    public_id: 'products/org/p1',
    invalidate: true,
    resource_type: 'image',
    allowed_formats: ['jpg', 'png', 'webp', 'gif'],
    transformation: [
      { width: 1600, height: 1600, crop: 'limit', quality: 'auto' },
    ],
    timeout: 60_000,
  };

  it('stores an asset at the given public id from bytes or from an address', async () => {
    const { upload, uploadStream } = sdk();

    await expect(
      service().storeImage(Buffer.from('bytes'), 'products/org/p1'),
    ).resolves.toBe(URL_OF);
    expect(uploadStream).toHaveBeenCalledWith(options, expect.any(Function));

    await expect(
      service().storeImage(
        'HTTPS://Fotos.Example.com/a b.jpg?t=1',
        'products/org/p1',
      ),
    ).resolves.toBe(URL_OF);
    // Normalized: the SDK takes only `https:` in lower case for an address.
    expect(upload).toHaveBeenCalledWith(
      'https://fotos.example.com/a%20b.jpg?t=1',
      options,
      expect.any(Function),
    );
  });

  it.each([
    '.env',
    '/etc/passwd',
    'etc/passwd',
    'C:\\secrets.txt',
    'file:///etc/passwd',
    'http://example.com/a.jpg',
    'ftp://example.com/a.jpg',
    's3://bucket/a.jpg',
    'data:image/png;base64,iVBORw0KGgo=',
    'https:example.com/a.jpg',
    'https://127.0.0.1/a.jpg',
    'https://127.1/a.jpg',
    'https://2130706433/a.jpg',
    'https://10.0.0.8/a.jpg',
    'https://8.8.8.8/a.jpg',
    'https://[::1]/a.jpg',
    'https://localhost/a.jpg',
    'https://localhost./a.jpg',
    'https://api.localhost/a.jpg',
    'https://printer.local/a.jpg',
    'https://db.internal/a.jpg',
    'https://intranet/a.jpg',
    'https://user:pass@example.com/a.jpg',
    'https://user@example.com/a.jpg',
    `https://example.com/${'a'.repeat(2048)}`,
    '',
  ])('never hands %j to the SDK', async (address) => {
    const { upload, uploadStream } = sdk();

    await expect(
      service().storeImage(address, 'products/org/p1'),
    ).rejects.toBeInstanceOf(ImageUploadError);
    expect(upload).not.toHaveBeenCalled();
    expect(uploadStream).not.toHaveBeenCalled();
  });

  it('throws on a failure, with its status and never a local file', async () => {
    sdk({ message: 'no', http_code: 420 });

    for (const source of [
      Buffer.from('bytes'),
      'https://example.com/a.jpg?token=hidden',
    ]) {
      const error = await service()
        .storeImage(source, 'products/org/p1')
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ImageUploadError);
      expect(error).toMatchObject({ httpCode: 420 });
      expect((error as Error).message).not.toContain('hidden');
    }
    expect(readdirSync(directory)).toEqual([]);
  });

  describe('deleteAsset', () => {
    const destroy = (error: unknown, result?: unknown) =>
      jest
        .spyOn(cloudinary.uploader, 'destroy')
        .mockImplementation(((
          _publicId: string,
          _options: unknown,
          done: (...args: unknown[]) => void,
        ) => done(error, result)) as never);

    it.each(['ok', 'not found'])(
      'deletes by public id, with its own timeout (%s)',
      async (answer) => {
        const call = destroy(undefined, { result: answer });

        await expect(
          service().deleteAsset('products/org/p1/a'),
        ).resolves.toBeUndefined();
        expect(call).toHaveBeenCalledWith(
          'products/org/p1/a',
          { resource_type: 'image', timeout: 10_000 },
          expect.any(Function),
        );
      },
    );

    it.each([
      ['an error', { message: 'no', http_code: 500 }, undefined],
      ['another answer', undefined, { result: 'error' }],
    ])('throws on %s', async (_, error, result) => {
      destroy(error, result);

      await expect(service().deleteAsset('products/org/p1/a')).rejects.toThrow(
        'Cloudinary did not delete the image',
      );
    });
  });

  it('is configured only with the three credentials', () => {
    expect(service().isConfigured()).toBe(true);
    for (const name of [
      'CLOUDINARY_CLOUD_NAME',
      'CLOUDINARY_API_KEY',
      'CLOUDINARY_API_SECRET',
    ]) {
      expect(service({ [name]: '' }).isConfigured()).toBe(false);
    }
  });

  it('leaves the upload of the product form as it was', async () => {
    const { uploadStream } = sdk();
    const file = { buffer: Buffer.from('x'), originalname: 'a.png' } as never;
    uploadStream.mockImplementation(((_options: unknown, done: never) => {
      const { Writable } =
        jest.requireActual<typeof import('stream')>('stream');
      return new Writable({
        write: (_chunk, _encoding, next) => next(),
        final: (next) => {
          (done as (...args: unknown[]) => void)(undefined, {
            secure_url: URL_OF,
          });
          next();
        },
      });
    }) as never);

    await expect(
      service({ CLOUDINARY_FALLBACK_LOCAL: 'false' }).uploadImage(file),
    ).resolves.toBe(URL_OF);
    expect(uploadStream).toHaveBeenCalledWith(
      {
        folder: 'products',
        resource_type: 'auto',
        transformation: [{ quality: 'auto', fetch_format: 'auto' }],
      },
      expect.any(Function),
    );
    // Its local mode still writes a file.
    await expect(service().uploadImage(file)).resolves.toMatch(
      /^\/uploads\/products\/.+\.png$/,
    );
    expect(readdirSync(join(directory, 'products'))).toHaveLength(1);
  });
});
