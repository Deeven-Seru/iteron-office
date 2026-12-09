import type { NextConfig } from 'next';

const wopiHostUrl = process.env.WOPI_HOST_URL || 'http://127.0.0.1:3001';

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  async rewrites() {
    return [
      { source: '/wopi/:path*', destination: `${wopiHostUrl.replace(/\/+$/, '')}/wopi/:path*` },
      { source: '/healthz', destination: `${wopiHostUrl.replace(/\/+$/, '')}/healthz` },
    ];
  },
  async headers() {
    return [
      { source: '/:path*', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'no-referrer' }] },
      { source: '/wopi/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }, { key: 'Referrer-Policy', value: 'no-referrer' }] },
      { source: '/api/editor-token', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      { source: '/api/files/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
    ];
  },
};

export default nextConfig;
