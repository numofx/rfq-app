/**
 * Nonces per millisecond: the clock is multiplied by this and a sequence fills the space below.
 * Sized so the packed value stays under 2^53 (exact as a JSON number) until 2039-09-07.
 */
const NONCE_SEQUENCE_RANGE = 2n ** 12n;

let lastIssuedNonce = 0n;
let nonceSequenceSeed: bigint | null = null;

/**
 * A nonce unique to each signed Matching action (takes, deposits, withdrawals): the signing time
 * in the high bits, a strictly increasing sequence below, started at a random offset so two tabs
 * signing in the same millisecond rarely collide.
 */
export function createActionNonce() {
  if (nonceSequenceSeed === null) {
    const entropy = new Uint32Array(1);
    crypto.getRandomValues(entropy);
    nonceSequenceSeed = BigInt(entropy[0]) % NONCE_SEQUENCE_RANGE;
  }

  const fromClock = BigInt(Date.now()) * NONCE_SEQUENCE_RANGE + nonceSequenceSeed;
  lastIssuedNonce = fromClock > lastIssuedNonce ? fromClock : lastIssuedNonce + 1n;

  return lastIssuedNonce;
}
