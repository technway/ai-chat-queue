import type { MessageSender, MessageSendResult } from "../message-sender";
import type { QueueService } from "./queue.service";

export type QueueSendResult = MessageSendResult;

type QueueDrainStore = Pick<
  QueueService,
  | "claimNextPending"
  | "getState"
  | "markPending"
  | "markSent"
  | "markFailed"
  | "recordAttempt"
>;

export type QueueMessageSender = MessageSender;

export interface QueueDrainerOptions {
  readonly queue: QueueDrainStore;
  readonly sender: QueueMessageSender;
  readonly onSendStart?: (content: string) => void;
  readonly persistAttempt?: () => Promise<void>;
}

export class QueueDrainer {
  private armed = true;
  private blockedAttempt: { id: string; content: string } | null = null;
  private inFlight = false;
  private paused = false;
  private pausedAtId: string | null = null;
  private retryRequested = false;
  private stopped = false;
  private reconciling = false;

  constructor(private readonly options: QueueDrainerOptions) {}

  markGenerating(): void {
    if (!this.paused && !this.stopped) {
      this.armed = true;
    }
  }

  /**
   * Prevents the drainer from sending based on the current state alone. A
   * fresh explicit queue entry must wait for an observed turn (generating or
   * awaiting) that then completes, instead of being sent just because the
   * runtime currently reports available/unavailable.
   */
  disarm(): void {
    if (!this.stopped) {
      this.armed = false;
    }
  }

  pause(): void {
    this.paused = true;
  }

  resume({ arm = true }: { arm?: boolean } = {}): void {
    if (!this.stopped) {
      this.paused = false;
      if (arm) this.armed = true;
    }
  }

  pauseAt(id: string): boolean {
    const item = this.options.queue
      .getState()
      .items.find((candidate) => candidate.id === id);

    if (!item || item.status === "sent" || item.status === "sending") {
      return false;
    }

    this.pausedAtId = id;
    return true;
  }

  resumeAt(id?: string): void {
    if (id === undefined || this.pausedAtId === id) {
      this.pausedAtId = null;
      this.armed = true;
    }
  }

  reset(paused = false): void {
    if (this.stopped) {
      return;
    }

    this.armed = true;
    this.blockedAttempt = null;
    this.paused = paused;
    this.pausedAtId = null;
    this.retryRequested = false;
  }

  isWaitingForTurn(): boolean {
    return !this.armed && !this.inFlight;
  }

  reconcile(): void {
    if (this.reconciling || this.stopped) return;
    this.reconciling = true;
    try {
      // A restored in-flight send carries the pre-click transcript count, so
      // it can be confirmed after reload without ever clicking Send again.
      for (const item of this.options.queue.getState().items) {
        if (
          item.status === "failed" &&
          item.sendEvidence &&
          this.options.sender.acknowledge?.(item.content, item.sendEvidence)
        ) {
          this.options.queue.markSent(item.id);
        }
      }
      const blocked = this.blockedAttempt;
      if (!blocked) return;
      const item = this.options.queue
        .getState()
        .items.find((item) => item.id === blocked.id);
      if (item?.status !== "failed") {
        this.options.sender.forgetSend?.(blocked.content);
        this.blockedAttempt = null;
      } else if (
        this.options.sender.acknowledge?.(blocked.content, item.sendEvidence)
      ) {
        this.blockedAttempt = null;
        this.options.queue.markSent(blocked.id);
      }
    } finally {
      this.reconciling = false;
    }
  }

  async drainNext(): Promise<void> {
    this.reconcile();
    if (this.paused || this.stopped) {
      return;
    }

    if (this.inFlight) {
      // Do not lose an availability change that occurs while staging the text.
      this.retryRequested = true;
      return;
    }

    if (this.blockedAttempt || !this.armed) {
      return;
    }

    if (this.isPausedAtItem()) {
      return;
    }

    // Restored failures are a barrier too: later messages must not overtake
    // an uncertain submission after a reload or scope promotion.
    const firstUnsent = this.options.queue
      .getState()
      .items.find((item) => item.status !== "sent");
    if (firstUnsent?.status === "failed" || firstUnsent?.status === "sending")
      return;

    const item = this.options.queue.claimNextPending();

    if (!item) {
      return;
    }

    this.armed = false;
    this.inFlight = true;
    let staged = false;

    try {
      this.options.onSendStart?.(item.content);
      const result = this.options.persistAttempt
        ? await this.options.sender.send(
            item.content,
            undefined,
            async (evidence) => {
              if (!this.options.queue.recordAttempt(item.id, evidence))
                throw new Error("Queue item changed before submission");
              await this.options.persistAttempt?.();
            },
          )
        : await this.options.sender.send(item.content);

      if (result === "uncertain") {
        const evidence = this.options.queue
          .getState()
          .items.find((candidate) => candidate.id === item.id)?.sendEvidence;
        // The response can finish before the polling loop recognizes it.
        // Check durable transcript evidence once more before blocking the UI.
        if (this.options.sender.acknowledge?.(item.content, evidence)) {
          this.options.queue.markSent(item.id);
          return;
        }
        this.blockedAttempt = { id: item.id, content: item.content };
        this.options.queue.markFailed(item.id);
        return;
      }

      if (result === "deferred") {
        this.options.queue.markPending(item.id);
        this.armed = true;
        console.log("[ai-chat-queue] queue drain deferred", { id: item.id });
        return;
      }

      if (result === "staged") {
        this.options.queue.markPending(item.id);
        this.armed = true;
        staged = true;
        console.log("[ai-chat-queue] queued message staged", { id: item.id });
        return;
      }

      this.options.queue.markSent(item.id);
      console.log("[ai-chat-queue] queued message sent", { id: item.id });
    } catch (error) {
      this.blockedAttempt = { id: item.id, content: item.content };
      this.options.queue.markFailed(item.id);
      console.error("[ai-chat-queue] queue draining halted", {
        error,
        id: item.id,
      });
    } finally {
      this.inFlight = false;

      const shouldRetry = staged && this.retryRequested;
      this.retryRequested = false;

      if (shouldRetry) {
        await this.drainNext();
      }
    }
  }

  stop(): void {
    this.stopped = true;
  }

  private isPausedAtItem(): boolean {
    if (!this.pausedAtId) {
      return false;
    }

    const items = this.options.queue.getState().items;
    const barrierIndex = items.findIndex((item) => item.id === this.pausedAtId);

    if (
      barrierIndex === -1 ||
      items[barrierIndex]?.status === "sent" ||
      items[barrierIndex]?.status === "sending"
    ) {
      this.pausedAtId = null;
      return false;
    }

    const nextPendingIndex = items.findIndex(
      (item) => item.status === "pending",
    );

    return nextPendingIndex === -1 || nextPendingIndex >= barrierIndex;
  }
}
