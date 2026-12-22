import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: { target: 'es2022', sourcemap: false },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['maplibre-gl', '@openmeteo/weather-map-layer', '@openmeteo/file-reader'] },
  server: { port: Number(process.env.PORT) || 5173, strictPort: false },
  test: { environment: 'jsdom', testTimeout: 15_000, include: ['tests/unit/**/*.test.ts'] }
});
