import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const devPort = Number(process.env.MDV_DEV_PORT ?? 1420);

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'katex-woff2-only',
      enforce: 'pre',
      transform(code, id) {
        if (!id.replace(/\\/g, '/').endsWith('/katex/dist/katex.min.css')) return null;
        // All supported WebView targets (WebView2, Safari 16.4+, WebKitGTK) support WOFF2.
        return {
          code: code.replace(
            /,\s*url\([^)]+\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/g,
            '',
          ),
          map: null,
        };
      },
    },
    {
      name: 'native-csp',
      transformIndexHtml(html) {
        // Tauri injects its IPC bootstrap hashes into its own CSP. A second browser-only
        // meta policy would block that bootstrap even though the native policy allows it.
        return process.env.TAURI_ENV_PLATFORM
          ? html.replace(
              /\s*<meta\b(?=[^>]*\bhttp-equiv=["']Content-Security-Policy["'])[^>]+>/gi,
              '',
            )
          : html;
      },
    },
  ],
  clearScreen: false,
  server: { port: devPort, strictPort: true },
  build: { target: 'safari16.4', manifest: true },
});
