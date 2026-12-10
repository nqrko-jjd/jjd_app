import { fileURLToPath } from 'node:url';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // écrans interactifs / vieilles tablettes (Chrome 75 sur la ViewSonic) : ces paquets sont publiés en JS récent (?. ??),
  // on les ramène à la cible de Next (Chrome 64) sinon la page plante au chargement.
  transpilePackages: ['@jjd/shared', 'next-intl', 'use-intl', 'zod', 'intl-messageformat', '@formatjs/icu-messageformat-parser', '@formatjs/icu-skeleton-parser', '@formatjs/fast-memoize', '@formatjs/intl-localematcher'],
  output: 'standalone',
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  allowedDevOrigins: ['192.168.1.27', '*.trycloudflare.com', '*.loca.lt'],
  async rewrites() {
    const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4100';
    return [
      { source: '/jjd-api/:path*', destination: `${api}/:path*` },
      { source: '/uploads/:path*', destination: `${api}/uploads/:path*` },
    ];
  },
};

export default withNextIntl(nextConfig);
