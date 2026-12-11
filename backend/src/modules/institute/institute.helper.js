import crypto from 'node:crypto';

import QRCode from 'qrcode';

export const signRegistrationQrToken = ({ instituteId, qrVersion, secret, ttlDays = 365 }) => {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    iid: instituteId,
    ver: qrVersion,
    iat: nowSec,
    exp: nowSec + ttlDays * 86_400,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
};

export const verifyRegistrationQrToken = (token, secret) => {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'MALFORMED' };
  }
  const [encoded, signature] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload.iid || !payload.ver || !payload.exp) {
      return { valid: false, reason: 'INVALID_PAYLOAD' };
    }
    if (Math.floor(Date.now() / 1000) > payload.exp) {
      return { valid: false, reason: 'EXPIRED' };
    }
    return { valid: true, payload };
  } catch {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }
};

export const buildQrInviteArtifacts = async ({ instituteId, qrVersion, baseUrl, secret }) => {
  const token = signRegistrationQrToken({ instituteId, qrVersion, secret });
  const joinUrl = `${baseUrl.replace(/\/$/, '')}/join?token=${encodeURIComponent(token)}`;
  const qrDataUrl = await QRCode.toDataURL(joinUrl, {
    width: 320,
    margin: 2,
    errorCorrectionLevel: 'M',
  });
  return { token, joinUrl, qrDataUrl, qrVersion };
};
