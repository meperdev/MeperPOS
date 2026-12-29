import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Writable } from 'stream';
import { ServiceUnavailableException } from '@nestjs/common';
import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryService } from './cloudinary.service';

describe('CloudinaryService.uploadImage', () => {
  let directory: string;
  const file = {
    buffer: Buffer.from('x'),
    originalname: 'a.png',
  } as Express.Multer.File;

  const service = (fallback?: string) => {
    const values: Record<string, string | undefined> = {
      CLOUDINARY_FALLBACK_LOCAL: fallback,
      LOCAL_UPLOAD_PATH: directory,
    };
    return new CloudinaryService({
      get: (name: string) => values[name],
    } as never);
  };

  const uploadFails = (fail: (done: (error: unknown) => void) => void) =>
    jest.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(((
      _options: unknown,
      done: (error: unknown) => void,
    ) => {
      fail(done);
      return new Writable({ write: (_chunk, _encoding, next) => next() });
    }) as never);

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'upload-image-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  it.each<[string, (done: (error: unknown) => void) => void]>([
    ['Cloudinary refuses it', (done) => done({ http_code: 420 })],
    ['there is no connection', (done) => done({ code: 'ENOTFOUND' })],
    [
      'Cloudinary is not configured',
      () => {
        throw new Error('Must supply api_key');
      },
    ],
  ])('says so and writes no local file when %s', async (_, fail) => {
    uploadFails(fail);

    const upload = service().uploadImage(file, 'products');

    await expect(upload).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(upload).rejects.toThrow(
      'No se pudo guardar la imagen. Inténtalo de nuevo; si sigue fallando, prueba con otra.',
    );
    expect(readdirSync(directory)).toEqual([]);
  });

  it('still writes locally when the environment asks for it', async () => {
    await expect(service('true').uploadImage(file, 'logos')).resolves.toMatch(
      /^\/uploads\/logos\/.+\.png$/,
    );
    expect(readdirSync(join(directory, 'logos'))).toHaveLength(1);
  });
});
