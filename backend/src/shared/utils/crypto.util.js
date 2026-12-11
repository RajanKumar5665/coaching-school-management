import crypto from 'node:crypto';

export const sha256Hex = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

export const generateOpaqueToken = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');

export const generateNumericOtp = (digits = 6) => {
  const min = 10 ** (digits - 1);
  const max = 10 ** digits;
  return String(crypto.randomInt(min, max));
};

export const timingSafeEqualHex = (hexA, hexB) => {
  const bufA = Buffer.from(String(hexA), 'hex');
  const bufB = Buffer.from(String(hexB), 'hex');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
};
