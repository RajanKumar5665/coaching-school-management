import request from 'supertest';
import { expect } from 'vitest';

import app from '../../app.js';
import { queryOne } from '../../src/database/query.js';
import { withOperatorTransaction } from '../../src/database/transaction.js';
import { decryptSecret } from '../../src/integrations/keys/key-provider.integration.js';
import { currentTotpStep, totpForStep } from '../../src/shared/utils/totp.util.js';

export const OPERATOR_EMAIL = 'operator@northstar-edu.example';
export const OPERATOR_PASSWORD = 'Operator#2026!';
const op = { actor: 'operator:test', reason: 'test operator MFA helper' };

/**
 * Test-only: reads the seeded operator's TOTP secret and clears the replay counter so several sign-ins
 * within one 30-second step are possible. Production code never exposes the secret.
 */
export const operatorTotpCode = async () => {
  const secret = await withOperatorTransaction(async () => {
    const row = await queryOne(
      `UPDATE edu.operator_users SET mfa_last_totp_step = NULL WHERE email = $1
       RETURNING id, mfa_secret_encrypted, mfa_key_id`,
      [OPERATOR_EMAIL],
    );
    return decryptSecret({ ciphertext: row.mfa_secret_encrypted, keyId: row.mfa_key_id }, `operator-mfa:${row.id}`);
  }, op);
  return totpForStep(secret, currentTotpStep());
};

/** Full operator sign-in: password, then MFA (enrolling on first use). Returns the login data. */
export const operatorSignIn = async () => {
  const login = await request(app)
    .post('/api/v1/operator/auth/login')
    .send({ email: OPERATOR_EMAIL, password: OPERATOR_PASSWORD });
  expect(login.status, JSON.stringify(login.body.error)).toBe(200);

  if (!login.body.data.mfaRequired) {
    const { accessToken, refreshToken } = login.body.data;
    const setup = await request(app)
      .post('/api/v1/operator/auth/mfa/setup')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(setup.status, JSON.stringify(setup.body.error)).toBe(200);
    const enable = await request(app)
      .post('/api/v1/operator/auth/mfa/enable')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ code: totpForStep(setup.body.data.secret, currentTotpStep()) });
    expect(enable.status, JSON.stringify(enable.body.error)).toBe(200);
    return { ...login.body.data, accessToken: enable.body.data.accessToken, refreshToken };
  }

  const verify = await request(app)
    .post('/api/v1/operator/auth/mfa/verify')
    .send({ challengeToken: login.body.data.challengeToken, code: await operatorTotpCode() });
  expect(verify.status, JSON.stringify(verify.body.error)).toBe(200);
  return verify.body.data;
};
