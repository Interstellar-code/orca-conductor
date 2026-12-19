import type { ItemFlow } from "../shared/item-flow";
import type { AppendFactoryEventInput, CreateWorkItemInput, FactoryEvent, FactoryEventAction, FactoryEventKind, SetWorkItemStageInput, WorkItem, WorkItemStatus } from "../shared/work-items";
import type { EventLog } from "./event-log";
import type { FlowLease, WorkItems } from "./work-items";

export type FactoryWriteEvent = Omit<AppendFactoryEventInput, "kind" | "action"> & {
  [K in FactoryEventKind]: { kind: K; action: FactoryEventAction<K> }
}[FactoryEventKind];

export class FactoryWriter {
  constructor(
    private readonly items: WorkItems,
    private readonly events: EventLog,
    private readonly clock: () => string,
    private readonly log?: (message: string) => void,
  ) {}

  createItem(input: CreateWorkItemInput) {
    return this.items.create(input, this.clock());
  }

  /** The synchronous predicate must only check the item's identity. */
  createItemOnce(input: CreateWorkItemInput, matches: (item: WorkItem) => boolean, at?: string) {
    return this.items.createOnce(input, at ?? this.clock(), matches);
  }

  async moveItem(id: string, stage: SetWorkItemStageInput, audit?: FactoryWriteEvent): Promise<{
    item: WorkItem; event: FactoryEvent | null; eventError: Error | null;
  }> {
    const now = this.clock();
    const item = await this.items.setStage(id, stage, now);
    if (!audit) return { item, event: null, eventError: null };
    try {
      const event = await this.events.append({ ...audit, itemId: item.id, projectId: item.projectId, runId: audit.runId ?? stage.runId }, now);
      return { item, event, eventError: null };
    } catch (error) {
      const eventError = error instanceof Error ? error : new Error(String(error));
      this.log?.(`Work item ${id} moved, but its event could not be recorded: ${eventError.message}`);
      return { item, event: null, eventError };
    }
  }

  setFlowState(id: string, flow: ItemFlow | null, status: WorkItemStatus, now = this.clock()) {
    return this.items.setFlowState(id, flow, status, now);
  }

  setStatus(id: string, status: WorkItemStatus, note?: string) {
    return this.items.setStatus(id, status, this.clock(), note);
  }

  queuedItems(projectId: string) {
    return this.items.queuedItems(projectId);
  }

  record(event: FactoryWriteEvent) {
    return this.events.append(event, this.clock());
  }

  recordOnce(operationId: string, event: FactoryWriteEvent, at: string, lease?: FlowLease) {
    return this.events.appendOnce(operationId, event, at, lease);
  }

  recordUnlessStopped(event: FactoryWriteEvent, at: string, stopped: () => boolean) {
    return this.events.appendUnlessStopped(event, at, stopped);
  }
}
