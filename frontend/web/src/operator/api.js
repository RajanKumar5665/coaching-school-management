const base = '/api/v1/operator';

export async function request(path, { method = 'GET', body, token, signal } = {}) {
  const response = await fetch(base + path, {
    method,
    signal,
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success) {
    const reason = payload?.error?.details?.reason;
    const message = payload?.message || 'The API is unavailable. Try again.';
    throw Object.assign(
      new Error(reason ? message + ' Reason: ' + reason.replaceAll('_', ' ').toLowerCase() + '.' : message),
      {
        status: response.status,
        code: payload?.error?.code,
        details: payload?.error?.details,
      },
    );
  }
  return payload;
}

export function createSession(initial, onChange, { requestReauth } = {}) {
  let session = initial;
  let refreshing;

  function clear() {
    session = null;
    onChange(null);
  }

  const client = {
    async callOnce(path, options) {
      const token = session?.accessToken;
      try {
        return await request(path, { ...options, token });
      } catch (error) {
        if (error.status !== 401 || !session) throw error;
        if (session.accessToken === token) {
          refreshing ??= request('/auth/refresh', {
            method: 'POST',
            body: { refreshToken: session.refreshToken },
          })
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
        return request(path, { ...options, token: session.accessToken });
      }
    },
    // Credential-changing routes answer REAUTHENTICATION_REQUIRED: ask for password + code once, retry.
    async call(path, options) {
      try {
        return await client.callOnce(path, options);
      } catch (error) {
        if (error.code !== 'REAUTHENTICATION_REQUIRED' || !requestReauth || !session) throw error;
        const credentials = await requestReauth();
        const { data } = await request('/auth/reauth', {
          method: 'POST',
          token: session.accessToken,
          body: credentials,
        });
        session = { ...session, accessToken: data.accessToken };
        return request(path, { ...options, token: session.accessToken });
      }
    },
    async logout() {
      await refreshing?.catch(() => {});
      if (!session) return;
      await request('/auth/logout', {
        method: 'POST',
        body: { refreshToken: session.refreshToken },
      });
      clear();
    },
  };
  return client;
}
