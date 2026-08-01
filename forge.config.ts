import type { ForgeConfig } from "@electron-forge/shared-types";
import path from "node:path";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerZIP } from "@electron-forge/maker-zip";
import { AutoUnpackNativesPlugin } from "@electron-forge/plugin-auto-unpack-natives";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { FuseV1Options, FuseVersion } from "@electron/fuses";

const config: ForgeConfig = {
  packagerConfig: {
    asar: { unpack: "**/node_modules/**" },
    icon: path.resolve("assets/app-icon"),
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
    executableName: "NHTSA Recall Assistant",
    name: "NHTSA Recall Assistant",
    win32metadata: {
      CompanyName: "NHTSA Recall Assistant",
      FileDescription: "NHTSA Recall Assistant",
      ProductName: "NHTSA Recall Assistant",
      OriginalFilename: "NHTSA Recall Assistant.exe",
    },
  },
  rebuildConfig: { cachePath: ".electron-rebuild-cache" },
  makers: [
    new MakerSquirrel({
      name: "nhtsa_recall_assistant",
      setupExe: "NHTSA-Recall-Assistant-Setup.exe",
      noMsi: true,
    }),
    new MakerZIP({}, ["win32"]),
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
