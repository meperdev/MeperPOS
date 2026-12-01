import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { OrgRole } from '@prisma/client';
import { JwtStrategy } from './jwt.strategy';
import { PrismaService } from '../prisma/prisma.service';

describe('JwtStrategy', () => {
  let strategy: JwtStrategy;

  const mockPrisma = {
    user: {
      findUnique: jest.fn(),
    },
    organizationUser: {
      findFirst: jest.fn(),
    },
    organization: {
      findUnique: jest.fn(),
    },
    refreshToken: {
      findFirst: jest.fn(),
    },
  };

  const mockConfigService = {
    getOrThrow: jest.fn().mockReturnValue('test-secret'),
  };

  const liveSession = { id: 'rt-live' };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JwtStrategy,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    strategy = module.get<JwtStrategy>(JwtStrategy);

    // Default: the session family behind the payload still has a live row, so
    // each case below exercises only the branch it names.
    mockPrisma.refreshToken.findFirst.mockResolvedValue(liveSession);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(strategy).toBeDefined();
  });

  describe('validate', () => {
    const payload = {
      sub: 'user-1',
      email: 'test@example.com',
      tokenVersion: 1,
      organizationId: 'org-1',
      role: OrgRole.ADMIN,
      sessionId: 'family-1',
    };

    it('should throw UnauthorizedException when user is not found', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(strategy.validate(payload)).rejects.toThrow(
        new UnauthorizedException('User not found or inactive'),
      );
    });

    it('should throw UnauthorizedException when user is inactive', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        active: false,
        tokenVersion: 1,
      });

      await expect(strategy.validate(payload)).rejects.toThrow(
        new UnauthorizedException('User not found or inactive'),
      );
    });

    it('should throw UnauthorizedException when tokenVersion does not match', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        active: true,
        tokenVersion: 2,
      });

      await expect(strategy.validate(payload)).rejects.toThrow(
        new UnauthorizedException('Token revoked'),
      );
    });

    it('should throw UnauthorizedException when organization membership not found', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        active: true,
        tokenVersion: 1,
      });
      mockPrisma.organizationUser.findFirst.mockResolvedValue(null);

      await expect(strategy.validate(payload)).rejects.toThrow(
        new UnauthorizedException('Organization membership not found'),
      );
    });

    it('should return RequestUser when all validations pass', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        active: true,
        tokenVersion: 1,
      });
      mockPrisma.organizationUser.findFirst.mockResolvedValue({
        id: 'ou-1',
        userId: 'user-1',
        organizationId: 'org-1',
        role: OrgRole.ADMIN,
      });
      mockPrisma.organization.findUnique.mockResolvedValue({
        status: 'ACTIVE',
      });

      const result = await strategy.validate(payload);

      expect(result).toEqual({
        userId: 'user-1',
        email: 'test@example.com',
        organizationId: 'org-1',
        role: OrgRole.ADMIN,
        tokenVersion: 1,
        isSuperAdmin: false,
        orgStatus: 'ACTIVE',
      });

      expect(mockPrisma.organizationUser.findFirst).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          organizationId: 'org-1',
        },
      });
    });

    it('should preserve CASHIER role without mapping', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        active: true,
        tokenVersion: 1,
      });
      mockPrisma.organizationUser.findFirst.mockResolvedValue({
        id: 'ou-1',
        userId: 'user-1',
        organizationId: 'org-1',
        role: OrgRole.CASHIER,
      });
      mockPrisma.organization.findUnique.mockResolvedValue({
        status: 'ACTIVE',
      });

      const result = await strategy.validate(payload);

      expect(result.role).toBe(OrgRole.CASHIER);
      expect(result.orgStatus).toBe('ACTIVE');
    });

    it('should bypass org lookup for SuperAdmin', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-sa',
        email: 'admin@sistema.com',
        active: true,
        tokenVersion: 1,
        isSuperAdmin: true,
      });

      const result = await strategy.validate({
        sub: 'user-sa',
        email: 'admin@sistema.com',
        tokenVersion: 1,
        organizationId: null,
        role: 'SUPER_ADMIN',
        sessionId: 'family-sa',
      });

      expect(result).toEqual({
        userId: 'user-sa',
        email: 'admin@sistema.com',
        organizationId: undefined,
        role: 'SUPER_ADMIN',
        tokenVersion: 1,
        isSuperAdmin: true,
      });

      expect(mockPrisma.organizationUser.findFirst).not.toHaveBeenCalled();
    });

    it('refuses a token without a session claim before any database lookup (spec S1 rollout)', async () => {
      const legacyPayload = {
        sub: 'user-1',
        email: 'test@example.com',
        tokenVersion: 1,
        organizationId: 'org-1',
        role: OrgRole.ADMIN,
      };

      await expect(strategy.validate(legacyPayload)).rejects.toThrow(
        new UnauthorizedException(
          'Invalid token: missing session claim. Please log in again.',
        ),
      );

      // Fail closed: no unchecked compatibility path, no work done for it.
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.refreshToken.findFirst).not.toHaveBeenCalled();
    });

    it('checks the liveness of the token own session family, bound to its user', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        active: true,
        tokenVersion: 1,
      });
      mockPrisma.organizationUser.findFirst.mockResolvedValue({
        id: 'ou-1',
        userId: 'user-1',
        organizationId: 'org-1',
        role: OrgRole.ADMIN,
      });
      mockPrisma.organization.findUnique.mockResolvedValue({
        status: 'ACTIVE',
      });

      await strategy.validate(payload);

      const where = mockPrisma.refreshToken.findFirst.mock.calls[0][0].where;
      expect(where).toMatchObject({
        familyId: 'family-1',
        userId: 'user-1',
        revokedAt: null,
      });
      expect(where.expiresAt?.gt).toBeInstanceOf(Date);
    });

    it('refuses an access token whose session family has no live row (spec S1)', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        active: true,
        tokenVersion: 1,
      });
      mockPrisma.refreshToken.findFirst.mockResolvedValue(null);

      await expect(strategy.validate(payload)).rejects.toThrow(
        new UnauthorizedException('Token revoked: session has ended'),
      );
      expect(mockPrisma.organizationUser.findFirst).not.toHaveBeenCalled();
    });

    it('applies the session check to SuperAdmin tokens too', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-sa',
        email: 'admin@sistema.com',
        active: true,
        tokenVersion: 0,
        isSuperAdmin: true,
      });
      mockPrisma.refreshToken.findFirst.mockResolvedValue(null);

      await expect(
        strategy.validate({
          sub: 'user-sa',
          email: 'admin@sistema.com',
          tokenVersion: 0,
          organizationId: null,
          role: 'SUPER_ADMIN',
          sessionId: 'family-sa',
        }),
      ).rejects.toThrow(
        new UnauthorizedException('Token revoked: session has ended'),
      );
    });
  });
});
