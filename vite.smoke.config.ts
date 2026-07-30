import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    emptyOutDir: true,
    outDir: "scripts/.smoke-build",
    ssr: path.resolve("scripts/service-live-smoke.ts"),
    rollupOptions: {
      external: ["playwright-core", "exceljs"],
      output: { format: "cjs", entryFileNames: "service-live-smoke.cjs" },
    },
  },
});
