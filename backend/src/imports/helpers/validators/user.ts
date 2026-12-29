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
    return `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`;
  }
  return password.length > PASSWORD_MAX_LENGTH
    ? `La contraseña no puede superar ${PASSWORD_MAX_LENGTH} caracteres`
    : 'Esa contraseña es demasiado común. Elige otra.';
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
        message: 'Correo electrónico requerido',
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
        message: 'Correo electrónico inválido',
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
        message: 'Contraseña requerida',
        field: 'password',
        mappedData,
      },
    };
  }

  const policyMessage =
    password === PUBLISHED_TEMPLATE_PASSWORD
      ? 'Esa contraseña es la de ejemplo de la plantilla y es pública. Elige otra.'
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
        message: 'Nombre de usuario requerido',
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
        message: 'Rol de usuario inválido',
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
