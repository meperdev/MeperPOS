import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AlertRecordsService } from './alert-records.service';

/** Every five minutes: time alone makes a loan or a task overdue. */
export const ALERT_RECORDS_CRON = '*/5 * * * *';

/**
 * Drives the history scan. One pass at a time, and it never throws: a failure is
 * logged and the next tick tries again.
 */
@Injectable()
export class AlertRecordsScheduler {
  private readonly logger = new Logger(AlertRecordsScheduler.name);
  private running = false;

  constructor(private readonly records: AlertRecordsService) {}

  @Cron(ALERT_RECORDS_CRON)
  async handleScan(): Promise<void> {
    if (this.running) {
      this.logger.log({
        event: 'alert_history_scan',
        outcome: 'skipped_overlap',
      });
      return;
    }

    this.running = true;
    try {
      const { failed } = await this.records.scanAll();
      this.logger.log({ event: 'alert_history_scan', failed });
    } catch (error) {
      this.logger.error({
        event: 'alert_history_scan',
        outcome: 'failed',
        reason: error instanceof Error ? error.name : 'unknown',
      });
    } finally {
      this.running = false;
    }
  }
}
