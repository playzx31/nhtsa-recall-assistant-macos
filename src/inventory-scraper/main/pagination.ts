export class PaginationGuard {
  private readonly visited = new Set<string>();
  private noGrowthCycles = 0;

  constructor(
    private readonly maximumPages = 250,
    private readonly maximumNoGrowthCycles = 3,
  ) {}

  canVisit(url: string): boolean {
    return this.visited.size < this.maximumPages && !this.visited.has(this.key(url));
  }

  markVisited(url: string): void { this.visited.add(this.key(url)); }

  recordGrowth(before: number, after: number): boolean {
    this.noGrowthCycles = after > before ? 0 : this.noGrowthCycles + 1;
    return this.noGrowthCycles < this.maximumNoGrowthCycles;
  }

  get pagesVisited(): number { return this.visited.size; }

  private key(url: string): string {
    try {
      const parsed = new URL(url);
      parsed.hash = "";
      return parsed.toString();
    } catch { return url; }
  }
}

export class DynamicExpansionGuard {
  private iterations = 0;
  private noGrowthCycles = 0;
  private previousHeight = 0;

  constructor(
    private readonly maximumIterations = 30,
    private readonly maximumNoGrowthCycles = 3,
  ) {}

  canContinue(): boolean {
    return this.iterations < this.maximumIterations && this.noGrowthCycles < this.maximumNoGrowthCycles;
  }

  recordHeight(height: number): boolean {
    this.iterations += 1;
    this.noGrowthCycles = height > this.previousHeight ? 0 : this.noGrowthCycles + 1;
    this.previousHeight = Math.max(this.previousHeight, height);
    return this.canContinue();
  }
}
