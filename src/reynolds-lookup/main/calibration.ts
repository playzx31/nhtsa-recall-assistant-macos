import { randomUUID } from "node:crypto";
import type { CalibrationPointStep, ReynoldsCalibrationDraft, ReynoldsCalibrationProfile, ReynoldsPoint, ReynoldsRect } from "../shared/contracts";
import { CALIBRATION_STEPS } from "../shared/contracts";

function rectangle(first: ReynoldsPoint | undefined, second: ReynoldsPoint | undefined, name: string): ReynoldsRect {
  if (!first || !second) throw new Error(`${name} calibration is incomplete.`);
  const x = Math.min(first.x, second.x), y = Math.min(first.y, second.y);
  const width = Math.abs(second.x - first.x), height = Math.abs(second.y - first.y);
  if (width < 8 || height < 8) throw new Error(`${name} calibration is too small. Capture opposite corners of the requested region.`);
  return { x, y, width, height };
}

export class ReynoldsCalibrationManager {
  private draft?: ReynoldsCalibrationDraft;
  begin(windowTitle: string, clientWidth: number, clientHeight: number, dpi: number): ReynoldsCalibrationDraft {
    this.draft = { windowTitle, clientWidth, clientHeight, dpi, points: {}, nextStep: CALIBRATION_STEPS[0] };
    return structuredClone(this.draft);
  }
  capture(step: CalibrationPointStep, point: ReynoldsPoint): ReynoldsCalibrationDraft {
    if (!this.draft) throw new Error("Begin Reynolds calibration before capturing a point.");
    if (this.draft.nextStep !== step) throw new Error(`The next calibration target is ${this.draft.nextStep}, not ${step}.`);
    this.draft.points[step] = point;
    const nextIndex = CALIBRATION_STEPS.indexOf(step) + 1;
    this.draft.nextStep = CALIBRATION_STEPS[nextIndex];
    return structuredClone(this.draft);
  }
  complete(): ReynoldsCalibrationProfile {
    if (!this.draft || this.draft.nextStep) throw new Error("Finish every guided calibration target before saving the profile.");
    const profile: ReynoldsCalibrationProfile = {
      id: randomUUID(), createdAt: new Date().toISOString(), windowTitle: this.draft.windowTitle,
      clientWidth: this.draft.clientWidth, clientHeight: this.draft.clientHeight, dpi: this.draft.dpi,
      connectionRegion: rectangle(this.draft.points.connectionTopLeft, this.draft.points.connectionBottomRight, "Connection indicator"),
      pageTitleRegion: rectangle(this.draft.points.pageTitleTopLeft, this.draft.points.pageTitleBottomRight, "Page title"),
      vinInputRegion: rectangle(this.draft.points.vinTopLeft, this.draft.points.vinBottomRight, "VIN input"),
      resultsRegion: rectangle(this.draft.points.resultsTopLeft, this.draft.points.resultsBottomRight, "Results grid"),
      phoneHeaderRegion: rectangle(this.draft.points.phoneHeaderTopLeft, this.draft.points.phoneHeaderBottomRight, "Phone header"),
      phoneDataRegion: rectangle(this.draft.points.phoneDataTopLeft, this.draft.points.phoneDataBottomRight, "Phone data"),
    };
    for (const [name, region] of Object.entries(profile).filter(([, value]) => value && typeof value === "object" && "width" in value) as Array<[string, ReynoldsRect]>) {
      if (region.x + region.width > profile.clientWidth || region.y + region.height > profile.clientHeight) throw new Error(`${name} extends outside the calibrated Reynolds client window.`);
    }
    return profile;
  }
  reset(): void { this.draft = undefined; }
  snapshot(): ReynoldsCalibrationDraft | undefined { return this.draft ? structuredClone(this.draft) : undefined; }
}
