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
  esbuild: {
    // Given as a string so Vite doesn't look up the nearest tsconfig.json for
    // each file. For the shared ../src files that would be the mobile app's,
    // which extends expo/tsconfig.base, and Expo isn't installed here (Vercel
    // only installs web-map's packages). Mirrors tsconfig.json in this folder.
    tsconfigRaw: JSON.stringify({
      compilerOptions: { target: 'ES2020', useDefineForClassFields: true, jsx: 'react-jsx' },
    }),
  },
});
