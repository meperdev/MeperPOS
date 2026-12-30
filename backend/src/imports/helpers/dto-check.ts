import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import type { RowError } from '../engine/import-sheet-handler.interface';

/** The message never carries the value: it can be a password. */
function describeViolation({ constraints }: ValidationError): string {
  // class-validator only gives the limit inside its own message.
  const maximum = /\d+/.exec(constraints?.maxLength ?? '');
  if (maximum) {
    return `Tiene demasiados caracteres. Escribe máximo ${maximum[0]}.`;
  }
  return constraints?.isEmail
    ? 'No es un correo válido. Escríbelo como nombre@dominio.com.'
    : 'No es un dato válido. Revisa lo escrito.';
}

/**
 * Checks what is about to be sent to a create service against the DTO its
 * controller uses, so an import accepts what the create form accepts.
 * `unchecked` names the properties that only exist at creation time.
 */
export function findDtoError(
  dto: ClassConstructor<object>,
  input: object,
  mappedData: Record<string, unknown>,
  unchecked: string[] = [],
): RowError | undefined {
  const violation = validateSync(plainToInstance(dto, input)).find(
    ({ property }) => !unchecked.includes(property),
  );
  if (!violation) return undefined;

  return {
    errorCode: 'INVALID_FIELD',
    message: describeViolation(violation),
    field: violation.property,
    mappedData,
  };
}
