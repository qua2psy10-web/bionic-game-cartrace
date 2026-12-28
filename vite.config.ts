import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the built game also works when opened from a file / any subpath.
  base: './',
  server: {
    host: true,
    port: 5173,
  },
});
