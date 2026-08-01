import { promises as fs } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { nativeImage } from "electron";
import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import { analyzePhonePasses, type PhoneAnalysis } from "../shared/phone";
import type { ReynoldsLayoutRecognition } from "./auto-discovery";

// Vite emits Electron main-process chunks as CommonJS; __filename remains valid in both
// development and packaged app.asar execution while import.meta.url does not.
const runtimeRequire = createRequire(__filename);

function unpackedPath(value: string): string {
  const candidate = value.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  return candidate;
}

export interface TextRecognition { text: string; confidence: number }

export class LocalReynoldsOcr {
  private worker?: Promise<Worker>;
  constructor(private readonly cachePath: string) {}

  async recognizeText(image: Buffer): Promise<TextRecognition> {
    const worker = await this.getWorker();
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, preserve_interword_spaces: "1", tessedit_char_whitelist: "" });
    const prepared = this.upscale(image, 2);
    const { data } = await worker.recognize(prepared);
    return { text: data.text.replace(/\s+/g, " ").trim(), confidence: data.confidence };
  }

  async recognizeLayout(image: Buffer): Promise<ReynoldsLayoutRecognition> {
    const worker = await this.getWorker();
    const scale = 2;
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, preserve_interword_spaces: "1", tessedit_char_whitelist: "" });
    const prepared = this.upscale(image, scale);
    const first = (await worker.recognize(prepared, {}, { text: true, blocks: true })).data;
    const layoutWords = (data: typeof first): ReynoldsLayoutRecognition["words"] => (data.blocks ?? []).flatMap((block) => block.paragraphs)
      .flatMap((paragraph) => paragraph.lines)
      .flatMap((line) => line.words)
      .filter((word) => word.text.trim())
      .map((word) => ({
        text: word.text.trim(),
        confidence: word.confidence,
        rect: {
          x: Math.max(0, Math.floor(word.bbox.x0 / scale)),
          y: Math.max(0, Math.floor(word.bbox.y0 / scale)),
          width: Math.max(1, Math.ceil((word.bbox.x1 - word.bbox.x0) / scale)),
          height: Math.max(1, Math.ceil((word.bbox.y1 - word.bbox.y0) / scale)),
        },
      }));
    const firstWords = layoutWords(first);
    const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const hasType = firstWords.some((word) => normalized(word.text) === "type");
    const hasPhone = firstWords.some((word) => normalized(word.text) === "phone" && !word.text.includes("#"));
    const hasCityState = firstWords.some((word) => normalized(word.text) === "city state");
    if (hasType && (hasPhone || hasCityState)) {
      return { text: first.text.replace(/\s+/g, " ").trim(), confidence: first.confidence, words: firstWords };
    }

    // Sparse-text segmentation recovers small grid headers that AUTO can omit on
    // a docked or scaled Reynolds window. Merge only non-duplicate local words.
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: "1", tessedit_char_whitelist: "" });
    const second = (await worker.recognize(prepared, {}, { text: true, blocks: true })).data;
    const words = [...firstWords];
    for (const candidate of layoutWords(second)) {
      const duplicate = words.some((existing) => normalized(existing.text) === normalized(candidate.text)
        && Math.abs(existing.rect.x - candidate.rect.x) <= 8 && Math.abs(existing.rect.y - candidate.rect.y) <= 8);
      if (!duplicate) words.push(candidate);
    }
    return {
      text: `${first.text} ${second.text}`.replace(/\s+/g, " ").trim(),
      confidence: Math.max(first.confidence, second.confidence),
      words,
    };
  }

  async recognizeVin(image: Buffer): Promise<TextRecognition> {
    const worker = await this.getWorker();
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE, tessedit_char_whitelist: "ABCDEFGHJKLMNPRSTUVWXYZ0123456789" });
    const { data } = await worker.recognize(this.upscale(image, 3));
    return { text: data.text.replace(/\s+/g, "").trim().toUpperCase(), confidence: data.confidence };
  }

  async recognizePhone(image: Buffer, minimumConfidence: number): Promise<PhoneAnalysis> {
    const worker = await this.getWorker();
    const prepared = this.upscale(image, 3);
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, tessedit_char_whitelist: "HMCWB()0123456789 .+-" });
    const first = await worker.recognize(prepared);
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, tessedit_char_whitelist: "HMCWB()0123456789 .+-" });
    const second = await worker.recognize(prepared);
    return analyzePhonePasses([
      { text: first.data.text, confidence: first.data.confidence },
      { text: second.data.text, confidence: second.data.confidence },
    ], minimumConfidence);
  }

  async dispose(): Promise<void> {
    if (!this.worker) return;
    const worker = await this.worker.catch(() => undefined);
    await worker?.terminate();
    this.worker = undefined;
  }

  private async getWorker(): Promise<Worker> {
    if (!this.worker) this.worker = this.create();
    return this.worker;
  }

  private async create(): Promise<Worker> {
    await fs.mkdir(this.cachePath, { recursive: true });
    const language = runtimeRequire("@tesseract.js-data/eng") as { langPath: string; gzip: boolean };
    const tesseractRoot = path.dirname(runtimeRequire.resolve("tesseract.js/package.json"));
    const coreRoot = path.dirname(runtimeRequire.resolve("tesseract.js-core/package.json"));
    return createWorker("eng", OEM.LSTM_ONLY, {
      langPath: unpackedPath(language.langPath),
      workerPath: unpackedPath(path.join(tesseractRoot, "src", "worker-script", "node", "index.js")),
      corePath: unpackedPath(coreRoot),
      cachePath: this.cachePath,
      cacheMethod: "readOnly",
      gzip: language.gzip,
      logger: () => undefined,
    });
  }

  private upscale(image: Buffer, scale: number): Buffer {
    const source = nativeImage.createFromBuffer(image);
    if (source.isEmpty()) throw new Error("The local Reynolds screen capture was empty.");
    const size = source.getSize();
    return source.resize({ width: Math.max(1, size.width * scale), height: Math.max(1, size.height * scale), quality: "best" }).toPNG();
  }
}
