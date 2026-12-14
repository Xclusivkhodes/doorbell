import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The SDK is consumed as TypeScript source from the workspace; it uses Buffer,
// which src/polyfill.ts provides before anything else loads.
// DOORBELL_BASE: public path when hosted under a sub-path (GitHub Pages: /doorbell/).
export default defineConfig({
  base: process.env.DOORBELL_BASE ?? '/',
  plugins: [react()],
  define: { global: 'globalThis' },
  server: { port: 5173, host: '127.0.0.1' },
  preview: { port: 4173, host: '127.0.0.1' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
});
