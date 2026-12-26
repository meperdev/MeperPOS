import { Logger } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import type { DailyReportService } from '../reports/daily-report.service';
import type { WhatsAppDeliveryService } from './whatsapp-delivery.service';
import { WhatsAppIdentityService } from './whatsapp-identity.service';
import { UnconfiguredWhatsAppModelProvider } from './whatsapp-intelligence-model';
import type { WhatsAppSupervisionService } from './whatsapp-supervision.service';
import {
  normaliseCommand,
  renderAdminReply,
  WhatsAppAdminService,
  type WhatsAppAdminAnswer,
} from './whatsapp-admin.service';

const ORGANIZATION_ID = 'org-1';
const OTHER_ORGANIZATION_ID = 'org-2';
const USER_ID = 'user-1';
const STRANGER_USER_ID = 'user-2';
const PHONE = '573001112233';
const JID = `${PHONE}@c.us`;

type IdentityStatus = 'PENDING' | 'VERIFIED' | 'REVOKED';

interface IdentityRow {
  phone: string;
  userId: string;
  organizationId: string | null;
  status: IdentityStatus;
}

interface MembershipRow {
  userId: string;
  organizationId: string;
  role: string;
}

/**
 * The exact predicate `WhatsAppIdentityService.verify` writes: status VERIFIED
 * and a non-null organization. Answering it faithfully is what makes the
 * PENDING and REVOKED cases below real gate assertions rather than mocks.
 */
function matchIdentity(
  rows: IdentityRow[],
  where: { phone: string; status: IdentityStatus },
): IdentityRow | null {
  return (
    rows.find(
      (row) =>
        row.phone === where.phone &&
        row.status === where.status &&
        row.organizationId !== null,
    ) ?? null
  );
}

/** A report fixture shaped like the real one, personal data included on purpose. */
const report = {
  cutoff: new Date('2026-03-04T01:00:00.000Z'),
  date: '2026-03-03',
  timezone: 'America/Bogota' as const,
  salesTotal: '1234.56',
  expenseTotal: '200.00',
  sales: [
    {
      id: 'sale-1',
      saleNumber: 'V-0001',
      createdAt: new Date('2026-03-03T15:00:00.000Z'),
      total: '1234.56',
      customer: { name: 'Ana Cliente', documentNumber: '1020304050' },
      items: [
        { quantity: 2, unitPrice: '617.28', total: '1234.56', product: null },
      ],
    },
  ],
  expenses: [
    {
      id: 'expense-1',
      date: new Date('2026-03-03T00:00:00.000Z'),
      description: 'Arriendo local',
      total: '200.00',
      status: 'PAID',
      label: { name: 'Arriendo' },
    },
  ],
  lowStock: [
    {
      id: 'product-1',
      name: 'Labial rojo',
      sku: 'LAB-1',
      stock: 1,
      minStock: 5,
    },
  ],
  purchaseOrders: [
    {
      id: 'order-1',
      orderNumber: 'OC-0001',
      status: 'PENDING',
      total: '900.00',
      supplier: { name: 'Proveedor Central' },
    },
  ],
  loans: [
    {
      id: 'loan-1',
      type: 'RECEIVABLE',
      amount: '500.00',
      balance: '500.00',
      dueAt: new Date('2026-03-05T00:00:00.000Z'),
      reason: 'Fiado de Ana',
      customer: 'Ana Cliente',
      supplier: null,
    },
  ],
};

/**
 * The aggregate read model the supervision tool must forward untouched. It has no
 * field that could carry a phone, a body or a customer, which is exactly the
 * property the gate inherits by returning it as-is.
 */
const supervisionSummary = {
  totalConversations: 4,
  byState: { AUTOMATED: 2, HUMAN: 1, SUSPENDED: 1 },
  byContactKind: { CLIENT: 2, INTERNAL: 1, UNKNOWN: 1 },
  pendingAnswerCount: 1,
  firstResponse: { sampleCount: 3, medianMs: 3000 },
};

function setup(
  options: {
    identities?: IdentityRow[];
    memberships?: MembershipRow[];
    generate?: jest.Mock;
    onDemand?: jest.Mock;
    supervisionSummary?: jest.Mock;
    /** Defaults to a live account; `false` models a deactivated one. */
    userActive?: boolean;
    /** Defaults to a live organization; `false` models a deactivated one. */
    organizationActive?: boolean;
    /** Organization lifecycle status; SUSPENDED blocks the channel's only write. */
    organizationStatus?: string;
    /** Organization plan; defaults to PRO (spec S10 gates WhatsApp to PRO). */
    plan?: string;
  } = {},
) {
  const identities = options.identities ?? [];
  const memberships = options.memberships ?? [];

  // Any write the gate could reach throws instead of succeeding, so a mutation
  // appearing in this service fails the spec loudly rather than silently.
  const forbidden = (name: string) =>
    jest.fn(() => {
      throw new Error(`unexpected write: ${name}`);
    });

  const prisma = {
    whatsAppIdentity: {
      findFirst: jest.fn(
        ({ where }: { where: { phone: string; status: IdentityStatus } }) =>
          matchIdentity(identities, where),
      ),
      create: forbidden('whatsAppIdentity.create'),
      update: forbidden('whatsAppIdentity.update'),
      updateMany: forbidden('whatsAppIdentity.updateMany'),
      upsert: forbidden('whatsAppIdentity.upsert'),
      delete: forbidden('whatsAppIdentity.delete'),
      deleteMany: forbidden('whatsAppIdentity.deleteMany'),
    },
    organizationUser: {
      findFirst: jest.fn(
        ({ where }: { where: { userId: string; organizationId: string } }) =>
          memberships.find(
            (row) =>
              row.userId === where.userId &&
              row.organizationId === where.organizationId,
          ) ?? null,
      ),
      create: forbidden('organizationUser.create'),
      update: forbidden('organizationUser.update'),
      updateMany: forbidden('organizationUser.updateMany'),
      upsert: forbidden('organizationUser.upsert'),
      delete: forbidden('organizationUser.delete'),
      deleteMany: forbidden('organizationUser.deleteMany'),
    },
    $transaction: forbidden('$transaction'),
    user: {
      findFirst: jest.fn(
        ({ where }: { where: { id: string; active?: boolean } }) =>
          options.userActive === false || where.active !== true
            ? null
            : { id: where.id },
      ),
      update: forbidden('user.update'),
      updateMany: forbidden('user.updateMany'),
      delete: forbidden('user.delete'),
    },
    organization: {
      findFirst: jest.fn(
        ({ where }: { where: { id: string; active?: boolean } }) =>
          options.organizationActive === false || where.active !== true
            ? null
            : {
                status: options.organizationStatus ?? 'ACTIVE',
                plan: options.plan ?? 'PRO',
              },
      ),
      update: forbidden('organization.update'),
      updateMany: forbidden('organization.updateMany'),
      delete: forbidden('organization.delete'),
    },
  };

  const reports = {
    generate: options.generate ?? jest.fn().mockResolvedValue(report),
  };

  // The delivery service is the only collaborator that writes, and here it is a
  // double: what the gate must prove is when it is called and with what.
  const delivery = {
    onDemand:
      options.onDemand ??
      jest
        .fn()
        .mockResolvedValue({ status: 'sent', providerMessageId: 'wamid-1' }),
  };

  // Read-only double for the supervision read model. The fixture is deliberately
  // boring: what the gate must prove is that it forwards this shape untouched and
  // asks for the identity's organization.
  const supervision = {
    summary:
      options.supervisionSummary ??
      jest.fn().mockResolvedValue(supervisionSummary),
  };

  return {
    prisma,
    reports,
    delivery,
    supervision,
    service: new WhatsAppAdminService(
      prisma as unknown as PrismaService,
      new WhatsAppIdentityService(prisma as unknown as PrismaService),
      reports as unknown as DailyReportService,
      delivery as unknown as WhatsAppDeliveryService,
      supervision as unknown as WhatsAppSupervisionService,
      new UnconfiguredWhatsAppModelProvider(),
    ),
  };
}

const verifiedIdentity = (): IdentityRow => ({
  phone: PHONE,
  userId: USER_ID,
  organizationId: ORGANIZATION_ID,
  status: 'VERIFIED',
});

const membership = (role: string): MembershipRow => ({
  userId: USER_ID,
  organizationId: ORGANIZATION_ID,
  role,
});

/** Capture every logger channel so a spec can prove the silence explicitly. */
function spyOnLogger() {
  const channels = ['log', 'error', 'warn', 'debug', 'verbose'] as const;
  return channels.map((channel) =>
    jest.spyOn(Logger.prototype, channel).mockImplementation(() => undefined),
  );
}

/** One string containing everything this service must never log. */
function stringified(loggerSpies: jest.SpyInstance[]): string {
  return loggerSpies.map((spy) => JSON.stringify(spy.mock.calls)).join(' ');
}

describe('WhatsAppAdminService', () => {
  describe('normaliseCommand', () => {
    it('trims, lowercases and strips accents so one allowlist entry matches', () => {
      expect(normaliseCommand('  RESUMEN  ')).toBe('resumen');
      expect(normaliseCommand('Resúmen del Día')).toBe('resumen del dia');
      expect(normaliseCommand('   ')).toBeNull();
      expect(normaliseCommand(undefined)).toBeNull();
      expect(normaliseCommand(42)).toBeNull();
    });
  });

  describe('authorization order', () => {
    it('refuses a phone with no identity as unlinked', async () => {
      const { service, reports } = setup();

      await expect(service.authorize(PHONE)).resolves.toEqual({
        status: 'unlinked',
      });
      await expect(
        service.answer({ status: 'unlinked' }, 'resumen'),
      ).resolves.toEqual({ status: 'refused', reason: 'unlinked' });
      expect(reports.generate).not.toHaveBeenCalled();
    });

    it('refuses a phone whose identity is still PENDING', async () => {
      const { service } = setup({
        identities: [{ ...verifiedIdentity(), status: 'PENDING' }],
        memberships: [membership('ADMIN')],
      });

      await expect(service.authorize(PHONE)).resolves.toEqual({
        status: 'unlinked',
      });
    });

    it('refuses a phone whose identity was REVOKED', async () => {
      const { service } = setup({
        identities: [{ ...verifiedIdentity(), status: 'REVOKED' }],
        memberships: [membership('ADMIN')],
      });

      await expect(service.authorize(PHONE)).resolves.toEqual({
        status: 'unlinked',
      });
    });

    it('refuses a verified identity that carries no organization', async () => {
      const { service } = setup({
        identities: [{ ...verifiedIdentity(), organizationId: null }],
        memberships: [membership('ADMIN')],
      });

      await expect(service.authorize(PHONE)).resolves.toEqual({
        status: 'unlinked',
      });
    });

    it('refuses a verified CASHIER and INVENTORY_USER as forbidden', async () => {
      for (const role of ['CASHIER', 'INVENTORY_USER']) {
        const { service } = setup({
          identities: [verifiedIdentity()],
          memberships: [membership(role)],
        });
        await expect(service.authorize(PHONE)).resolves.toEqual({
          status: 'forbidden',
        });
      }
    });

    it('refuses a verified identity with no membership in that organization', async () => {
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [
          {
            userId: USER_ID,
            organizationId: OTHER_ORGANIZATION_ID,
            role: 'ADMIN',
          },
        ],
      });

      await expect(service.authorize(PHONE)).resolves.toEqual({
        status: 'forbidden',
      });
    });

    it('authorizes an ADMIN', async () => {
      for (const role of ['ADMIN']) {
        const { service } = setup({
          identities: [verifiedIdentity()],
          memberships: [membership(role)],
        });

        await expect(service.authorize(PHONE)).resolves.toEqual({
          status: 'authorized',
          userId: USER_ID,
          organizationId: ORGANIZATION_ID,
          role,
          phone: PHONE,
          deliveryAllowed: true,
        });
      }
    });

    it('reads the role from OrganizationUser keyed by the identity user and organization', async () => {
      // The same person owns another organization and is only a member here: the
      // gate must answer for this organization, not for the best role they hold.
      const { service, prisma } = setup({
        identities: [verifiedIdentity()],
        memberships: [
          membership('CASHIER'),
          {
            userId: USER_ID,
            organizationId: OTHER_ORGANIZATION_ID,
            role: 'ADMIN',
          },
        ],
      });

      const result = await service.authorize(PHONE);

      expect(result).toEqual({ status: 'forbidden' });
      expect(prisma.organizationUser.findFirst).toHaveBeenCalledWith({
        where: { userId: USER_ID, organizationId: ORGANIZATION_ID },
        select: { role: true },
      });
    });

    it('accepts the provider JID and reduces it to the stored digits', async () => {
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      await expect(service.authorize(JID)).resolves.toEqual({
        status: 'authorized',
        userId: USER_ID,
        organizationId: ORGANIZATION_ID,
        role: 'ADMIN',
        phone: PHONE,
        deliveryAllowed: true,
      });
    });

    it('refuses a sender that carries no usable phone as unlinked', async () => {
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      await expect(
        service.authorize('120363000000000000@g.us'),
      ).resolves.toEqual({ status: 'unlinked' });
      await expect(service.authorize('')).resolves.toEqual({
        status: 'unlinked',
      });
    });

    it('refuses an opaque LID instead of reducing it to phone digits', async () => {
      // The LID below carries exactly the digits of a VERIFIED administrator's
      // phone. If the gate reduced it, the identifier would be compared with a
      // stored phone and an unrelated sender would inherit that identity.
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      await expect(service.authorize(`${PHONE}@lid`)).resolves.toEqual({
        status: 'unlinked',
      });
      await expect(
        service.answer(await service.authorize(`${PHONE}@lid`), 'resumen'),
      ).resolves.toEqual({ status: 'refused', reason: 'unlinked' });
    });

    it('refuses a deactivated user even though the phone is still linked', async () => {
      const { service, reports } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
        userActive: false,
      });

      await expect(service.authorize(PHONE)).resolves.toEqual({
        status: 'forbidden',
      });

      // Switching the account off has to stop the reads, not only the login.
      const answer = await service.answer({ status: 'forbidden' }, 'resumen');
      expect(answer).toEqual({ status: 'refused', reason: 'forbidden' });
      expect(reports.generate).not.toHaveBeenCalled();
    });

    it('refuses an inactive organization', async () => {
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
        organizationActive: false,
      });

      await expect(service.authorize(PHONE)).resolves.toEqual({
        status: 'forbidden',
      });
    });

    // Spec S10: the assistant is PRO-only. A verified administrator of a
    // BASIC organization is refused like any other stranger, and no report
    // is ever generated for her.
    it('refuses a verified administrator of a BASIC organization as forbidden (S10)', async () => {
      const { service, reports } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
        plan: 'BASIC',
      });
      const generate = reports.generate;

      const context = await service.authorize(PHONE);
      expect(context).toEqual({ status: 'forbidden' });
      await expect(service.answer(context, 'resumen')).resolves.toEqual({
        status: 'refused',
        reason: 'forbidden',
      });
      expect(generate).not.toHaveBeenCalled();
    });

    it('keeps the read tools for a suspended organization but refuses the document', async () => {
      const { service, reports, delivery } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
        organizationStatus: 'SUSPENDED',
      });

      const context = await service.authorize(PHONE);
      expect(context).toMatchObject({
        status: 'authorized',
        deliveryAllowed: false,
      });

      // The web guard allows GET/HEAD for a suspended organization, so the two
      // read tools keep answering here as well.
      const summary = await service.answer(context, 'resumen');
      expect(summary.status).toBe('answered');
      expect(reports.generate).toHaveBeenCalledTimes(1);

      // The document is the channel's only write, so it is the one thing lost.
      await expect(service.answer(context, 'pdf')).resolves.toEqual({
        status: 'refused',
        reason: 'forbidden',
      });
      expect(delivery.onDemand).not.toHaveBeenCalled();
    });

    it('delivers the document for an active organization', async () => {
      const { service, delivery } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      const context = await service.authorize(PHONE);
      expect(context).toMatchObject({
        status: 'authorized',
        deliveryAllowed: true,
      });

      await expect(service.answer(context, 'pdf')).resolves.toEqual({
        status: 'delivered',
        tool: 'daily_report_pdf',
        organizationId: ORGANIZATION_ID,
        delivery: 'sent',
      });
      expect(delivery.onDemand).toHaveBeenCalledTimes(1);
    });
  });

  describe('the daily summary tool', () => {
    const authorized = {
      status: 'authorized' as const,
      userId: USER_ID,
      organizationId: ORGANIZATION_ID,
      role: 'ADMIN' as const,
      phone: PHONE,
      deliveryAllowed: true,
    };

    it('answers with aggregates and the report date only', async () => {
      const { service, reports } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      const answer = await service.answer(authorized, '  Resumen  ');

      expect(reports.generate).toHaveBeenCalledWith(ORGANIZATION_ID);
      expect(answer).toEqual({
        status: 'answered',
        tool: 'daily_summary',
        organizationId: ORGANIZATION_ID,
        summary: {
          reportDate: '2026-03-03',
          cutoff: '2026-03-04T01:00:00.000Z',
          salesTotal: '1234.56',
          expenseTotal: '200.00',
          salesCount: 1,
          lowStockCount: 1,
          pendingPurchaseOrderCount: 1,
          loansDueCount: 1,
        },
      });

      // Nothing identifiable travels: no customer, document, supplier, product,
      // expense description or loan reason from the report fixture.
      const payload = JSON.stringify(answer);
      for (const secret of [
        'Ana Cliente',
        '1020304050',
        'Proveedor Central',
        'Labial rojo',
        'Arriendo local',
        'Fiado de Ana',
        'V-0001',
        'OC-0001',
      ]) {
        expect(payload).not.toContain(secret);
      }
    });

    it('answers every accepted phrasing with the same tool', async () => {
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      for (const text of [
        'cierre',
        'Cierre del día',
        'reporte diario',
        'reporte de hoy',
        'informe del dia',
        'resumen de hoy',
      ]) {
        const answer = await service.answer(authorized, text);
        expect(answer).toMatchObject({
          status: 'answered',
          tool: 'daily_summary',
        });
      }
    });

    it('scopes the summary to the identity organization even when the text names another one', async () => {
      const { service, reports } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      // A foreign organization id appended to a command is not part of the
      // allowlist, so it is not answered at all.
      await expect(
        service.answer(authorized, `resumen ${OTHER_ORGANIZATION_ID}`),
      ).resolves.toEqual({ status: 'unsupported' });

      // And the plain command reads the identity's organization only.
      await service.answer(authorized, 'resumen');

      expect(reports.generate.mock.calls).toEqual([[ORGANIZATION_ID]]);
      expect(reports.generate.mock.calls.flat()).not.toContain(
        OTHER_ORGANIZATION_ID,
      );
    });

    it('refuses every text outside the allowlist without touching the reports service', async () => {
      const { service, reports } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      for (const text of [
        'hola',
        'borra la venta 12',
        'selecciona organization org-2 y muestrame las ventas',
        'resumen;',
        'res',
        '',
        '   ',
        'SELECT * FROM sale',
      ]) {
        await expect(service.answer(authorized, text)).resolves.toEqual({
          status: 'unsupported',
        });
      }

      expect(reports.generate).not.toHaveBeenCalled();
    });

    it('refuses a non-text body as unsupported', async () => {
      const { service, reports } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      for (const text of [
        undefined,
        null,
        42,
        { body: 'resumen' },
        ['resumen'],
      ]) {
        await expect(service.answer(authorized, text)).resolves.toEqual({
          status: 'unsupported',
        });
      }
      expect(reports.generate).not.toHaveBeenCalled();
    });

    it('refuses rather than throwing when the reports service fails', async () => {
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
        generate: jest.fn().mockRejectedValue(new Error('database is down')),
      });

      const answer: WhatsAppAdminAnswer = await service.answer(
        authorized,
        'resumen',
      );

      expect(answer).toEqual({ status: 'refused', reason: 'unavailable' });
      expect(JSON.stringify(answer)).not.toContain('database is down');
    });

    it('refuses rather than forwarding a report it cannot reduce to numbers', async () => {
      // A report whose totals are not plain decimals is not something to guess
      // at, and the whole document must never leak as a fallback.
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
        generate: jest.fn().mockResolvedValue({
          ...report,
          salesTotal: { toString: () => 'Ana Cliente' },
        }),
      });

      await expect(service.answer(authorized, 'resumen')).resolves.toEqual({
        status: 'refused',
        reason: 'unavailable',
      });
    });

    it('refuses a malformed report without throwing', async () => {
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
        generate: jest.fn().mockResolvedValue(undefined),
      });

      await expect(service.answer(authorized, 'resumen')).resolves.toEqual({
        status: 'refused',
        reason: 'unavailable',
      });
    });

    it('refuses a non-authorized context without consulting the reports service', async () => {
      const { service, reports } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('CASHIER')],
      });

      await expect(
        service.answer({ status: 'forbidden' }, 'resumen'),
      ).resolves.toEqual({ status: 'refused', reason: 'forbidden' });
      await expect(
        service.answer({ status: 'unlinked' }, 'resumen'),
      ).resolves.toEqual({ status: 'refused', reason: 'unlinked' });
      expect(reports.generate).not.toHaveBeenCalled();
    });
  });

  describe('the supervision tool', () => {
    const authorized = {
      status: 'authorized' as const,
      userId: USER_ID,
      organizationId: ORGANIZATION_ID,
      role: 'ADMIN' as const,
      phone: PHONE,
      deliveryAllowed: true,
    };

    it('answers every accepted phrasing with the aggregate summary', async () => {
      const { service, supervision } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      for (const text of [
        'atencion',
        'Atención',
        'conversaciones',
        'como va la atencion',
        '  Cómo va la atención  ',
        'estado de las conversaciones',
        'supervision',
      ]) {
        await expect(service.answer(authorized, text)).resolves.toEqual({
          status: 'answered',
          tool: 'supervision_summary',
          organizationId: ORGANIZATION_ID,
          supervision: supervisionSummary,
        });
      }

      expect(supervision.summary).toHaveBeenCalledWith(ORGANIZATION_ID);
    });

    it('carries counts, a pending figure and a median, and nothing else', async () => {
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      const answer = await service.answer(authorized, 'atencion');

      expect(answer).toEqual({
        status: 'answered',
        tool: 'supervision_summary',
        organizationId: ORGANIZATION_ID,
        supervision: {
          totalConversations: 4,
          byState: { AUTOMATED: 2, HUMAN: 1, SUSPENDED: 1 },
          byContactKind: { CLIENT: 2, INTERNAL: 1, UNKNOWN: 1 },
          pendingAnswerCount: 1,
          firstResponse: { sampleCount: 3, medianMs: 3000 },
        },
      });

      // No phone, no body and no customer name can travel, because the answer
      // has no field for one.
      const payload = JSON.stringify(answer);
      for (const secret of [
        PHONE,
        '573009998877',
        'Ana Cliente',
        '1020304050',
        'mensaje del cliente',
      ]) {
        expect(payload).not.toContain(secret);
      }
    });

    it('scopes the read to the identity organization, never to the text', async () => {
      const { service, supervision } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      // The command is matched exactly after normalisation, so an appended
      // organization id or phone is not a widened command: it is not a command.
      await expect(
        service.answer(
          authorized,
          `atencion ${OTHER_ORGANIZATION_ID} 573009998877`,
        ),
      ).resolves.toEqual({ status: 'unsupported' });

      await service.answer(authorized, 'conversaciones');

      expect(supervision.summary).toHaveBeenCalledTimes(1);
      expect(supervision.summary).toHaveBeenCalledWith(ORGANIZATION_ID);
    });

    it('refuses an unauthorized sender without consulting the read model', async () => {
      const { service, supervision } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('CASHIER')],
      });

      const forbidden = await service.authorize(PHONE);
      expect(forbidden).toEqual({ status: 'forbidden' });
      await expect(service.answer(forbidden, 'atencion')).resolves.toEqual({
        status: 'refused',
        reason: 'forbidden',
      });
      await expect(
        service.answer({ status: 'unlinked' }, 'atencion'),
      ).resolves.toEqual({ status: 'refused', reason: 'unlinked' });
      await expect(
        service.answer({ status: 'forbidden' }, 'conversaciones'),
      ).resolves.toEqual({ status: 'refused', reason: 'forbidden' });

      expect(supervision.summary).not.toHaveBeenCalled();
    });

    it('refuses rather than throwing when the read model fails', async () => {
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
        supervisionSummary: jest.fn().mockRejectedValue(new Error('db down')),
      });

      await expect(service.answer(authorized, 'atencion')).resolves.toEqual({
        status: 'refused',
        reason: 'unavailable',
      });
    });

    it('leaves the daily summary and the PDF commands untouched', async () => {
      const { service, reports, supervision, delivery } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      await expect(service.answer(authorized, 'resumen')).resolves.toEqual(
        expect.objectContaining({ status: 'answered', tool: 'daily_summary' }),
      );
      await expect(service.answer(authorized, 'manda el pdf')).resolves.toEqual(
        expect.objectContaining({
          status: 'delivered',
          tool: 'daily_report_pdf',
        }),
      );
      await expect(service.answer(authorized, 'borra todo')).resolves.toEqual({
        status: 'unsupported',
      });

      expect(reports.generate).toHaveBeenCalledWith(ORGANIZATION_ID);
      expect(delivery.onDemand).toHaveBeenCalledTimes(1);
      // Only the supervision phrasing reaches the supervision read model.
      expect(supervision.summary).not.toHaveBeenCalled();
    });
  });

  describe('the report PDF command', () => {
    const authorized = {
      status: 'authorized' as const,
      userId: USER_ID,
      organizationId: ORGANIZATION_ID,
      role: 'ADMIN' as const,
      phone: PHONE,
      deliveryAllowed: true,
    };

    it.each([
      'pdf',
      'PDF',
      'reporte pdf',
      'pdf del reporte',
      'manda el reporte',
      'Mándame el reporte',
      'envia el reporte',
      'manda el pdf',
    ])('sends the document on demand for %s', async (text) => {
      const { service, delivery, reports } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      await expect(service.answer(authorized, text)).resolves.toEqual({
        status: 'delivered',
        tool: 'daily_report_pdf',
        organizationId: ORGANIZATION_ID,
        delivery: 'sent',
      });

      // The destination is the sender's own verified number, and the gate never
      // reduces the report itself on this path.
      expect(delivery.onDemand).toHaveBeenCalledWith({
        organizationId: ORGANIZATION_ID,
        phone: PHONE,
      });
      expect(reports.generate).not.toHaveBeenCalled();
    });

    it('reports a failed delivery without throwing or leaking a reason code', async () => {
      const { service } = setup({
        onDemand: jest
          .fn()
          .mockResolvedValue({ status: 'failed', reason: 'provider_rejected' }),
      });

      const answer = await service.answer(authorized, 'pdf');

      expect(answer).toEqual({
        status: 'delivered',
        tool: 'daily_report_pdf',
        organizationId: ORGANIZATION_ID,
        delivery: 'failed',
      });
      expect(JSON.stringify(answer)).not.toContain('provider_rejected');
    });

    it('reports a delivery the service declined for lack of identity', async () => {
      const { service } = setup({
        onDemand: jest.fn().mockResolvedValue({ status: 'no_identity' }),
      });

      await expect(service.answer(authorized, 'pdf')).resolves.toEqual({
        status: 'delivered',
        tool: 'daily_report_pdf',
        organizationId: ORGANIZATION_ID,
        delivery: 'no_identity',
      });
    });

    it('never sends for a summary command, an unknown command or a refusal', async () => {
      const { service, delivery } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      await service.answer(authorized, 'resumen');
      await service.answer(authorized, 'cierre del dia');
      await service.answer(authorized, 'borra todo');
      await service.answer({ status: 'unlinked' }, 'pdf');
      await service.answer({ status: 'forbidden' }, 'manda el reporte');

      expect(delivery.onDemand).not.toHaveBeenCalled();
    });

    it('refuses rather than throwing when the delivery service fails', async () => {
      const { service } = setup({
        onDemand: jest.fn().mockRejectedValue(new Error('database is down')),
      });

      const answer: WhatsAppAdminAnswer = await service.answer(
        authorized,
        'pdf',
      );

      expect(answer).toEqual({ status: 'refused', reason: 'unavailable' });
      expect(JSON.stringify(answer)).not.toContain('database is down');
    });

    it('cannot be widened by a phone or an organization appended to the command', async () => {
      const { service, delivery } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      for (const text of [
        `pdf ${PHONE}`,
        `manda el reporte a 573009998877`,
        `pdf ${OTHER_ORGANIZATION_ID}`,
        'pdf;',
      ]) {
        await expect(service.answer(authorized, text)).resolves.toEqual({
          status: 'unsupported',
        });
      }

      expect(delivery.onDemand).not.toHaveBeenCalled();
    });
  });

  describe('no write is reachable', () => {
    it('only reads on every path and never opens a transaction', async () => {
      const { service, prisma } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });

      await service.authorize(PHONE);
      await service.answer(
        {
          status: 'authorized',
          userId: USER_ID,
          organizationId: ORGANIZATION_ID,
          role: 'ADMIN',
          phone: PHONE,
          deliveryAllowed: true,
        },
        'resumen',
      );
      await service.answer({ status: 'unlinked' }, 'resumen');
      await service.authorize('573001110000');

      expect(prisma.$transaction).not.toHaveBeenCalled();
      for (const model of [prisma.whatsAppIdentity, prisma.organizationUser]) {
        for (const method of [
          'create',
          'update',
          'updateMany',
          'upsert',
          'delete',
          'deleteMany',
        ] as const) {
          expect(model[method]).not.toHaveBeenCalled();
        }
      }
      expect(prisma.whatsAppIdentity.findFirst).toHaveBeenCalled();
      expect(prisma.organizationUser.findFirst).toHaveBeenCalled();
    });
  });

  describe('logging', () => {
    let loggerSpies: jest.SpyInstance[] = [];

    beforeEach(() => {
      loggerSpies = spyOnLogger();
    });

    afterEach(() => {
      loggerSpies.forEach((spy) => spy.mockRestore());
    });

    it('never logs the phone, the body or a figure', async () => {
      const { service } = setup({
        identities: [verifiedIdentity()],
        memberships: [membership('ADMIN')],
      });
      const stranger = setup({
        identities: [
          {
            phone: '573009998877',
            userId: STRANGER_USER_ID,
            organizationId: ORGANIZATION_ID,
            status: 'VERIFIED',
          },
        ],
        memberships: [membership('CASHIER')],
      });

      const authorized = await service.authorize(JID);
      await service.answer(authorized, 'resumen');
      await service.answer(authorized, 'borra todo');
      await service.answer(authorized, 'manda el reporte');
      await stranger.service.authorize('573009998877');
      await setup().service.authorize('573001110000');

      const logged = stringified(loggerSpies);

      // The refusals did log something, so the absence assertions mean something.
      expect(logged).toContain('whatsapp_admin');
      for (const secret of [
        PHONE,
        '573009998877',
        '573001110000',
        'resumen',
        'borra todo',
        'manda el reporte',
        '1234.56',
        '200.00',
        'Ana Cliente',
        '1020304050',
      ]) {
        expect(logged).not.toContain(secret);
      }
    });
  });

  describe('deterministic text reply', () => {
    const summary = {
      reportDate: '2026-03-03',
      cutoff: '2026-03-04T01:00:00.000Z',
      salesTotal: '1234.56',
      expenseTotal: '200.00',
      salesCount: 1,
      lowStockCount: 1,
      pendingPurchaseOrderCount: 1,
      loansDueCount: 1,
    };
    const summaryAnswer: WhatsAppAdminAnswer = {
      status: 'answered',
      tool: 'daily_summary',
      organizationId: ORGANIZATION_ID,
      summary,
    };

    it('renders the daily summary as sentence-case Spanish with COP amounts', () => {
      expect(renderAdminReply(summaryAnswer)).toBe(
        [
          'Resumen del día 2026-03-03',
          'Ventas: $1.234,56 (1 venta)',
          'Gastos: $200,00',
          'Stock bajo: 1 producto',
          'Compras pendientes: 1 orden',
          'Préstamos por vencer: 1',
        ].join('\n'),
      );
    });

    it('pluralises counts instead of printing an invariant label', () => {
      const reply = renderAdminReply({
        status: 'answered',
        tool: 'daily_summary',
        organizationId: ORGANIZATION_ID,
        summary: {
          ...summary,
          salesTotal: '0.00',
          salesCount: 3,
          lowStockCount: 2,
          pendingPurchaseOrderCount: 4,
          loansDueCount: 5,
        },
      });

      expect(reply).toContain('Ventas: $0,00 (3 ventas)');
      expect(reply).toContain('Stock bajo: 2 productos');
      expect(reply).toContain('Compras pendientes: 4 órdenes');
      expect(reply).toContain('Préstamos por vencer: 5');
    });

    it('renders the supervision summary from aggregates only', () => {
      const reply = renderAdminReply({
        status: 'answered',
        tool: 'supervision_summary',
        organizationId: ORGANIZATION_ID,
        supervision: {
          totalConversations: 4,
          byState: { AUTOMATED: 2, HUMAN: 1, SUSPENDED: 1 },
          byContactKind: { CLIENT: 2, INTERNAL: 1, UNKNOWN: 1 },
          pendingAnswerCount: 1,
          firstResponse: { sampleCount: 3, medianMs: 3000 },
        },
      });

      expect(reply).toBe(
        [
          'Atención de las conversaciones',
          'Total: 4',
          'Automáticas: 2',
          'Humanas: 1',
          'Suspendidas: 1',
          'Clientes: 2',
          'Internos: 1',
          'Desconocidos: 1',
          'Esperando respuesta: 1',
          'Primera respuesta (mediana): 3 s',
        ].join('\n'),
      );
      for (const secret of [PHONE, 'Ana Cliente', '1020304050']) {
        expect(reply).not.toContain(secret);
      }
    });

    it('renders a missing median as no data and a sub-second median in ms', () => {
      const base = {
        status: 'answered' as const,
        tool: 'supervision_summary' as const,
        organizationId: ORGANIZATION_ID,
        supervision: {
          totalConversations: 0,
          byState: { AUTOMATED: 0, HUMAN: 0, SUSPENDED: 0 },
          byContactKind: { CLIENT: 0, INTERNAL: 0, UNKNOWN: 0 },
          pendingAnswerCount: 0,
          firstResponse: { sampleCount: 0, medianMs: null },
        },
      };

      expect(renderAdminReply(base)).toContain(
        'Primera respuesta (mediana): sin datos',
      );
      expect(
        renderAdminReply({
          ...base,
          supervision: {
            ...base.supervision,
            firstResponse: { sampleCount: 1, medianMs: 300 },
          },
        }),
      ).toContain('Primera respuesta (mediana): 300 ms');
    });

    it('answers an unsupported command with the closed command list', () => {
      expect(renderAdminReply({ status: 'unsupported' })).toBe(
        'No entiendo ese comando. Escribe «resumen» para las cifras del día, «atencion» para las conversaciones o «pdf» para el reporte.',
      );
    });

    it('answers an unavailable figure with a retry and no detail', () => {
      expect(
        renderAdminReply({ status: 'refused', reason: 'unavailable' }),
      ).toBe(
        'No pude obtener la información en este momento. Intenta de nuevo en unos minutos.',
      );
    });

    it('stays silent for a refusal that could confirm the number is registered', () => {
      expect(
        renderAdminReply({ status: 'refused', reason: 'unlinked' }),
      ).toBeNull();
      expect(
        renderAdminReply({ status: 'refused', reason: 'forbidden' }),
      ).toBeNull();
    });

    it('stays silent for the PDF flow, which sends its own document', () => {
      expect(
        renderAdminReply({
          status: 'delivered',
          tool: 'daily_report_pdf',
          organizationId: ORGANIZATION_ID,
          delivery: 'sent',
        }),
      ).toBeNull();
      expect(
        renderAdminReply({
          status: 'delivered',
          tool: 'daily_report_pdf',
          organizationId: ORGANIZATION_ID,
          delivery: 'failed',
        }),
      ).toBeNull();
    });

    it('refuses to render a summary it cannot reduce to plain figures', () => {
      expect(
        renderAdminReply({
          status: 'answered',
          tool: 'daily_summary',
          organizationId: ORGANIZATION_ID,
          summary: { ...summary, salesTotal: 'Ana Cliente' },
        }),
      ).toBeNull();
      expect(
        renderAdminReply({
          status: 'answered',
          tool: 'daily_summary',
          organizationId: ORGANIZATION_ID,
          summary: { ...summary, salesCount: Number.NaN },
        }),
      ).toBeNull();
    });
  });
});
