import { defineConfig } from "vite";

export default defineConfig({
  build: {
    sourcemap: true,
    rollupOptions: { external: ["electron", "playwright-core", "tesseract.js", "@tesseract.js-data/eng"] },
  },
});
