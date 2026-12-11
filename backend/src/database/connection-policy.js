import dns from 'node:dns/promises';
import net from 'node:net';

import { env } from '../config/env.js';

/**
 * Destination policy for dedicated tenant databases (ARCHITECTURE §3 step 3). evaluateConnectionUrl is
 * pure; resolvePinnedConnection resolves DNS, rejects forbidden address ranges and pins the connection
 * to the vetted IP (DNS-rebinding guard) while keeping the hostname for TLS verification.
 * Results carry reason codes only; nothing here echoes credentials.
 */
const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;
const ALLOWED_SSLMODES = new Set(['disable', 'require', 'verify-full']);

export const defaultPolicy = () => ({
  allowedHosts: env.DEDICATED_DB_ALLOWED_HOSTS,
  allowedPorts: env.DEDICATED_DB_ALLOWED_PORTS,
  allowPrivate: env.DEDICATED_DB_ALLOW_PRIVATE_NETWORKS,
  production: env.NODE_ENV === 'production',
});

const reject = (reason) => ({ ok: false, reason });

export const evaluateConnectionUrl = (raw, policy = defaultPolicy()) => {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return reject('MALFORMED_URL');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') return reject('UNSUPPORTED_SCHEME');
  if (!url.username || !url.password) return reject('CREDENTIALS_REQUIRED');
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!DATABASE_NAME.test(database)) return reject('INVALID_DATABASE_NAME');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!policy.allowedHosts.includes(host)) return reject('DESTINATION_NOT_ALLOWED');
  const port = url.port ? Number(url.port) : 5432;
  if (!policy.allowedPorts.includes(port)) return reject('PORT_NOT_ALLOWED');
  for (const key of url.searchParams.keys()) {
    if (key !== 'sslmode') return reject('CONNECTION_OPTION_NOT_ALLOWED');
  }
  const sslmode = url.searchParams.get('sslmode') ?? (policy.production ? null : 'disable');
  if (!ALLOWED_SSLMODES.has(sslmode)) return reject('TLS_REQUIRED');
  if (policy.production && sslmode !== 'verify-full') return reject('TLS_REQUIRED');
  return {
    ok: true,
    host,
    port,
    database,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    sslmode,
  };
};

const ipv4ToInt = (ip) => ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
const inV4 = (ip, cidr) => {
  const [base, bits] = cidr.split('/');
  const mask = bits === '0' ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
};

/** 'blocked' always rejects; 'private' rejects unless explicitly allowed (development only). */
export const classifyAddress = (address) => {
  if (net.isIPv4(address)) {
    if (['169.254.0.0/16', '0.0.0.0/8', '100.64.0.0/10', '224.0.0.0/4'].some((c) => inV4(address, c))) return 'blocked';
    if (['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].some((c) => inV4(address, c)))
      return 'private';
    return 'public';
  }
  const v6 = address.toLowerCase();
  if (v6.startsWith('::ffff:')) return classifyAddress(v6.slice(7));
  if (v6 === '::' || v6.startsWith('fe80:') || v6.startsWith('ff')) return 'blocked';
  if (v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd')) return 'private';
  return 'public';
};

/** Returns a pg client config pinned to a vetted address, or { ok: false, reason }. */
export const resolvePinnedConnection = async (raw, policy = defaultPolicy()) => {
  const parsed = evaluateConnectionUrl(raw, policy);
  if (!parsed.ok) return parsed;
  let addresses;
  try {
    addresses = net.isIP(parsed.host) ? [{ address: parsed.host }] : await dns.lookup(parsed.host, { all: true });
  } catch {
    return reject('DNS_RESOLUTION_FAILED');
  }
  for (const { address } of addresses) {
    const kind = classifyAddress(address);
    if (kind === 'blocked' || (kind === 'private' && !policy.allowPrivate)) return reject('DESTINATION_NOT_ALLOWED');
  }
  const ssl =
    parsed.sslmode === 'disable'
      ? false
      : {
          rejectUnauthorized: parsed.sslmode === 'verify-full',
          servername: net.isIP(parsed.host) ? undefined : parsed.host,
        };
  return {
    ok: true,
    config: {
      host: addresses[0].address,
      port: parsed.port,
      database: parsed.database,
      user: parsed.user,
      password: parsed.password,
      ssl,
    },
  };
};
