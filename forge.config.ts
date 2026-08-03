import type { ForgeConfig } from "@electron-forge/shared-types";
import path from "node:path";
import { MakerZIP } from "@electron-forge/maker-zip";
import { AutoUnpackNativesPlugin } from "@electron-forge/plugin-auto-unpack-natives";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { FuseV1Options, FuseVersion } from "@electron/fuses";

const config: ForgeConfig = {
  packagerConfig: {
    asar: { unpack: "**/node_modules/**" },
    appBundleId: "com.local.nhtsa-recall-assistant.macos",
    appCategoryType: "public.app-category.business",
    icon: path.resolve("assets/app-icon"),
    extraResource: [path.resolve("assets/macos-helper")],
    extendInfo: {
      NSAccessibilityUsageDescription: "NHTSA Recall Assistant uses Accessibility only to enter authorized VIN searches in the Reynolds window you opened.",
      NSScreenCaptureUsageDescription: "NHTSA Recall Assistant reads the visible Reynolds VIN and Phone areas locally so it can verify each protected lookup.",
    },
    download: { cacheRoot: ".electron-cache" },
    electronZipDir: process.env.ELECTRON_ZIP_DIR || undefined,
    ignore: (filePath) => {
      if (!filePath) return false;
      const normalized = filePath.replace(/\\/g, "/");
      if (normalized.startsWith("/.vite")) return false;
      if (normalized === "/node_modules") return false;
      const runtimeModules = [
        "playwright-core", "tesseract.js", "tesseract.js-core", "@tesseract.js-data", "bmp-js", "idb-keyval", "is-url",
        "node-fetch", "opencollective-postinstall", "regenerator-runtime", "wasm-feature-detect", "zlibjs", "whatwg-url", "tr46", "webidl-conversions",
      ];
      if (normalized.startsWith("/node_modules/")) return !runtimeModules.some((name) => normalized === `/node_modules/${name}` || normalized.startsWith(`/node_modules/${name}/`));
      return true;
    },
    executableName: "NHTSA Recall Assistant for Mac",
    name: "NHTSA Recall Assistant for Mac",
  },
  rebuildConfig: { cachePath: ".electron-rebuild-cache" },
  makers: [
    new MakerZIP({}, ["darwin"]),
  ],
  plugins: [
    new AutoUnpackNativesPlugin({}),
    new VitePlugin({
      build: [
        { entry: "src/main/main.ts", config: "vite.main.config.ts", target: "main" },
        { entry: "src/main/preload.ts", config: "vite.preload.config.ts", target: "preload" },
      ],
      renderer: [{ name: "main_window", config: "vite.renderer.config.ts" }],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
