import process from 'node:process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export const DEFAULT_BASE_PATH = '/bpmate/';

export function normalizeBasePath(rawBase?: string): string {
  const trimmed = typeof rawBase === 'string' ? rawBase.trim() : '';
  if (!trimmed) {
    return DEFAULT_BASE_PATH;
  }

  // Fail closed to DEFAULT_BASE_PATH on URL schemes/colons, queries, hashes, backslashes, or internal whitespace
  if (
    trimmed.includes('://') ||
    trimmed.includes(':') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    trimmed.includes('\\') ||
    /[\s\0]/.test(trimmed)
  ) {
    return DEFAULT_BASE_PATH;
  }

  const rawSegments = trimmed.split('/').filter((segment) => segment.length > 0);
  const cleanSegments: string[] = [];
  for (const segment of rawSegments) {
    if (segment === '.') {
      continue;
    }
    const lower = segment.toLowerCase();
    if (
      segment === '..' ||
      lower.includes('%2e') ||
      lower.includes('%2f') ||
      lower.includes('%5c')
    ) {
      return DEFAULT_BASE_PATH;
    }
    cleanSegments.push(segment);
  }

  return cleanSegments.length > 0 ? `/${cleanSegments.join('/')}/` : '/';
}

const base = normalizeBasePath(process.env.VITE_BASE_PATH);

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      scope: base,
      includeManifestIcons: false,
      manifest: {
        name: 'BPMate',
        short_name: 'BPMate',
        description: 'Offline-capable Breast Pathology Sign-Out Trainer PWA',
        theme_color: '#121316',
        background_color: '#121316',
        display: 'standalone',
        start_url: base,
        scope: base,
        icons: [
          {
            src: `${base}icons/icon-192.png`,
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: `${base}icons/icon-512.png`,
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: `${base}icons/icon.svg`,
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        globIgnores: ['slides/**', 'packs/**'],
        navigateFallback: `${base}index.html`,
        navigateFallbackDenylist: [/\/(?:packs|slides)\//i],
        runtimeCaching: [
          {
            urlPattern: /\/packs\/[^/?#]+\.json(?:[?#].*)?$/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'bpmate-packs-v1',
              expiration: {
                maxEntries: 24,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /\/slides\/.+\.(?:webp|jpe?g|png)(?:[?#].*)?$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'bpmate-slides-v1',
              expiration: {
                maxEntries: 500,
                maxAgeSeconds: 60 * 60 * 24 * 90,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
    }),
  ],
});
