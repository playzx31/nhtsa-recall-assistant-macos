import { chmod, mkdir, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") {
  throw new Error("The Reynolds macOS helper must be compiled on macOS with the Apple toolchain.");
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "assets", "macos-helper", "ReynoldsScreenHelper.swift");
const outputDirectory = path.join(root, "assets", "macos-helper");
const buildDirectory = path.join(root, ".macos-helper-build");
const finalBinary = path.join(outputDirectory, "NHTSA Recall Assistant Screen Helper");

function command(executable, args) {
  const result = spawnSync(executable, args, { cwd: root, encoding: "utf8", stdio: "pipe" });
  if (result.status !== 0) throw new Error(`${executable} failed:\n${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

await rm(buildDirectory, { recursive: true, force: true });
await mkdir(buildDirectory, { recursive: true });
await mkdir(outputDirectory, { recursive: true });

const swiftc = command("xcrun", ["--sdk", "macosx", "--find", "swiftc"]);
const sdk = command("xcrun", ["--sdk", "macosx", "--show-sdk-path"]);
const targets = [
  { arch: "arm64", triple: "arm64-apple-macos13.0" },
  { arch: "x86_64", triple: "x86_64-apple-macos13.0" },
];

for (const target of targets) {
  command(swiftc, [
    source,
    "-O",
    "-sdk", sdk,
    "-target", target.triple,
    "-framework", "AppKit",
    "-framework", "ApplicationServices",
    "-framework", "CoreGraphics",
    "-o", path.join(buildDirectory, target.arch),
  ]);
}

command("lipo", [
  "-create",
  path.join(buildDirectory, "arm64"),
  path.join(buildDirectory, "x86_64"),
  "-output", finalBinary,
]);
await chmod(finalBinary, 0o755);
