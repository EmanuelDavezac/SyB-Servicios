import 'dotenv/config';
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ['@prisma/client', '@prisma/adapter-neon', '@neondatabase/serverless'],
  allowedDevOrigins: ['192.168.1.52'],
  experimental: {
    agentUpgrade: 'security',
  },
};

export default nextConfig;