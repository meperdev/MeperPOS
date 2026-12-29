import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';
import * as streamifier from 'streamifier';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import {
  DELETE_TIMEOUT_MS,
  toPublicImageUrl,
  UPLOAD_TIMEOUT_MS,
} from './image-source';
import { recordProtectedDiagnostic } from '../common/errors/protected-diagnostics';

/** A photo Cloudinary did not store. Holds no address: it may carry secrets. */
export class ImageUploadError extends Error {
  readonly name = 'ImageUploadError';

  constructor(readonly httpCode?: number) {
    super(
      `Cloudinary did not store the image${httpCode ? ` (HTTP ${httpCode})` : ''}`,
    );
  }
}

/**
 * Guarda las imágenes en Cloudinary. Solo escribe en disco local cuando el
 * entorno lo pide (`CLOUDINARY_FALLBACK_LOCAL=true`, para desarrollo sin internet)
 */
@Injectable()
export class CloudinaryService {
  private useLocalFallback: boolean;
  private localUploadPath: string;

  constructor(private configService: ConfigService) {
    this.useLocalFallback =
      this.configService.get('CLOUDINARY_FALLBACK_LOCAL') === 'true';
    this.localUploadPath =
      this.configService.get('LOCAL_UPLOAD_PATH') || './uploads';

    // Configurar Cloudinary
    cloudinary.config({
      cloud_name: this.configService.get('CLOUDINARY_CLOUD_NAME'),
      api_key: this.configService.get('CLOUDINARY_API_KEY'),
      api_secret: this.configService.get('CLOUDINARY_API_SECRET'),
    });

    // Crear carpeta de uploads si no existe
    if (!fs.existsSync(this.localUploadPath)) {
      fs.mkdirSync(this.localUploadPath, { recursive: true });
    }
  }

  isConfigured(): boolean {
    return [
      'CLOUDINARY_CLOUD_NAME',
      'CLOUDINARY_API_KEY',
      'CLOUDINARY_API_SECRET',
    ].every((name) => !!this.configService.get<string>(name));
  }

  /**
   * Stores bytes, or the photo at a public `https` address, as the asset of
   * `publicId`, and answers its address. Unlike {@link uploadImage} it throws
   * on any failure and never writes locally.
   */
  async storeImage(source: Buffer | string, publicId: string): Promise<string> {
    const address =
      typeof source === 'string' ? toPublicImageUrl(source) : undefined;
    if (typeof source === 'string' && !address) {
      throw new ImageUploadError();
    }
    const options = {
      public_id: publicId,
      invalidate: true,
      resource_type: 'image' as const,
      allowed_formats: ['jpg', 'png', 'webp', 'gif'],
      transformation: [
        { width: 1600, height: 1600, crop: 'limit', quality: 'auto' },
      ],
      timeout: UPLOAD_TIMEOUT_MS,
    };

    return new Promise((resolve, reject) => {
      const done = (
        error?: { http_code?: number },
        result?: { secure_url?: string },
      ) => {
        if (!error && result?.secure_url) resolve(result.secure_url);
        else reject(new ImageUploadError(error?.http_code));
      };
      try {
        if (address) {
          void cloudinary.uploader.upload(address, options, done);
        } else {
          cloudinary.uploader.upload_stream(options, done).end(source);
        }
      } catch {
        reject(new ImageUploadError());
      }
    });
  }

  /**
   * The public id of the asset at `imageUrl`, only when that is an address of
   * this cloud for a file directly in `folder`. The text is compared as it is
   * written, so nothing encoded or climbing out is ever taken.
   */
  assetUnder(imageUrl: string, folder: string): string | undefined {
    const cloud = this.configService.get<string>('CLOUDINARY_CLOUD_NAME');
    const base = `https://res.cloudinary.com/${cloud}/image/upload/`;
    if (!cloud || !imageUrl.startsWith(base)) return;
    const path = imageUrl.slice(base.length).replace(/^v\d+\//, '');
    if (!path.startsWith(`${folder}/`)) return;
    const file = /^([\w-]+)(\.[a-z0-9]+)?$/i.exec(
      path.slice(folder.length + 1),
    );
    return file ? `${folder}/${file[1]}` : undefined;
  }

  /** Deletes one asset; unlike {@link deleteImage} it throws when it is not. */
  async deleteAsset(publicId: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const done = (
        error?: { http_code?: number },
        result?: { result?: string },
      ) => {
        if (
          !error &&
          (result?.result === 'ok' || result?.result === 'not found')
        ) {
          resolve();
        } else {
          reject(
            new Error(
              `Cloudinary did not delete the image${error?.http_code ? ` (HTTP ${error.http_code})` : ''}`,
            ),
          );
        }
      };
      // In a variable: the SDK honours `timeout`, its types do not list it.
      const options = {
        resource_type: 'image' as const,
        timeout: DELETE_TIMEOUT_MS,
      };
      void cloudinary.uploader.destroy(publicId, options, done);
    });
  }

  async uploadImage(
    file: Express.Multer.File,
    folder = 'products',
  ): Promise<string> {
    if (!file) {
      throw new BadRequestException('No file provided');
    }

    // Si está configurado modo fallback, usar almacenamiento local
    if (this.useLocalFallback) {
      return this.uploadLocal(file, folder);
    }

    // A failure is told, never hidden behind a local file: nothing serves those
    // to the browser, so the image would look saved and show broken.
    try {
      return await this.uploadCloudinary(file, folder);
    } catch (error) {
      recordProtectedDiagnostic({ boundary: 'image-upload' }, error);
      throw new ServiceUnavailableException(
        'No se pudo guardar la imagen. Inténtalo de nuevo; si sigue fallando, prueba con otra.',
      );
    }
  }

  private uploadCloudinary(
    file: Express.Multer.File,
    folder: string,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder,
          resource_type: 'auto',
          transformation: [{ quality: 'auto', fetch_format: 'auto' }],
        },
        (error, result) => {
          if (error) {
            reject(new ImageUploadError(error.http_code));
          } else if (result) {
            resolve(result.secure_url);
          } else {
            reject(new ImageUploadError());
          }
        },
      );

      streamifier.createReadStream(file.buffer).pipe(uploadStream);
    });
  }

  private uploadLocal(
    file: Express.Multer.File,
    folder: string,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      try {
        const ext = path.extname(file.originalname) || '.jpg';
        const filename = `${uuidv4()}${ext}`;
        const folderPath = path.join(this.localUploadPath, folder);

        if (!fs.existsSync(folderPath)) {
          fs.mkdirSync(folderPath, { recursive: true });
        }

        const filePath = path.join(folderPath, filename);
        fs.writeFileSync(filePath, file.buffer);

        // Retornar URL relativa
        resolve(`/uploads/${folder}/${filename}`);
      } catch (error) {
        reject(new BadRequestException('Error saving image locally'));
      }
    });
  }

  async deleteImage(imageUrl: string): Promise<void> {
    if (imageUrl.includes('/uploads/')) {
      // Es una imagen local
      const relativePath = imageUrl.replace('/uploads/', '');
      const filePath = path.join(this.localUploadPath, relativePath);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } else {
      // Es una imagen de Cloudinary
      const publicId = this.extractPublicId(imageUrl);
      await cloudinary.uploader.destroy(publicId);
    }
  }

  extractPublicId(imageUrl: string): string {
    const parts = imageUrl.split('/');
    const lastPart = parts[parts.length - 1];
    const publicId = lastPart.split('.')[0];
    return `${parts[parts.length - 2]}/${publicId}`;
  }
}
