import { describe, expect, it, vi } from "vitest";
import { MessageQueue } from "./queue";
import { QueueService } from "./queue.service";
import { QueueDrainer, type QueueSendResult } from "./queue-drainer";

function createQueue() {
  let id = 0;

  return new QueueService(
    new MessageQueue({
      createId: () => {
        id += 1;
        return `message-${id}`;
      },
      now: () => 123,
    }),
  );
}

describe("QueueDrainer", () => {
  it("sends one queued message during each availability window", async () => {
    const queue = createQueue();
    const first = queue.enqueue("First");
    const second = queue.enqueue("Second");
    const sender = { send: vi.fn(() => "sent" as const) };
    const drainer = new QueueDrainer({ queue, sender });

    await drainer.drainNext();
    await drainer.drainNext();

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledWith("First");
    expect(queue.getState().items).toEqual([
      { ...first, status: "sent" },
      second,
    ]);

    drainer.markGenerating();
    await drainer.drainNext();

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(sender.send).toHaveBeenLastCalledWith("Second");
    expect(queue.getState().items[1]?.status).toBe("sent");
  });

  it("does not start a second send while one is in flight", async () => {
    const queue = createQueue();
    queue.enqueue("First");
    queue.enqueue("Second");
    let finishSend: ((result: QueueSendResult) => void) | undefined;
    const sender = {
      send: vi.fn(
        () =>
          new Promise<QueueSendResult>((resolve) => {
            finishSend = resolve;
          }),
      ),
    };
    const drainer = new QueueDrainer({ queue, sender });

    const firstDrain = drainer.drainNext();
    await drainer.drainNext();
    drainer.markGenerating();
    await drainer.drainNext();

    expect(sender.send).toHaveBeenCalledTimes(1);

    finishSend?.("sent");
    await firstDrain;
    expect(queue.getState().counts.sent).toBe(1);
    expect(queue.getState().counts.pending).toBe(1);
  });

  it("keeps a deferred message pending and preserves normal interaction", async () => {
    const queue = createQueue();
    const item = queue.enqueue("Queued message");
    const sender = {
      send: vi
        .fn<() => QueueSendResult>()
        .mockReturnValueOnce("deferred")
        .mockReturnValueOnce("sent"),
    };
    const drainer = new QueueDrainer({ queue, sender });

    await drainer.drainNext();

    expect(queue.getState().items[0]).toEqual(item);

    await drainer.drainNext();

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(queue.getState().items[0]?.status).toBe("sent");
  });

  it("retries a staged message when availability changes", async () => {
    const queue = createQueue();
    const item = queue.enqueue("Queued message");
    const sender = {
      send: vi
        .fn<() => QueueSendResult>()
        .mockReturnValueOnce("staged")
        .mockReturnValueOnce("sent"),
    };
    const drainer = new QueueDrainer({ queue, sender });

    await drainer.drainNext();

    expect(queue.getState().items[0]).toEqual(item);

    await drainer.drainNext();

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(queue.getState().items[0]?.status).toBe("sent");
  });

  it("does not miss availability while a message is being staged", async () => {
    const queue = createQueue();
    queue.enqueue("Queued message");
    let finishStaging: ((result: QueueSendResult) => void) | undefined;
    const sender = {
      send: vi
        .fn<() => QueueSendResult | Promise<QueueSendResult>>()
        .mockImplementationOnce(
          () =>
            new Promise<QueueSendResult>((resolve) => {
              finishStaging = resolve;
            }),
        )
        .mockReturnValueOnce("sent"),
    };
    const drainer = new QueueDrainer({ queue, sender });

    const staging = drainer.drainNext();
    await drainer.drainNext();
    finishStaging?.("staged");
    await staging;

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(queue.getState().items[0]?.status).toBe("sent");
  });

  it("retains a failed item and halts later sends", async () => {
    const queue = createQueue();
    queue.enqueue("Fails");
    queue.enqueue("Must wait");
    const sender = {
      send: vi.fn(() => {
        throw new Error("ChatGPT DOM changed");
      }),
    };
    const drainer = new QueueDrainer({ queue, sender });

    await drainer.drainNext();
    drainer.markGenerating();
    await drainer.drainNext();

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(queue.getState().counts.failed).toBe(1);
    expect(queue.getState().counts.pending).toBe(1);
  });

  it("resets halted state when the conversation changes", async () => {
    const queue = createQueue();
    const failed = queue.enqueue("Fails in the previous chat");
    const sender = {
      send: vi
        .fn<() => QueueSendResult>()
        .mockImplementationOnce(() => {
          throw new Error("Previous chat failed");
        })
        .mockReturnValueOnce("sent"),
    };
    const drainer = new QueueDrainer({ queue, sender });

    await drainer.drainNext();
    queue.remove(failed.id);
    queue.enqueue("Send in the current chat");
    drainer.reset();
    await drainer.drainNext();

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(queue.getState().counts.sent).toBe(1);
  });

  it("keeps messages pending while paused and resumes safely", async () => {
    const queue = createQueue();
    queue.enqueue("Wait for confirmation");
    const sender = { send: vi.fn(() => "sent" as const) };
    const drainer = new QueueDrainer({ queue, sender });

    drainer.pause();
    await drainer.drainNext();

    expect(sender.send).not.toHaveBeenCalled();
    expect(queue.getState().counts.pending).toBe(1);

    drainer.resume();
    await drainer.drainNext();

    expect(sender.send).toHaveBeenCalledWith("Wait for confirmation");
    expect(queue.getState().counts.sent).toBe(1);
  });

  it("drains messages before an edit barrier and waits at the edited item", async () => {
    const queue = createQueue();
    const first = queue.enqueue("First");
    const edited = queue.enqueue("Edit this");
    const last = queue.enqueue("Last");
    const sender = { send: vi.fn(() => "sent" as const) };
    const drainer = new QueueDrainer({ queue, sender });

    expect(drainer.pauseAt(edited.id)).toBe(true);
    await drainer.drainNext();

    expect(sender.send).toHaveBeenCalledWith(first.content);
    expect(queue.getState().items).toEqual([
      { ...first, status: "sent" },
      edited,
      last,
    ]);

    drainer.markGenerating();
    await drainer.drainNext();
    expect(sender.send).toHaveBeenCalledTimes(1);

    drainer.resumeAt(edited.id);
    await drainer.drainNext();

    expect(sender.send).toHaveBeenLastCalledWith(edited.content);
    expect(queue.getState().items[1]?.status).toBe("sent");
  });

  it("does not drain a fresh entry until a turn is observed", async () => {
    const queue = createQueue();
    queue.enqueue("Wait for a turn");
    const sender = { send: vi.fn(() => "sent" as const) };
    const drainer = new QueueDrainer({ queue, sender });

    drainer.disarm();
    await drainer.drainNext();

    expect(sender.send).not.toHaveBeenCalled();
    expect(queue.getState().counts.pending).toBe(1);

    drainer.markGenerating();
    await drainer.drainNext();

    expect(sender.send).toHaveBeenCalledWith("Wait for a turn");
    expect(queue.getState().counts.sent).toBe(1);
  });

  it("does not arm an idle queue when a draft pause is released", async () => {
    const queue = createQueue();
    queue.enqueue("Wait for a turn");
    const sender = { send: vi.fn(() => "sent" as const) };
    const drainer = new QueueDrainer({ queue, sender });

    drainer.disarm();
    drainer.pause();
    drainer.resume({ arm: false });
    await drainer.drainNext();
    expect(sender.send).not.toHaveBeenCalled();

    drainer.markGenerating();
    await drainer.drainNext();
    expect(sender.send).toHaveBeenCalledWith("Wait for a turn");
  });

  it("does nothing after cleanup", async () => {
    const queue = createQueue();
    queue.enqueue("Do not send");
    const sender = { send: vi.fn(() => "sent" as const) };
    const drainer = new QueueDrainer({ queue, sender });

    drainer.stop();
    drainer.markGenerating();
    await drainer.drainNext();

    expect(sender.send).not.toHaveBeenCalled();
    expect(queue.getState().counts.pending).toBe(1);
  });
  it("retains an uncertain attempt and blocks later automatic sends", async () => {
    const queue = createQueue();
    queue.enqueue("May already be accepted");
    queue.enqueue("Must not overtake it");
    const sender = { send: vi.fn(() => "uncertain" as const) };
    const drainer = new QueueDrainer({ queue, sender });
    await drainer.drainNext();
    drainer.markGenerating();
    drainer.resume();
    await drainer.drainNext();
    expect(queue.getState().counts.failed).toBe(1);
    expect(queue.getState().counts.pending).toBe(1);
    expect(sender.send).toHaveBeenCalledOnce();
    // A reload or conversation promotion cannot bypass the failure barrier.
    drainer.reset();
    await drainer.drainNext();
    expect(sender.send).toHaveBeenCalledOnce();
  });
  it("settles late acceptance and continues without retrying the accepted item", async () => {
    const queue = createQueue();
    const first = queue.enqueue("Slow acceptance");
    queue.enqueue("Next message");
    let accepted = false;
    const sender = {
      send: vi
        .fn<() => QueueSendResult>()
        .mockReturnValueOnce("uncertain")
        .mockReturnValue("sent"),
      acknowledge: vi.fn(() => accepted),
    };
    const drainer = new QueueDrainer({ queue, sender });
    await drainer.drainNext();
    accepted = true;
    drainer.markGenerating();
    drainer.reconcile();
    expect(queue.getState().items[0]).toEqual({ ...first, status: "sent" });
    await drainer.drainNext();
    expect(sender.send.mock.calls).toEqual([
      ["Slow acceptance"],
      ["Next message"],
    ]);
    expect(queue.getState().counts.sent).toBe(2);
  });

  it.each(["removed", "confirmed"])(
    "unblocks after a failed item is %s",
    async (resolution) => {
      const queue = createQueue();
      const first = queue.enqueue("Review this");
      queue.enqueue("Continue");
      const sender = {
        send: vi
          .fn<() => QueueSendResult>()
          .mockReturnValueOnce("uncertain")
          .mockReturnValue("sent"),
        forgetSend: vi.fn(),
      };
      const drainer = new QueueDrainer({ queue, sender });
      await drainer.drainNext();
      if (resolution === "removed") queue.remove(first.id);
      else queue.markSent(first.id);
      drainer.reconcile();
      drainer.resume();
      await drainer.drainNext();
      expect(sender.forgetSend).toHaveBeenCalledWith("Review this");
      expect(sender.send.mock.calls).toEqual([["Review this"], ["Continue"]]);
    },
  );
  it("confirms a restored interrupted send using its saved evidence", () => {
    const evidence = {
      matchingMessages: 2,
      conversationUrl: "https://chatgpt.com/c/test",
    };
    const queue = new QueueService(
      new MessageQueue({
        initialItems: [
          {
            id: "delivered",
            content: "Already delivered",
            createdAt: 1,
            status: "failed",
            sendEvidence: evidence,
          },
          { id: "next", content: "Next", createdAt: 2, status: "pending" },
        ],
      }),
    );
    const sender = {
      send: vi.fn(() => "sent" as const),
      acknowledge: vi.fn(() => true),
    };
    const drainer = new QueueDrainer({ queue, sender });
    drainer.reconcile();
    expect(sender.acknowledge).toHaveBeenCalledWith(
      "Already delivered",
      evidence,
    );
    expect(queue.getState().items[0]?.status).toBe("sent");
    expect(queue.getState().items[1]?.status).toBe("pending");
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("persists send evidence before dispatching the page submission", async () => {
    const queue = createQueue();
    const item = queue.enqueue("Record before click");
    const evidence = {
      matchingMessages: 0,
      conversationUrl: "https://chatgpt.com/c/test",
    };
    let persisted = false;
    const sender = {
      send: vi.fn(
        async (
          _content: string,
          _guard?: () => boolean,
          record?: import("../message-sender").RecordSendAttempt,
        ) => {
          await record?.(evidence);
          expect(persisted).toBe(true);
          expect(queue.getState().items[0]?.sendEvidence).toEqual(evidence);
          return "uncertain" as const;
        },
      ),
    };
    const drainer = new QueueDrainer({
      queue,
      sender,
      persistAttempt: async () => {
        persisted = true;
      },
    });
    await drainer.drainNext();
    expect(queue.getState().items[0]).toEqual({
      ...item,
      status: "failed",
      sendEvidence: evidence,
    });
  });
  it("checks final acceptance before showing an unconfirmed-send warning", async () => {
    const queue = createQueue();
    queue.enqueue("Already accepted");
    const sender = {
      send: vi.fn(() => "uncertain" as const),
      acknowledge: vi.fn(() => true),
    };
    const drainer = new QueueDrainer({ queue, sender });
    await drainer.drainNext();
    expect(queue.getState().counts.failed).toBe(0);
    expect(queue.getState().counts.sent).toBe(1);
    expect(sender.send).toHaveBeenCalledOnce();
  });
});
