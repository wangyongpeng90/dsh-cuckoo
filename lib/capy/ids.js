const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** ULID-shaped identity, same alphabet the capy web client uses. */
export function ulid(now) {
  let t = typeof now === "number" ? now : Date.now();
  let time = "";
  for (let i = 0; i < 10; i += 1) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let rest = "";
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  for (const byte of bytes) rest += ALPHABET[byte % 32];
  return time + rest;
}
