import type { AdapterContext, AdapterExtraction, InventoryAdapter, PageSnapshot } from "./types";
import { GenericListingAdapter } from "./generic-listing";
import { StructuredInventoryAdapter } from "./structured-data";

export class InventoryAdapterRegistry {
  constructor(private readonly adapters: InventoryAdapter[] = [new StructuredInventoryAdapter(), new GenericListingAdapter()]) {}

  extract(snapshot: PageSnapshot, context: AdapterContext): AdapterExtraction[] {
    return this.adapters.map((adapter) => adapter.extract(snapshot, context)).filter((result) => result.candidates.length > 0);
  }
}
