import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Relative base path so it works seamlessly on any GitHub Pages subpath (/<repo>/)
  base: './',
  plugins: [react()],
});
