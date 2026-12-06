import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths, so the build works from any folder, including a
  // GitHub Pages project site such as https://user.github.io/repo/.
  base: './',
  build: {
    // The formula editor library alone is about 1 MB.
    chunkSizeWarningLimit: 1600,
  },
});
