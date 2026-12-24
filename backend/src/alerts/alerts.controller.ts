import {
  Body,
  Controller,
  Get,
  HttpCode,
  ParseEnumPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  AlertCategory,
  OrgRole,
  ProductStockAlertEventKind,
} from '@prisma/client';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt.strategy';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { OrganizationRequiredGuard } from '../common/guards/organization-required.guard';
import { AllowWhileOrganizationRestricted } from '../common/guards/organization-status.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { MarkAlertsReadDto } from './alerts.dto';
import { AlertsService } from './alerts.service';
import type {
  AlertRecordPage,
  OrgAlert,
  StockAlertHistoryPage,
} from './alerts.types';

/** Comma-separated `AlertCategory` names whose source could not be read. */
const UNAVAILABLE_HEADER = 'X-Alerts-Unavailable';

/**
 * The alert feed for the caller's organization.
 *
 * Every organization role is admitted because each one sees a subset: the service
 * filters by the same hierarchy the route guard applies, and a caller cannot ask
 * for another category by changing a parameter. The tenant comes from the token.
 */
@ApiTags('Alerts')
@ApiBearerAuth()
@Controller('alerts')
@UseGuards(JwtAuthGuard, RolesGuard, OrganizationRequiredGuard)
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Get()
  @Roles(OrgRole.ADMIN, OrgRole.CASHIER, OrgRole.INVENTORY_USER)
  @ApiOperation({ summary: 'Get the organization alert feed' })
  async list(
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OrgAlert[]> {
    const unavailable = new Set<AlertCategory>();
    const alerts = await this.alerts.list(user, unavailable);
    // A header, so the body stays the same array every reader already knows.
    if (unavailable.size > 0) {
      res.setHeader(UNAVAILABLE_HEADER, [...unavailable].join(','));
      res.append('Access-Control-Expose-Headers', UNAVAILABLE_HEADER);
    }
    return alerts;
  }

  /**
   * The stock-alert notification history for the caller's organization.
   *
   * Read-only and tenant-scoped; the roles are the two that already see stock
   * alerts, so the history never exposes a category the caller cannot see.
   */
  @Get('notifications')
  @Roles(OrgRole.ADMIN, OrgRole.INVENTORY_USER)
  @ApiOperation({ summary: 'Get the stock-alert notification history' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'kind', required: false, enum: ProductStockAlertEventKind })
  history(
    @CurrentUser() user: RequestUser,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('kind', new ParseEnumPipe(ProductStockAlertEventKind, { optional: true }))
    kind?: ProductStockAlertEventKind,
  ): Promise<StockAlertHistoryPage> {
    return this.alerts.history(
      user,
      page ? Number(page) : 1,
      limit ? Number(limit) : 20,
      kind,
    );
  }

  /**
   * Marks as read what this user saw. It is their own reading state, not the
   * organization's data, so a suspended or past-due organization keeps it too.
   */
  @Post('read')
  @HttpCode(204)
  @Roles(OrgRole.ADMIN, OrgRole.CASHIER, OrgRole.INVENTORY_USER)
  @AllowWhileOrganizationRestricted()
  @ApiOperation({ summary: 'Mark the notices a user saw as read' })
  markRead(
    @CurrentUser() user: RequestUser,
    @Body() body: MarkAlertsReadDto,
  ): Promise<void> {
    return this.alerts.markRead(user, body.notices);
  }

  /**
   * The history of every alert kind, for the roles of the notifications page;
   * each one gets only the kinds it sees in the bell.
   */
  @Get('history')
  @Roles(OrgRole.ADMIN, OrgRole.INVENTORY_USER)
  @ApiOperation({ summary: 'Get the alert history' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiQuery({ name: 'category', required: false, enum: AlertCategory })
  records(
    @CurrentUser() user: RequestUser,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('category', new ParseEnumPipe(AlertCategory, { optional: true }))
    category?: AlertCategory,
  ): Promise<AlertRecordPage> {
    return this.alerts.records(
      user,
      page ? Number(page) : 1,
      limit ? Number(limit) : 20,
      category,
    );
  }
}
