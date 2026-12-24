import { PATH_METADATA } from '@nestjs/common/constants';
import { OrgRole, ProductStockAlertEventKind } from '@prisma/client';
import type { Response } from 'express';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { AlertsController } from './alerts.controller';
import type { AlertsService } from './alerts.service';

const user: RequestUser = {
  userId: 'u1',
  email: 'admin@org.demo',
  organizationId: 'org-1',
  role: OrgRole.ADMIN,
  tokenVersion: 0,
  isSuperAdmin: false,
};

describe('AlertsController', () => {
  it('is mounted at /alerts and serves GET /', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AlertsController)).toBe('alerts');
    expect(
      Reflect.getMetadata(PATH_METADATA, AlertsController.prototype.list),
    ).toBe('/');
  });

  it('admits every organization role, including inventory staff', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AlertsController.prototype.list,
    ) as OrgRole[];

    expect(roles).toEqual(
      expect.arrayContaining([
        OrgRole.ADMIN,
        OrgRole.CASHIER,
        OrgRole.INVENTORY_USER,
      ]),
    );
  });

  const response = () => {
    const res = { setHeader: jest.fn(), append: jest.fn() };
    return { res, asResponse: res as unknown as Response };
  };

  it('delegates to the service with the authenticated user', async () => {
    const alerts = {
      list: jest.fn().mockResolvedValue([{ id: 'stock:low' }]),
    } as unknown as AlertsService;
    const controller = new AlertsController(alerts);
    const { res, asResponse } = response();

    await expect(controller.list(user, asResponse)).resolves.toEqual([
      { id: 'stock:low' },
    ]);
    expect(alerts.list).toHaveBeenCalledWith(user, expect.any(Set));
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(res.append).not.toHaveBeenCalled();
  });

  it('names the unread categories in a header the browser may read', async () => {
    const alerts = {
      list: jest.fn((_user: RequestUser, unavailable: Set<string>) => {
        unavailable.add('loans').add('tasks');
        return Promise.resolve([]);
      }),
    } as unknown as AlertsService;
    const controller = new AlertsController(alerts);
    const { res, asResponse } = response();

    await expect(controller.list(user, asResponse)).resolves.toEqual([]);
    expect(res.setHeader).toHaveBeenCalledWith(
      'X-Alerts-Unavailable',
      'loans,tasks',
    );
    // Appended, so the headers the global CORS setup exposes stay exposed.
    expect(res.append).toHaveBeenCalledWith(
      'Access-Control-Expose-Headers',
      'X-Alerts-Unavailable',
    );
  });

  it('serves the notification history under /alerts/notifications', () => {
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        AlertsController.prototype.history,
      ),
    ).toBe('notifications');
    expect(
      Reflect.getMetadata(ROLES_KEY, AlertsController.prototype.history),
    ).toEqual(expect.arrayContaining([OrgRole.ADMIN, OrgRole.INVENTORY_USER]));
  });

  it('parses the history pagination and delegates it', async () => {
    const page = { data: [], meta: { total: 0, page: 3, limit: 10, totalPages: 0 } };
    const alerts = {
      history: jest.fn().mockResolvedValue(page),
    } as unknown as AlertsService;
    const controller = new AlertsController(alerts);

    await expect(controller.history(user, '3', '10')).resolves.toBe(page);
    expect(alerts.history).toHaveBeenCalledWith(user, 3, 10, undefined);

    await controller.history(
      user,
      '1',
      '20',
      ProductStockAlertEventKind.FAILED,
    );
    expect(alerts.history).toHaveBeenLastCalledWith(
      user,
      1,
      20,
      ProductStockAlertEventKind.FAILED,
    );
  });
});
