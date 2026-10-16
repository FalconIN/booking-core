import { randomUUID, randomInt } from 'node:crypto';

// Unambiguous alphabet per BUILD.md appendix: no 0/O, no 1/I/L.
const BOOKING_REF_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BOOKING_REF_LENGTH = 6;

export function newId() {
  return randomUUID();
}

export function newRequestId() {
  return randomUUID();
}

// Generates one candidate ref. The booking module is responsible for
// retrying on a unique-constraint collision (expected to be vanishingly rare
// at 32^6 combinations, but not provably impossible).
export function newBookingRef() {
  let ref = '';
  for (let i = 0; i < BOOKING_REF_LENGTH; i++) {
    ref += BOOKING_REF_ALPHABET[randomInt(BOOKING_REF_ALPHABET.length)];
  }
  return ref;
}

export function isValidBookingRef(ref) {
  if (typeof ref !== 'string' || ref.length !== BOOKING_REF_LENGTH) return false;
  return [...ref].every((ch) => BOOKING_REF_ALPHABET.includes(ch));
}
