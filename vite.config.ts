import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// BASE_PATH: '/' for app.gridviewuasservices.com, '/gridview-app/' for GitHub Pages project site.
const base = process.env.BASE_PATH || '/';

export default defineConfig({
  base,
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate', // new versions install and take over automatically (skipWaiting + clientsClaim)
      includeAssets: ['favicon.png', 'apple-touch-icon.png', 'logo.png', 'push-sw.js', 'legal.css'],
      manifest: {
        name: 'GridView',
        short_name: 'GridView',
        description: 'Drone inspections for electric distribution — See it before it fails.',
        theme_color: '#021f33',
        background_color: '#021f33',
        display: 'standalone',
                start_url: base,
        categories: ['business', 'productivity'],
        scope: base,
        id: base,
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,ico,webmanifest}'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        navigateFallback: `${base}index.html`,
        // static legal/help pages are real pages, not the app
        navigateFallbackDenylist: [/\/(privacy|terms|support|delete-account)\/?/],
        importScripts: ['push-sw.js'],
        cleanupOutdatedCaches: true,
        skipWaiting: true,
        clientsClaim: true,
        // Only the app shell is precached (versioned by file hash, so each deploy swaps it cleanly).
        // Supabase API, auth and storage (customer photos) have NO caching rule, so they always go to the network
        // and are never stored on the device. Map tiles are public imagery and are fine to cache.
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/server\.arcgisonline\.com\/.*/,
            handler: 'CacheFirst',
            options: { cacheName: 'esri-tiles', expiration: { maxEntries: 800, maxAgeSeconds: 60 * 60 * 24 * 14 }, cacheableResponse: { statuses: [0, 200] } },
          },
        ],
      },
    }),
  ],
});
