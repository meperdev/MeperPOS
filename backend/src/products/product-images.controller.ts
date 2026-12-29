import {
  BadRequestException,
  Body,
  CallHandler,
  Controller,
  ExecutionContext,
  HttpCode,
  HttpException,
  NestInterceptor,
  PayloadTooLargeException,
  Post,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { OrgRole } from '@prisma/client';
import { catchError, throwError } from 'rxjs';
import { JwtAuthGuard } from '../auth/jwt.strategy';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { OrganizationRequiredGuard } from '../common/guards/organization-required.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { AdminOrganizationInterceptor } from '../common/interceptors/admin-organization.interceptor';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import {
  MatchProductImagesDto,
  UploadProductImagesDto,
} from './dto/product-images.dto';
import { ProductImagesService } from './product-images.service';

/** Enforced while the body is received. */
const UPLOAD_LIMITS = {
  files: 10,
  fileSize: 5 * 1024 * 1024,
  fields: 2,
  fieldSize: 2048,
};

const TOO_LARGE =
  'La carga es demasiado grande: envía como máximo 10 fotos de 5 MB cada una por solicitud.';
const UPLOAD_SHAPE =
  'No se pudo leer la carga: envía de 1 a 10 fotos en el campo «files», en «productIds» un producto por cada una en el mismo orden y en «replace» true o false, sin otros campos.';
const MATCH_SHAPE =
  'Envía en «names» de 1 a 200 nombres de archivo de hasta 255 caracteres cada uno, sin otros campos.';

/** What multer says, as Nest hands it on: `<text>` or `<text> - <field>`. */
const MULTER_LIMIT =
  /^(File too large|Too many (files|fields|parts)|Field value too long)/;
const MULTER_MALFORMED = /^(Unexpected field|Field name|Multipart:)/;

/**
 * Says in Spanish what multer and the validation pipe answer in English: 413
 * for a limit, 400 with `shape`, what the route takes, for the rest.
 */
class SpanishAnswers implements NestInterceptor {
  constructor(private readonly shape: string) {}

  intercept(_context: ExecutionContext, next: CallHandler) {
    return next
      .handle()
      .pipe(catchError((error) => throwError(() => this.inSpanish(error))));
  }

  private inSpanish(error: unknown): unknown {
    if (!(error instanceof HttpException)) return error;
    if (MULTER_LIMIT.test(error.message)) {
      return new PayloadTooLargeException(TOO_LARGE);
    }
    const { code } = error.getResponse() as { code?: string };
    return code === 'VALIDATION_ERROR' || MULTER_MALFORMED.test(error.message)
      ? new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: this.shape,
        })
      : error;
  }
}

function readProductIds(written: string, files: number): string[] {
  let ids: unknown;
  try {
    ids = JSON.parse(written);
  } catch {
    ids = undefined;
  }
  if (
    !Array.isArray(ids) ||
    files === 0 ||
    ids.length !== files ||
    !ids.every((id): id is string => typeof id === 'string' && id !== '')
  ) {
    throw new BadRequestException(
      'Envía las fotos y en productIds un producto por cada una, en el mismo orden.',
    );
  }
  return ids;
}

@ApiTags('Products')
@Controller('products/images')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, OrganizationRequiredGuard)
@UseInterceptors(AdminOrganizationInterceptor)
export class ProductImagesController {
  constructor(private readonly images: ProductImagesService) {}

  @Post('match')
  @HttpCode(200)
  @Roles(OrgRole.ADMIN)
  @UseInterceptors(new SpanishAnswers(MATCH_SHAPE))
  @ApiOperation({ summary: 'Find the product of each photo name' })
  async match(
    @Body() dto: MatchProductImagesDto,
    @CurrentUser() user: RequestUser,
  ) {
    return {
      results: await this.images.match(dto.names, user.organizationId),
    };
  }

  @Post()
  @HttpCode(200)
  @Roles(OrgRole.ADMIN)
  @UseInterceptors(
    new SpanishAnswers(UPLOAD_SHAPE),
    FilesInterceptor('files', undefined, { limits: UPLOAD_LIMITS }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload up to 10 product photos' })
  async upload(
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Body() dto: UploadProductImagesDto,
    @CurrentUser() user: RequestUser,
  ) {
    const ids = readProductIds(dto.productIds, files?.length ?? 0);
    return {
      results: await this.images.saveMany(
        ids.map((productId, index) => ({
          productId,
          source: files![index].buffer,
        })),
        dto.replace === 'true',
        user,
      ),
    };
  }
}
