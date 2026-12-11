import { defineConfig } from 'vite';

// Override with API_PROXY_TARGET when port 4000 is taken locally.
const proxy = { '/api/v1': { target: process.env.API_PROXY_TARGET || 'http://localhost:4000' } };

export default defineConfig({
  server: { proxy },
  preview: { proxy },
});
