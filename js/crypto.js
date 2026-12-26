// Passphrase encryption, built only on the browser's own Web Crypto.
// A random key encrypts the data; the passphrase only wraps that key, so the passphrase itself is never stored.
const ITERATIONS = 600000;
const subtle = globalThis.crypto?.subtle;
export const canEncrypt = () => Boolean(subtle);

const utf8 = new TextEncoder();
export const toBytes = (s) => utf8.encode(s);
export const toText = (b) => new TextDecoder().decode(b);
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const useKey = (raw) => subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

/** Encrypts bytes. `label` is not secret, but the same label is needed to open the result. */
export async function seal(key, bytes, label = '') {
  const iv = random(12);
  const box = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: toBytes(label) }, key, bytes));
  const out = new Uint8Array(12 + box.length);
  out.set(iv);
  out.set(box, 12);
  return out;
}
export const unseal = async (key, box, label = '') =>
  new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: toBytes(label) }, key, box.subarray(12)));

async function stretch(passphrase, salt, iterations) {
  const base = await subtle.importKey('raw', toBytes(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Wraps a key (a new one unless given) with a passphrase. `info` is safe to store next to the data. */
export async function wrapKey(passphrase, raw = random(32)) {
  const salt = random(16);
  const wrapped = await seal(await stretch(passphrase, salt, ITERATIONS), raw, 'aurelius-key');
  return { raw, info: { salt: toBase64(salt), iterations: ITERATIONS, wrapped: toBase64(wrapped) } };
}

export async function unwrapKey(info, passphrase) {
  const { salt, iterations, wrapped } = info || {};
  if (typeof salt !== 'string' || typeof wrapped !== 'string' || !(iterations >= 1000 && iterations <= 5e6)) throw new Error('This encrypted data is damaged.');
  try {
    return await unseal(await stretch(passphrase, fromBase64(salt), iterations), fromBase64(wrapped), 'aurelius-key');
  } catch {
    throw new Error('That passphrase isn’t right.');
  }
}

const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
export const zip = (bytes) => pipe(bytes, new CompressionStream('gzip'));
export const unzip = (bytes) => pipe(bytes, new DecompressionStream('gzip'));
