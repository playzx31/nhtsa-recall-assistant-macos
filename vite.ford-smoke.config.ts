import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    emptyOutDir: true,
    outDir: "scripts/.ford-smoke-build",
    ssr: path.resolve("scripts/ford-service-live-smoke.ts"),
    rollupOptions: {
      external: ["playwright-core", "exceljs"],
      output: { format: "cjs", entryFileNames: "ford-service-live-smoke.cjs" },
    },
  },
});
