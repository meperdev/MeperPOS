import { isIP } from 'net';

/** How long a silent Cloudinary is waited for. */
export const UPLOAD_TIMEOUT_MS = 60_000;
/** A delete is cleanup: the request that asked for it is not held for long. */
export const DELETE_TIMEOUT_MS = 10_000;

const MAX_IMAGE_URL_LENGTH = 2048;
const INTERNAL_DOMAINS = [
  'localhost',
  'local',
  'internal',
  'lan',
  'localdomain',
  'home.arpa',
];

/**
 * The address to hand to Cloudinary, or `undefined`: `https` to a public host
 * name, without credentials. The SDK reads any text it does not take for an
 * address as a path of this server, so nothing else may reach it, and it must
 * be the normalized one (it only knows `https:` in lower case).
 */
export function toPublicImageUrl(value: string): string | undefined {
  const text = value.trim();
  if (text.length > MAX_IMAGE_URL_LENGTH || !/^https:\/\//i.test(text)) return;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return;
  }
  // The parser already turned `127.1` or `2130706433` into an IPv4 address.
  const host = url.hostname.replace(/\.+$/, '');
  if (
    url.username ||
    url.password ||
    host.startsWith('[') ||
    isIP(host) ||
    !host.includes('.') ||
    INTERNAL_DOMAINS.some((domain) => host.endsWith(`.${domain}`))
  ) {
    return;
  }
  return url.href;
}

/** Whether the bytes are a jpg, png, gif or webp, whatever the file says. */
export function isImageContent(bytes: Buffer): boolean {
  const has = (signature: string, at = 0) =>
    bytes.toString('latin1', at, at + signature.length) === signature;
  return (
    has('\xff\xd8\xff') ||
    has('\x89PNG\r\n\x1a\n') ||
    has('GIF87a') ||
    has('GIF89a') ||
    (has('RIFF') && has('WEBP', 8))
  );
}
