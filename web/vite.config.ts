import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.APORIA_API_URL || 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (
            normalized.includes('/node_modules/react/') ||
            normalized.includes('/node_modules/react-dom/') ||
            normalized.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (normalized.includes('/node_modules/@radix-ui/')) {
            return 'vendor-radix';
          }
          if (
            normalized.includes('/node_modules/cmdk/') ||
            normalized.includes('/node_modules/sonner/') ||
            normalized.includes('/node_modules/class-variance-authority/') ||
            normalized.includes('/node_modules/clsx/') ||
            normalized.includes('/node_modules/tailwind-merge/')
          ) {
            return 'vendor-ui';
          }
          if (
            normalized.includes('/node_modules/@tanstack/') ||
            normalized.includes('/node_modules/zustand/')
          ) {
            return 'vendor-state';
          }
          if (normalized.includes('/node_modules/lucide-react/')) {
            return 'vendor-icons';
          }
          if (normalized.includes('/src/data/')) {
            return 'aporia-fixtures';
          }
          if (
            normalized.includes('/src/components/benchmarks/') ||
            normalized.includes('/src/views/BenchmarksView.tsx')
          ) {
            return 'aporia-benchmarks';
          }
          return undefined;
        },
      },
    },
  },
});
