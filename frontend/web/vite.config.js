import { defineConfig, loadEnv } from 'vite';

// API_PROXY_TARGET (shell or .env files) says where /api/v1 goes; the backend's default port otherwise.
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, import.meta.dirname, ''), ...process.env };
  const proxy = { '/api/v1': { target: env.API_PROXY_TARGET || 'http://localhost:4000' } };
  return {
    // *.localhost lets subdomain mode be tried locally (VITE_SITE_DOMAIN=localhost).
    server: { proxy, allowedHosts: ['.localhost'] },
    preview: { proxy, allowedHosts: ['.localhost'] },
  };
});
