import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');
const API = process.env.API_INTERNAL_URL ?? 'http://localhost:3001';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // O navegador fala só com a web (mesma origem): /api/* é repassado à API.
  // Assim o cookie de sessão é "primário", sem CORS, e em produção a API nem precisa ficar exposta.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API}/api/:path*` }];
  },
};

export default withNextIntl(nextConfig);
