import { createServer, type Server } from 'http';
import { mkdtempSync, rmSync } from 'fs';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import type * as Service from './cloudinary.service';

// The real SDK against a local server: only the wait is shortened.
jest.mock('./image-source', () => ({
  ...jest.requireActual<object>('./image-source'),
  UPLOAD_TIMEOUT_MS: 500,
  DELETE_TIMEOUT_MS: 500,
}));

describe('CloudinaryService.storeImage against a server', () => {
  let server: Server;
  let service: Service.CloudinaryService;
  let errors: typeof Service;
  let directory: string;
  let answer: { status: number; body: object } | 'silence';
  const requests: Array<{ url: string; body: string }> = [];
  const previous = process.env.CLOUDINARY_URL;

  beforeAll(async () => {
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        requests.push({ url: request.url!, body });
        if (answer === 'silence') return;
        response.writeHead(answer.status, {
          'content-type': 'application/json',
        });
        response.end(JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    // The SDK reads the protocol of `upload_prefix` when it loads.
    process.env.CLOUDINARY_URL = `cloudinary://key:secret@demo?upload_prefix=${encodeURIComponent(`http://127.0.0.1:${port}`)}`;
    errors = jest.requireActual<typeof Service>('./cloudinary.service');
    directory = mkdtempSync(join(tmpdir(), 'store-image-http-'));
    const values: Record<string, string> = {
      CLOUDINARY_CLOUD_NAME: 'demo',
      CLOUDINARY_API_KEY: 'key',
      CLOUDINARY_API_SECRET: 'secret',
      LOCAL_UPLOAD_PATH: directory,
    };
    service = new errors.CloudinaryService({
      get: (name: string) => values[name],
    } as never);
  });

  beforeEach(() => (requests.length = 0));

  afterAll(async () => {
    if (previous === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = previous;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    rmSync(directory, { recursive: true, force: true });
  });

  it.each([
    ['bytes', Buffer.from('photo-bytes'), 'photo-bytes'],
    ['an address', 'https://example.com/a.jpg', 'https://example.com/a.jpg'],
  ])('sends %s and answers the stored address', async (_, source, sent) => {
    answer = { status: 200, body: { secure_url: 'https://stored/x.jpg' } };

    await expect(service.storeImage(source, 'products/o/p')).resolves.toBe(
      'https://stored/x.jpg',
    );
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('/v1_1/demo/image/upload');
    expect(requests[0].body).toContain(sent);
    expect(requests[0].body).toContain('products/o/p');
  });

  it.each([400, 420, 429, 500])(
    'throws the status of an HTTP %i',
    async (status) => {
      answer = { status, body: { error: { message: 'refused' } } };

      for (const source of [Buffer.from('x'), 'https://example.com/a.jpg']) {
        await expect(
          service.storeImage(source, 'products/o/p'),
        ).rejects.toMatchObject({ name: 'ImageUploadError', httpCode: status });
      }
    },
  );

  it('deletes by public id, and throws on a refusal or silence', async () => {
    answer = { status: 200, body: { result: 'ok' } };
    await expect(
      service.deleteAsset('products/o/p/a'),
    ).resolves.toBeUndefined();
    expect(requests[0].url).toBe('/v1_1/demo/image/destroy');
    expect(decodeURIComponent(requests[0].body)).toContain('products/o/p/a');

    for (const refused of [
      { status: 500, body: { error: { message: 'refused' } } },
      'silence' as const,
    ]) {
      answer = refused;
      await expect(service.deleteAsset('products/o/p/a')).rejects.toThrow(
        'Cloudinary did not delete the image',
      );
    }
  }, 10_000);

  it('gives up on a server that does not answer', async () => {
    answer = 'silence';

    for (const source of [Buffer.from('x'), 'https://example.com/a.jpg']) {
      await expect(
        service.storeImage(source, 'products/o/p'),
      ).rejects.toBeInstanceOf(errors.ImageUploadError);
    }
  }, 10_000);
});
