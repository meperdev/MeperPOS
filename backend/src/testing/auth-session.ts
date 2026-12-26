type SessionPair = { accessToken: string; refreshToken: string };

/**
 * Narrows an AuthService.login() result that issued a session. The service
 * also answers `requiresOrganizationSelection` for multi-org logins without
 * an organization, which throws here.
 */
export function asSessionPair(result: unknown): SessionPair {
  if (
    typeof result !== 'object' ||
    result === null ||
    !('accessToken' in result) ||
    typeof result.accessToken !== 'string' ||
    !('refreshToken' in result) ||
    typeof result.refreshToken !== 'string'
  ) {
    throw new Error('Login did not issue a session token pair');
  }
  return {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
  };
}

/**
 * The Set-Cookie line for `name`. Takes the header as `unknown` because
 * supertest types it as a string while Node delivers an array.
 */
export function findCookie(header: unknown, name: string): string | undefined {
  if (typeof header === 'string') {
    return header.startsWith(`${name}=`) ? header : undefined;
  }
  const lines: unknown[] = Array.isArray(header) ? header : [];
  return lines.find(
    (line): line is string =>
      typeof line === 'string' && line.startsWith(`${name}=`),
  );
}
