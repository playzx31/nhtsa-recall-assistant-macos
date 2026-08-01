import type { ReynoldsWorkflowState } from "./contracts";

const TERMINAL_RESULTS = new Set<ReynoldsWorkflowState>(["NO_RECORD", "FOUND_NO_PHONE"]);
const TRANSITIONS: Record<ReynoldsWorkflowState, readonly ReynoldsWorkflowState[]> = {
  IDLE: ["INSPECTING_WORKBOOK", "READY"],
  INSPECTING_WORKBOOK: ["READY", "NEEDS_ATTENTION"],
  READY: ["PREFLIGHT", "IDLE"],
  PREFLIGHT: ["LOAD_ROW", "NEEDS_ATTENTION", "STOPPING"],
  LOAD_ROW: ["VALIDATE_ROW", "COMPLETE", "STOPPING"],
  VALIDATE_ROW: ["LOCK_TRANSACTION", "COMPLETE_ROW", "LOAD_ROW", "NEEDS_ATTENTION"],
  LOCK_TRANSACTION: ["VERIFY_REYNOLDS", "NEEDS_ATTENTION"],
  VERIFY_REYNOLDS: ["FOCUS_VIN_FIELD", "NEEDS_ATTENTION", "PAUSE_REQUESTED", "STOPPING"],
  FOCUS_VIN_FIELD: ["ENTER_VIN", "NEEDS_ATTENTION"],
  ENTER_VIN: ["VERIFY_ENTERED_VIN", "NEEDS_ATTENTION"],
  VERIFY_ENTERED_VIN: ["ENTER_VIN", "CAPTURE_RESULT_BASELINE", "NEEDS_ATTENTION"],
  CAPTURE_RESULT_BASELINE: ["TRIGGER_SEARCH", "NEEDS_ATTENTION"],
  TRIGGER_SEARCH: ["WAIT_FOR_RESULT", "NEEDS_ATTENTION"],
  WAIT_FOR_RESULT: ["RESULT_FOUND", "NO_RECORD", "RETRY_SEARCH", "NEEDS_ATTENTION", "PAUSE_REQUESTED", "STOPPING"],
  RESULT_FOUND: ["READ_PHONE_REGION", "NEEDS_ATTENTION"],
  NO_RECORD: ["SAVE", "PAUSE_REQUESTED", "STOPPING"],
  READ_PHONE_REGION: ["VALIDATE_PHONE", "NEEDS_ATTENTION"],
  VALIDATE_PHONE: ["VERIFY_WORKBOOK_ROW", "FOUND_NO_PHONE", "NEEDS_ATTENTION"],
  FOUND_NO_PHONE: ["SAVE", "PAUSE_REQUESTED", "STOPPING"],
  VERIFY_WORKBOOK_ROW: ["WRITE_PHONE", "SYNC_ERROR"],
  WRITE_PHONE: ["SAVE", "SYNC_ERROR"],
  SAVE: ["COMPLETE_ROW", "SYNC_ERROR", "NEEDS_ATTENTION"],
  COMPLETE_ROW: ["LOAD_ROW", "PAUSE_REQUESTED", "STOPPING", "COMPLETE"],
  RETRY_SEARCH: ["WAIT_FOR_RESULT", "NEEDS_ATTENTION"],
  NEEDS_ATTENTION: ["PREFLIGHT", "VERIFY_REYNOLDS", "WAIT_FOR_RESULT", "PAUSED", "STOPPING"],
  SYNC_ERROR: ["NEEDS_ATTENTION", "STOPPING"],
  PAUSE_REQUESTED: ["PAUSED", "SAVE", "COMPLETE_ROW"],
  PAUSED: ["PREFLIGHT", "VERIFY_REYNOLDS", "WAIT_FOR_RESULT", "STOPPING"],
  STOPPING: ["STOPPED"],
  STOPPED: ["READY", "IDLE"],
  COMPLETE: ["READY", "IDLE"],
};

export function canTransition(from: ReynoldsWorkflowState, to: ReynoldsWorkflowState): boolean {
  if (TERMINAL_RESULTS.has(from) && to === "RETRY_SEARCH") return false;
  return TRANSITIONS[from].includes(to);
}

export class ReynoldsStateMachine {
  constructor(private value: ReynoldsWorkflowState = "IDLE") {}
  get state(): ReynoldsWorkflowState { return this.value; }
  restore(state: ReynoldsWorkflowState): void { this.value = state; }
  transition(next: ReynoldsWorkflowState): ReynoldsWorkflowState {
    if (!canTransition(this.value, next)) throw new Error(`Unsafe Reynolds state transition: ${this.value} -> ${next}.`);
    this.value = next;
    return this.value;
  }
}

export class ReynoldsActionBudget {
  private searchTriggers = 0;
  readonly inputActions: string[] = [];

  recordInput(action: "focus-vin" | "select-vin" | "type-vin"): void { this.inputActions.push(action); }
  recordSearch(exceptional = false): number {
    const maximum = exceptional ? 2 : 1;
    if (this.searchTriggers >= maximum) throw new Error("The Reynolds Search action budget has been exhausted for this VIN.");
    if (!exceptional && this.searchTriggers !== 0) throw new Error("Normal Reynolds processing permits exactly one Search action.");
    this.searchTriggers += 1;
    return this.searchTriggers;
  }
  assertClickTarget(target: "vin" | "search" | "results" | "phone" | "other"): void {
    if (target !== "vin" && target !== "search") throw new Error(`Blocked forbidden Reynolds click target: ${target}.`);
  }
  get searchTriggerCount(): number { return this.searchTriggers; }
}
