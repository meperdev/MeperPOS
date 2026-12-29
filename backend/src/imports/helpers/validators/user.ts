import type { RowError } from '../../engine/import-sheet-handler.interface';
import { findExcelError, normalizeText } from '../row-validator';
import { lookupLabel, valueLabels } from '../labels';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  validatePasswordPolicy,
} from '../../../common/validators/password.policy';

/**
 * Assignable organization roles: exactly the current OrgRole values. OWNER and
 * MEMBER no longer exist (the primary owner is an ADMIN membership with
 * isPrimaryOwner), so a row cannot ask for either of them.
 */
export const USER_ROLES = ['ADMIN', 'CASHIER', 'INVENTORY_USER'] as const;

export type UserRole = (typeof USER_ROLES)[number];

const ROLE_LABELS = valueLabels<UserRole>({
  ADMIN: ['Administrador', 'Admin'],
  CASHIER: ['Cajero'],
  INVENTORY_USER: ['Inventario', 'Bodega'],
});

/** Whether a cell names one of the roles. */
export const isRoleLabel = (written: string): boolean =>
  !!lookupLabel(ROLE_LABELS, written);

/** Role applied when a row does not specify one. */
export const DEFAULT_USER_ROLE: UserRole = 'CASHIER';

/** Printed on the sample row of older templates, so anyone can know it. */
const PUBLISHED_TEMPLATE_PASSWORD = 'ContrasenaSegura123';

/** Normalized user import data after validation. */
export interface UserImportData {
  email: string;
  password: string;
  name: string;
  role: UserRole;
}

export type UserValidationResult =
  | { ok: true; data: UserImportData }
  | { ok: false; error: RowError };

/** The shared policy decides; the importer words its answer in Spanish. */
function passwordPolicyError(password: string): string | null {
  if (!validatePasswordPolicy(password)) return null;
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Es muy corta. Escribe una de al menos ${PASSWORD_MIN_LENGTH} caracteres.`;
  }
  return password.length > PASSWORD_MAX_LENGTH
    ? `Es muy larga. Escribe una de máximo ${PASSWORD_MAX_LENGTH} caracteres.`
    : 'Es demasiado común. Escribe otra.';
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/**
 * Validates a single mapped Usuarios row before creation.
 *
 * Password strength is delegated to the shared {@link validatePasswordPolicy}
 * (minimum length plus a common/breached-password denylist) so the importer
 * enforces the exact same policy as the auth DTOs. bcrypt(12) hashing and the
 * nested `OrganizationUser` membership are applied downstream by
 * `UsersService.create`, which is the single creation path for users.
 */
export function validateUserRow(
  mapped: Record<string, unknown>,
): UserValidationResult {
  const excelError = findExcelError(mapped);
  if (excelError) {
    return { ok: false, error: excelError };
  }

  const email = normalizeText(mapped.email);
  const password = normalizeText(mapped.password);
  const name = normalizeText(mapped.name);
  const rawRole = normalizeText(mapped.role);

  const mappedData: Record<string, unknown> = {
    email,
    password,
    name,
    role: rawRole,
  };

  if (!email) {
    return {
      ok: false,
      error: {
        errorCode: 'EMPTY_EMAIL',
        message: 'Falta el correo. Escribe uno como nombre@dominio.com.',
        field: 'email',
        mappedData,
      },
    };
  }

  if (!isValidEmail(email)) {
    return {
      ok: false,
      error: {
        errorCode: 'INVALID_EMAIL',
        message: 'No es un correo válido. Escríbelo como nombre@dominio.com.',
        field: 'email',
        mappedData,
      },
    };
  }

  if (!password) {
    return {
      ok: false,
      error: {
        errorCode: 'EMPTY_PASSWORD',
        message: `Falta la contraseña. Escribe una de al menos ${PASSWORD_MIN_LENGTH} caracteres.`,
        field: 'password',
        mappedData,
      },
    };
  }

  const policyMessage =
    password === PUBLISHED_TEMPLATE_PASSWORD
      ? 'Es la de ejemplo de la plantilla y es pública. Escribe otra.'
      : passwordPolicyError(password);
  if (policyMessage) {
    return {
      ok: false,
      error: {
        errorCode: 'INVALID_PASSWORD',
        message: policyMessage,
        field: 'password',
        mappedData,
      },
    };
  }

  if (!name) {
    return {
      ok: false,
      error: {
        errorCode: 'EMPTY_NAME',
        message: 'Falta el nombre. Escribe cómo se llama la persona.',
        field: 'name',
        mappedData,
      },
    };
  }

  const role = rawRole ? lookupLabel(ROLE_LABELS, rawRole) : DEFAULT_USER_ROLE;

  if (!role) {
    return {
      ok: false,
      error: {
        errorCode: 'INVALID_ROLE',
        message:
          'No es un rol. Escribe Administrador, Cajero o Inventario, o deja la celda vacía.',
        field: 'role',
        mappedData: { ...mappedData },
      },
    };
  }

  return {
    ok: true,
    data: {
      email,
      password,
      name,
      role,
    },
  };
}
