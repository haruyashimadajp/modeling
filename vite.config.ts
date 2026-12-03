import { defineConfig } from 'vite';

export default defineConfig({
  server: { host: true, port: 5173 },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  // Clean exports for review symlink node_modules; give each its own dep-optimizer cache
  // (VITE_CACHE_DIR=/path) so concurrent renders don't invalidate each other's optimized deps.
  ...(process.env.VITE_CACHE_DIR ? { cacheDir: process.env.VITE_CACHE_DIR } : {}),
});
