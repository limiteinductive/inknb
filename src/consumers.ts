import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { z } from "zod";

export const hookConsumerSchema = z.object({
  name: z.string(),
  target: z.string(),
  documentId: z.string().uuid().nullable(),
  kinds: z.array(z.string()),
  connected: z.boolean(),
  state: z.enum(["active", "retrying", "failed", "disconnected"]),
  lastCursor: z.number().int().nonnegative(),
  failedCursor: z.number().int().nonnegative().nullable(),
  failedEventId: z.string().uuid().nullable(),
  failedEventKind: z.string().nullable(),
  failedRequestId: z.string().uuid().nullable(),
  attempts: z.number().int().nonnegative(),
  error: z.string().nullable(),
  deadLetters: z.number().int().nonnegative(),
  deadLetterRequests: z
    .array(
      z.object({
        requestId: z.string().uuid(),
        attempts: z.number().int().nonnegative(),
        error: z.string(),
      }),
    )
    .default([]),
  updatedAt: z.string(),
  lastSeenAt: z.string(),
});

export type HookConsumer = z.infer<typeof hookConsumerSchema>;

export function matchingConsumers(
  consumers: readonly HookConsumer[],
  documentId?: string | null,
  eventKind?: string,
): HookConsumer[] {
  return consumers.filter((consumer) => {
    if (documentId && consumer.documentId && consumer.documentId !== documentId)
      return false;
    if (
      eventKind &&
      consumer.kinds.length > 0 &&
      !consumer.kinds.includes(eventKind)
    )
      return false;
    return (
      consumer.connected ||
      consumer.state === "retrying" ||
      consumer.state === "failed" ||
      Boolean(consumer.error) ||
      consumer.deadLetters > 0
    );
  });
}

export function consumersForRequest(
  consumers: readonly HookConsumer[],
  requestId: string,
): HookConsumer[] {
  return consumers.map((consumer) => ({
    ...consumer,
    deadLetterRequests: consumer.deadLetterRequests.filter(
      (deadLetter) => deadLetter.requestId === requestId,
    ),
  }));
}

export function failingConsumerForRequest(
  consumers: readonly HookConsumer[],
  documentId: string,
  requestId: string,
): HookConsumer | null {
  const matching = matchingConsumers(consumers, documentId, "request.created");
  const candidates = matching.filter(
    (consumer) =>
      (consumer.state === "retrying" || consumer.state === "failed") &&
      Boolean(consumer.error),
  );
  const abandoned = consumersForRequest(matching, requestId).find(
    (consumer) => consumer.deadLetterRequests.length > 0,
  );
  return (
    candidates.find((consumer) => consumer.failedRequestId === requestId) ??
    (abandoned ? { ...abandoned, ...abandoned.deadLetterRequests[0] } : null) ??
    candidates.find(
      (consumer) => consumer.connected && !consumer.failedRequestId,
    ) ??
    candidates.find((consumer) => consumer.connected) ??
    null
  );
}

class HookConsumerStore {
  private state: HookConsumer[] = [];
  private listeners = new Set<() => void>();
  private started = false;
  private refreshing: Promise<void> | null = null;
  private refreshAgain = false;

  getSnapshot = (): HookConsumer[] => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    this.start();
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(consumers: HookConsumer[]): void {
    this.state = consumers;
    for (const listener of this.listeners) listener();
  }

  start(): void {
    if (this.started) return;
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window))
      return;
    this.started = true;
    void this.refresh();
    void listen("inknb-consumers", () => {
      void this.refresh();
    }).catch(() => undefined);
  }

  refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = invoke("consumer_statuses")
      .then((result) => {
        this.set(hookConsumerSchema.array().parse(result));
      })
      .catch(() => undefined)
      .finally(() => {
        this.refreshing = null;
        if (this.refreshAgain) {
          this.refreshAgain = false;
          void this.refresh();
        }
      });
    return this.refreshing;
  }
}

export const hookConsumers = new HookConsumerStore();
