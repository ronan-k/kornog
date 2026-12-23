import { defineConfig, type Plugin } from 'vite';

/**
 * The map code, its style sheet and the decoder of the weather files are needed at every start: the
 * page asks for them itself, instead of each being discovered by the one before.
 */
function preloadMap(): Plugin {
  return {
    name: 'kornog-preload-map',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        return Object.keys(bundle ?? {}).flatMap((file) => {
          const href = `./${file}`;
          if (/\/(map-part|om_file_format\.web)-[^/]*\.js$/.test(file)) return [{ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href }, injectTo: 'head' as const }];
          if (/\/om_file_format\.web-[^/]*\.wasm$/.test(file)) return [{ tag: 'link', attrs: { rel: 'preload', as: 'fetch', crossorigin: true, href }, injectTo: 'head' as const }];
          return [];
        });
      }
    }
  };
}

/** The page names every file of its version: public/sw.js holds them all before it lets the version before go. */
function listFiles(): Plugin {
  return {
    name: 'kornog-list-files',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        const files = Object.keys(bundle ?? {}).filter((file) => file.startsWith('assets/'));
        return files.length ? [{ tag: 'meta', attrs: { name: 'kornog-files', content: files.map((file) => `./${file}`).join(' ') }, injectTo: 'head' as const }] : [];
      }
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [preloadMap(), listFiles()],
  build: { target: 'es2022', sourcemap: false },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['maplibre-gl', '@openmeteo/weather-map-layer', '@openmeteo/file-reader'] },
  server: { port: Number(process.env.PORT) || 5173, strictPort: false },
  test: { environment: 'jsdom', testTimeout: 15_000, include: ['tests/unit/**/*.test.ts'] }
});
