export function b64u(bytes: ArrayBuffer | ArrayLike<number>): string;
export function unb64u(str: string): Uint8Array<ArrayBuffer>;
export function rawToJwk(raw: Uint8Array, d?: string | Uint8Array): JsonWebKey;
export function encrypt(
  plaintext: Uint8Array | string,
  p256dh: string,
  auth: string,
  opt?: { salt?: Uint8Array; local?: { publicKey: Uint8Array; privateKey: string } },
): Promise<Uint8Array<ArrayBuffer>>;
