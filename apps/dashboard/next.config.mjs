import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  poweredByHeader: false,
  // The workspace root, so the standalone server also contains the shared packages.
  outputFileTracingRoot: resolve(dirname(fileURLToPath(import.meta.url)), '../..'),
  async redirects() {
    // Pages of earlier versions whose content moved to the overview or into each project.
    return [
      ...['/status', '/logs', '/deployments', '/environment', '/projects', '/databases'].map((source) => ({ source, destination: '/', permanent: false })),
      { source: '/tokens', destination: '/settings/tokens', permanent: false },
      { source: '/projects/:id/domains', destination: '/projects/:id/access', permanent: false },
      ...['databases', 'storage'].map((name) => ({ source: `/projects/:id/${name}`, destination: '/projects/:id/data', permanent: false })),
      ...['environment', 'configuration', 'automation'].map((name) => ({ source: `/projects/:id/${name}`, destination: '/projects/:id/settings', permanent: false }))
    ];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' }
        ]
      }
    ];
  }
};

export default nextConfig;
