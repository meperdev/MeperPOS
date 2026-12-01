/**
 * Single source of truth for the access-token lifetime (issue #48, design D1).
 *
 * AuthService.generateTokenPair() signs access JWTs with expiresIn
 * ACCESS_TOKEN_TTL_SECONDS and cookies.helper.ts mirrors the same lifetime as
 * the access_token cookie maxAge via ACCESS_TOKEN_TTL_MS. Both consumers MUST
 * keep importing these constants — token-ttl.spec.ts asserts the decoded JWT
 * exp−iat and the cookie maxAge against them, so any drift between the JWT
 * lifetime and the cookie fails CI structurally.
 */
export const ACCESS_TOKEN_TTL_SECONDS = 30 * 60;
export const ACCESS_TOKEN_TTL_MS = ACCESS_TOKEN_TTL_SECONDS * 1000;

/** Access JWT claim that names the refresh-token family for this session. */
export const ACCESS_SESSION_CLAIM = 'sessionId';

/**
 * Concurrent-tab refresh reuse grace (issue #48, amendment 2 / design D3.2).
 *
 * Tabs sharing a session keep per-tab in-memory access tokens that expire
 * simultaneously; the losing tab presents a refresh token another tab's
 * rotation just revoked. While the presented row's own session family still
 * has an active row with the same user and organization, refresh() rotates
 * from that row instead of failing the tab with 401. The window starts at the
 * rotation of the presented row, so later rotations of the family never
 * stretch an older token's deadline; beyond the window, presentation of a
 * revoked token is a genuine reuse signal and stays a 401 (AUDIT-FINDING-001).
 */
export const REFRESH_REUSE_GRACE_MS = 60_000;
