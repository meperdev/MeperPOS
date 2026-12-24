import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import type { PrismaService } from '../prisma/prisma.service';
import {
  ALERT_RECORDS_CRON,
  AlertRecordsScheduler,
} from './alert-records.scheduler';
import { AlertRecordsService } from './alert-records.service';
import type { AlertsService } from './alerts.service';

describe('AlertRecordsScheduler', () => {
  const scheduler = (scanAll: jest.Mock) =>
    new AlertRecordsScheduler({ scanAll } as unknown as AlertRecordsService);

  it('scans every five minutes', () => {
    expect(ALERT_RECORDS_CRON).toBe('*/5 * * * *');
    expect(
      Reflect.getMetadata(
        SCHEDULE_CRON_OPTIONS,
        AlertRecordsScheduler.prototype.handleScan,
      ),
    ).toEqual({ cronTime: ALERT_RECORDS_CRON });
  });

  it('skips a tick that lands while a scan is running', async () => {
    let release!: () => void;
    const gate = new Promise<{ failed: number }>((resolve) => {
      release = () => resolve({ failed: 0 });
    });
    const scanAll = jest.fn(() => gate);
    const job = scheduler(scanAll);

    const first = job.handleScan();
    await job.handleScan();
    expect(scanAll).toHaveBeenCalledTimes(1);

    release();
    await first;
    await job.handleScan();
    expect(scanAll).toHaveBeenCalledTimes(2);
  });

  it('never throws when the scan fails', async () => {
    const job = scheduler(jest.fn().mockRejectedValue(new Error('boom')));

    await expect(job.handleScan()).resolves.toBeUndefined();
  });
});

describe('AlertRecordsService.scanAll', () => {
  it('goes on to the next organization when one fails', async () => {
    const prisma = {
      organization: {
        findMany: jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }]),
      },
    };
    const service = new AlertRecordsService(
      prisma as unknown as PrismaService,
      {} as AlertsService,
    );
    const scan = jest
      .spyOn(service, 'scanOrganization')
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue();

    await expect(service.scanAll()).resolves.toEqual({ failed: 1 });

    expect(scan.mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
  });
});
