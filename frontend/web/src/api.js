const base = '/api/v1';

/**
 * body: plain object (sent as JSON) or FormData (multipart upload; the browser sets the boundary).
 * binary: true returns the response Blob (PDF, CSV) instead of the JSON envelope.
 */
export async function request(
  path,
  { method = 'GET', body, token, instituteId, branchId, signal, binary = false } = {},
) {
  const multipart = typeof FormData !== 'undefined' && body instanceof FormData;
  const response = await fetch(base + path, {
    method,
    signal,
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(instituteId && { 'X-Institute-Id': instituteId }),
      // Optional: narrows the request to one branch. The server checks the member may access it.
      ...(branchId && { 'X-Branch-Id': branchId }),
      ...(body !== undefined && !multipart && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
  });
  if (binary && response.ok) return response.blob();
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success) {
    const details = payload?.error?.details;
    const fieldErrors = Array.isArray(details) ? details.map((d) => d.message).join('; ') : '';
    const message = payload?.message || 'The service is unavailable. Try again.';
    throw Object.assign(new Error(fieldErrors ? `${message} ${fieldErrors}` : message), {
      status: response.status,
      code: payload?.error?.code,
      details,
    });
  }
  return payload;
}

/**
 * Session for one signed-in user. Access tokens are short-lived; on 401 the refresh token is rotated
 * once (concurrent callers share the same refresh) and the request retried. Tokens live in memory only.
 */
export function createSession(initial, onChange) {
  let session = initial;
  let refreshing;

  function clear() {
    session = null;
    onChange(null);
  }

  async function withAuth(path, options) {
    const token = session?.accessToken;
    try {
      return await request(path, {
        ...options,
        token,
        instituteId: session?.instituteId,
        branchId: session?.branchId,
      });
    } catch (error) {
      if (error.status !== 401 || !session) throw error;
      if (session.accessToken === token) {
        refreshing ??= request('/auth/refresh', { method: 'POST', body: { refreshToken: session.refreshToken } })
          .then(({ data }) => {
            if (session) session = { ...session, ...data };
          })
          .catch((failure) => {
            if (failure.status === 401) clear();
            throw failure;
          })
          .finally(() => {
            refreshing = undefined;
          });
        await refreshing;
      }
      if (!session) throw error;
      return request(path, {
        ...options,
        token: session.accessToken,
        instituteId: session.instituteId,
        branchId: session.branchId,
      });
    }
  }

  return {
    /** Institute-portal call: /institute/... with the selected institute header. */
    call: (path, options) => withAuth('/institute' + path, options),
    /** Raw call (e.g. /auth/...). */
    raw: (path, options) => withAuth(path, options),
    selectInstitute(instituteId) {
      session = { ...session, instituteId, branchId: null };
    },
    /** null = every branch the member may access. */
    selectBranch(branchId) {
      session = { ...session, branchId: branchId || null };
    },
    get memberships() {
      return session?.memberships ?? [];
    },
    get user() {
      return session?.user;
    },
    async logout() {
      await refreshing?.catch(() => {});
      if (!session) return;
      await request('/auth/logout', { method: 'POST', body: { refreshToken: session.refreshToken } }).catch(() => {});
      clear();
    },
  };
}
