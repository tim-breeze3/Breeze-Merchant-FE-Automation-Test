/** @type {import('next').NextConfig} */
const nextConfig = {
  // Required for streaming responses from API routes
  experimental: {
    serverComponentsExternalPackages: ['playwright-core', 'googleapis'],
  },
  // Allow long-running test API routes (max 5 min per Vercel Pro)
  api: {
    responseLimit: false,
    bodyParser: {
      sizeLimit: '10mb',
    },
  },
};

module.exports = nextConfig;
