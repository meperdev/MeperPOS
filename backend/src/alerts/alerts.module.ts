import { Module } from '@nestjs/common';
import { PlanLimitsModule } from '../plan-limits/plan-limits.module';
import { WhatsAppModule } from '../whatsapp/whatsapp.module';
import { AlertRecordsScheduler } from './alert-records.scheduler';
import { AlertRecordsService } from './alert-records.service';
import { AlertsController } from './alerts.controller';
import { AlertsService } from './alerts.service';
import { StockAlertsScheduler } from './stock-alerts.scheduler';
import { StockAlertsService } from './stock-alerts.service';

/**
 * The alert feed, its history and the low-stock notification pipeline.
 *
 * The feed is tenant-scoped and keeps each user's read marks. The notification side owns the
 * `ProductStockAlert` episodes and the WhatsApp text delivery; it imports the
 * WhatsApp module for the central session and the text port instead of opening a
 * second provider client.
 */
@Module({
  imports: [PlanLimitsModule, WhatsAppModule],
  controllers: [AlertsController],
  providers: [
    AlertsService,
    AlertRecordsService,
    AlertRecordsScheduler,
    StockAlertsService,
    StockAlertsScheduler,
  ],
  exports: [AlertsService, StockAlertsService],
})
export class AlertsModule {}
