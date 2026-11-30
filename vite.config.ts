import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // three.js alone is ~600 kB minified; that's expected for this app.
  build: { chunkSizeWarningLimit: 1000 },
  test: { environment: 'node' },
} as any);
