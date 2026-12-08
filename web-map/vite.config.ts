import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Pure helpers shared with the mobile app (e.g. src/utils/busMotion.ts).
    alias: { '@shared': path.resolve(__dirname, '../src') },
  },
  server: {
    fs: { allow: ['..'] },
  },
});
