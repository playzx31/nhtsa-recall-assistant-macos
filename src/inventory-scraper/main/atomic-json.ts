import { promises as fs } from "node:fs";
import path from "node:path";

async function parseFile<T>(filePath: string): Promise<T | null> {
  try { return JSON.parse(await fs.readFile(filePath, "utf8")) as T; }
  catch { return null; }
}

export async function readRecoverableJson<T>(filePath: string): Promise<T | null> {
  return await parseFile<T>(filePath)
    ?? await parseFile<T>(`${filePath}.tmp`)
    ?? await parseFile<T>(`${filePath}.bak`);
}

export async function writeRecoverableJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp`;
  const backup = `${filePath}.bak`;
  const handle = await fs.open(temporary, "w");
  try {
    await handle.writeFile(JSON.stringify(value, null, 2), "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (await fs.access(filePath).then(() => true).catch(() => false)) await fs.copyFile(filePath, backup);
  try {
    await fs.rename(temporary, filePath);
  } catch {
    await fs.rm(filePath, { force: true });
    await fs.rename(temporary, filePath);
  }
}
