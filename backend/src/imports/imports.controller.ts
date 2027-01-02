import {
  Body,
  Controller,
  Get,
  HttpStatus,
  NotFoundException,
  Param,
  ParseFilePipeBuilder,
  Post,
  Request,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { OrgRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt.strategy';
import { RolesGuard } from '../common/guards/roles.guard';
import { OrganizationRequiredGuard } from '../common/guards/organization-required.guard';
import { AdminOrganizationInterceptor } from '../common/interceptors/admin-organization.interceptor';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { ImportsService } from './imports.service';
import { MultiSheetImportService } from './multi-sheet-import.service';
import { TemplateService } from './template.service';
import {
  RetryImportRowDto,
  ImportJobStatusResponseDto,
  ImportPreviewDto,
  ImportStartedDto,
  ConfirmImportDto,
} from './dto/import.dto';

/** The upload of the multi-sheet routes: same field, same limit. */
const multiSheetFilePipe = () =>
  new ParseFilePipeBuilder()
    .addMaxSizeValidator({ maxSize: 5 * 1024 * 1024 })
    .build({
      fileIsRequired: true,
      errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY,
    });

const MULTI_SHEET_FILE_BODY = {
  schema: {
    type: 'object',
    required: ['file'],
    properties: { file: { type: 'string', format: 'binary' } },
  },
};

@ApiTags('Imports')
@Controller('imports')
@UseGuards(JwtAuthGuard, RolesGuard, OrganizationRequiredGuard)
@UseInterceptors(AdminOrganizationInterceptor)
@ApiBearerAuth()
export class ImportsController {
  constructor(
    private readonly importsService: ImportsService,
    private readonly multiSheetImportService: MultiSheetImportService,
    private readonly templateService: TemplateService,
  ) {}

  @Get('products/template')
  @Roles(OrgRole.ADMIN)
  @ApiOperation({ summary: 'Download products import template' })
  async downloadTemplate(@Res() res: any): Promise<void> {
    return this.importsService.downloadTemplate(res);
  }

  @Post('products')
  @Roles(OrgRole.ADMIN)
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @ApiOperation({ summary: 'Upload inventory migration file (.xlsx / .csv)' })
  async startProductsImport(
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addMaxSizeValidator({ maxSize: 5 * 1024 * 1024 })
        .build({
          fileIsRequired: true,
          errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY,
        }),
    )
    file: Express.Multer.File,
    @CurrentUser() user: RequestUser,
    @Request() req: { requestId?: string } = {},
  ): Promise<any> {
    return this.importsService.startProductsImport(
      file,
      user.userId,
      user.organizationId,
      ...(req.requestId ? [req.requestId] : []),
    );
  }

  @Get('full-template')
  @Roles(OrgRole.ADMIN)
  @ApiOperation({ summary: 'Download multi-sheet import template' })
  async downloadFullTemplate(@Res() res: any): Promise<void> {
    return this.templateService.downloadTemplate(res);
  }

  @Post('full')
  @Roles(OrgRole.ADMIN)
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiBody(MULTI_SHEET_FILE_BODY)
  @ApiOperation({ summary: 'Upload multi-sheet Excel file (.xlsx)' })
  async startFullImport(
    @UploadedFile(multiSheetFilePipe())
    file: Express.Multer.File,
    @CurrentUser() user: RequestUser,
    @Request() req: { requestId?: string } = {},
  ): Promise<any> {
    return this.multiSheetImportService.startFullImport(
      file,
      user.userId,
      user.organizationId,
      user.role,
      ...(req.requestId ? [req.requestId] : []),
    );
  }

  @Post('full/preview')
  @Roles(OrgRole.ADMIN)
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiBody(MULTI_SHEET_FILE_BODY)
  @ApiCreatedResponse({ type: ImportPreviewDto })
  @ApiOperation({
    summary: 'Preview a multi-sheet file without writing anything',
  })
  async previewFullImport(
    @UploadedFile(multiSheetFilePipe())
    file: Express.Multer.File,
    @CurrentUser() user: RequestUser,
    @Request() req: { requestId?: string } = {},
  ): Promise<ImportPreviewDto> {
    return this.multiSheetImportService.startPreview(
      file,
      user.userId,
      user.organizationId,
      user.role,
      ...(req.requestId ? [req.requestId] : []),
    );
  }

  @Post(':jobId/confirm')
  @Roles(OrgRole.ADMIN)
  @ApiCreatedResponse({ type: ImportStartedDto })
  @ApiOperation({ summary: 'Start a previewed import' })
  confirmImport(
    @Param('jobId') jobId: string,
    @CurrentUser() user: RequestUser,
    @Body() dto?: ConfirmImportDto,
  ): Promise<ImportStartedDto> {
    return this.multiSheetImportService.confirmImport(
      jobId,
      user.userId,
      user.organizationId,
      user.role,
      ...(dto?.products ? [{ products: dto.products, actor: user }] : []),
    );
  }

  @Get(':jobId/status')
  @Roles(OrgRole.ADMIN)
  @ApiOkResponse({ type: ImportJobStatusResponseDto })
  @ApiOperation({ summary: 'Get import job status for polling' })
  getImportStatus(
    @Param('jobId') jobId: string,
    @Request() req: { user: RequestUser },
  ): any {
    const { userId, organizationId } = req.user;
    try {
      return this.importsService.getImportStatus(jobId, userId, organizationId);
    } catch (error) {
      if (error instanceof NotFoundException) {
        return this.multiSheetImportService.getImportStatus(
          jobId,
          userId,
          organizationId,
        );
      }
      throw error;
    }
  }

  @Post(':jobId/retry-images')
  @Roles(OrgRole.ADMIN)
  @ApiOkResponse({ type: ImportJobStatusResponseDto })
  @ApiOperation({ summary: 'Run the failed photos of an import again' })
  retryImages(
    @Param('jobId') jobId: string,
    @CurrentUser() user: RequestUser,
  ): any {
    return this.multiSheetImportService.retryImages(
      jobId,
      user.userId,
      user.organizationId,
    );
  }

  @Post(':jobId/retry-row')
  @Roles(OrgRole.ADMIN)
  @ApiOkResponse({ type: ImportJobStatusResponseDto })
  @ApiOperation({ summary: 'Retry a failed row with corrected data' })
  async retryImportRow(
    @Param('jobId') jobId: string,
    @Body() dto: RetryImportRowDto,
    @CurrentUser() user: RequestUser,
  ): Promise<any> {
    const { userId, organizationId } = user;

    if (dto.sheetId && dto.sheetId !== 'productos') {
      return this.multiSheetImportService.retryImportRow(
        jobId,
        userId,
        organizationId,
        {
          rowIndex: dto.rowIndex,
          sheetId: dto.sheetId,
          correctedData: dto.correctedData,
        },
        user.role,
      );
    }

    try {
      return await this.importsService.retryImportRow(
        jobId,
        userId,
        organizationId,
        dto,
      );
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;

      // A resolved row also returns 404. Only a missing job belongs on the
      // multi-sheet path; avoid building the full status on successful retries.
      try {
        this.importsService.getImportStatus(jobId, userId, organizationId);
      } catch (lookupError) {
        if (!(lookupError instanceof NotFoundException)) throw lookupError;
        return this.multiSheetImportService.retryImportRow(
          jobId,
          userId,
          organizationId,
          {
            rowIndex: dto.rowIndex,
            sheetId: dto.sheetId ?? 'productos',
            correctedData: dto.correctedData,
          },
          user.role,
        );
      }
      throw error;
    }
  }
}
