import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  root: 'client',
  publicDir: 'public',
  build: {
    outDir: path.resolve(process.cwd(), 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
  resolve: {
    alias: {
      '@shared': path.resolve(process.cwd(), 'shared'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      '/socket.io': {
        target: 'http://localhost:3000',
        ws: true,
      },
    },
  },
});
