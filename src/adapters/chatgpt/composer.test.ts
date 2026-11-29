import { describe, expect, it, vi } from "vitest";
import { ChatGptComposerAdapter } from "./composer";
import { CHATGPT_SELECTORS } from "./selectors";

function createTarget(matchedSelector: string): Element {
  const element = {
    matches: vi.fn((selector: string) => selector === matchedSelector),
    closest: vi.fn((selector: string) =>
      selector === matchedSelector ? element : null,
    ),
  };

  return element as unknown as Element;
}

function includesSelector(
  selectors: readonly string[],
  selector: string,
): boolean {
  return selectors.some((candidate) => candidate === selector);
}

describe("ChatGptComposerAdapter", () => {
  it("identifies composer and send-button event targets", () => {
    const composer = createTarget(CHATGPT_SELECTORS.composer[0]);
    const sendButton = createTarget(CHATGPT_SELECTORS.sendButton[0]);
    const adapter = new ChatGptComposerAdapter({
      querySelectorAll: vi.fn(
        () => [],
      ) as unknown as ParentNode["querySelectorAll"],
    });

    expect(adapter.isComposerTarget(composer)).toBe(true);
    expect(adapter.isSendButtonTarget(sendButton)).toBe(true);
    expect(adapter.isComposerTarget(sendButton)).toBe(false);
    expect(adapter.isSendButtonTarget(null)).toBe(false);
  });

  it("reads and clears a textarea composer", () => {
    const dispatchEvent = vi.fn();
    const composer = {
      value: "Queued from textarea",
      textContent: "ignored",
      dispatchEvent,
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter({
      querySelectorAll: vi.fn((selector: string) =>
        selector === CHATGPT_SELECTORS.composer[0] ? [composer] : [],
      ) as unknown as ParentNode["querySelectorAll"],
    });

    expect(adapter.readMessage()).toBe("Queued from textarea");

    adapter.clearMessage();

    expect("value" in composer && composer.value).toBe("");
    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "input", bubbles: true }),
    );
  });

  it("reads and clears a contenteditable composer", () => {
    const dispatchEvent = vi.fn();
    const composer = {
      innerText: "First paragraph\nSecond paragraph",
      textContent: "First paragraphSecond paragraph",
      dispatchEvent,
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter({
      querySelectorAll: vi.fn(() => [
        composer,
      ]) as unknown as ParentNode["querySelectorAll"],
    });

    expect(adapter.readMessage()).toBe("First paragraph\nSecond paragraph");

    adapter.clearMessage();

    expect(composer.textContent).toBe("");
    expect(dispatchEvent).toHaveBeenCalledTimes(2);
    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "input", bubbles: true }),
    );
    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "change", bubbles: true }),
    );
  });

  it("returns the composer focus when requested", () => {
    const focus = vi.fn();
    const composer = {
      value: "Queued from textarea",
      dispatchEvent: vi.fn(),
      focus,
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter({
      querySelectorAll: vi.fn((selector: string) =>
        selector === CHATGPT_SELECTORS.composer[0] ? [composer] : [],
      ) as unknown as ParentNode["querySelectorAll"],
    });

    adapter.focusMessage();

    expect(focus).toHaveBeenCalledWith({ preventScroll: false });
  });

  it("skips hidden composer matches in favor of the visible composer", () => {
    const hiddenComposer = {
      value: "Hidden draft",
      hidden: true,
    } as unknown as Element;
    const visibleComposer = {
      value: "Visible draft",
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter({
      querySelectorAll: vi.fn((selector: string) => {
        if (selector === CHATGPT_SELECTORS.composer[0]) {
          return [hiddenComposer, visibleComposer];
        }

        return [];
      }) as unknown as ParentNode["querySelectorAll"],
    });

    expect(adapter.readMessage()).toBe("Visible draft");
  });

  it("writes and submits a queued message", async () => {
    const composer = {
      value: "",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const acceptedMessages: Element[] = [];
    const sendButton = {
      disabled: false,
      getAttribute: vi.fn(() => null),
      closest: vi.fn(() => null),
      click: vi.fn(() => {
        if ("value" in composer) {
          acceptedMessages.push({ textContent: composer.value } as Element);
          composer.value = "";
        }
      }),
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) => {
          if (selector === '[data-message-author-role="user"]')
            return acceptedMessages;
          if (includesSelector(CHATGPT_SELECTORS.composer, selector)) {
            return [composer];
          }

          if (includesSelector(CHATGPT_SELECTORS.sendButton, selector)) {
            return [sendButton];
          }

          return [];
        }) as unknown as ParentNode["querySelectorAll"],
      },
      async () => undefined,
    );

    await expect(adapter.send("First line\nSecond line")).resolves.toBe("sent");
    expect("value" in composer && composer.value).toBe("");
    expect(composer.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "input", bubbles: true }),
    );
    expect("click" in sendButton && sendButton.click).toHaveBeenCalledOnce();
  });

  it("uses the current ChatGPT composer submit button selector", async () => {
    const composer = {
      value: "",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const acceptedMessages: Element[] = [];
    const sendButton = {
      disabled: false,
      getAttribute: vi.fn(() => null),
      closest: vi.fn(() => null),
      click: vi.fn(() => {
        if ("value" in composer) {
          acceptedMessages.push({ textContent: composer.value } as Element);
          composer.value = "";
        }
      }),
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) => {
          if (selector === '[data-message-author-role="user"]')
            return acceptedMessages;
          if (selector === CHATGPT_SELECTORS.composer[0]) {
            return [composer];
          }

          if (selector === "#composer-submit-button") {
            return [sendButton];
          }

          return [];
        }) as unknown as ParentNode["querySelectorAll"],
      },
      async () => undefined,
    );

    await expect(adapter.send("Queued message")).resolves.toBe("sent");
    expect("click" in sendButton && sendButton.click).toHaveBeenCalledOnce();
  });

  it("uses the signed-in composer submit button fallback", async () => {
    const composer = {
      value: "",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const acceptedMessages: Element[] = [];
    const sendButton = {
      disabled: false,
      getAttribute: vi.fn(() => null),
      closest: vi.fn(() => null),
      querySelector: vi.fn(() => null),
      click: vi.fn(() => {
        if ("value" in composer) {
          acceptedMessages.push({ textContent: composer.value } as Element);
          composer.value = "";
        }
      }),
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) => {
          if (selector === '[data-message-author-role="user"]')
            return acceptedMessages;
          if (selector === CHATGPT_SELECTORS.composer[0]) {
            return [composer];
          }

          if (
            selector ===
            'form[data-type="unified-composer"] button.composer-submit-button-color'
          ) {
            return [sendButton];
          }

          return [];
        }) as unknown as ParentNode["querySelectorAll"],
      },
      async () => undefined,
    );

    await expect(adapter.send("Queued message")).resolves.toBe("sent");
    expect("click" in sendButton && sendButton.click).toHaveBeenCalledOnce();
  });

  it("does not treat the signed-in voice control as a send button", async () => {
    const composer = {
      value: "",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const acceptedMessages: Element[] = [];
    const voiceButton = {
      disabled: false,
      getAttribute: vi.fn(() => "Start Voice"),
      closest: vi.fn(() => null),
      querySelector: vi.fn(() => null),
      click: vi.fn(),
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) => {
          if (selector === '[data-message-author-role="user"]')
            return acceptedMessages;
          if (selector === CHATGPT_SELECTORS.composer[0]) {
            return [composer];
          }

          if (
            selector ===
            'form[data-type="unified-composer"] button.composer-submit-button-color'
          ) {
            return [voiceButton];
          }

          return [];
        }) as unknown as ParentNode["querySelectorAll"],
      },
      async () => undefined,
    );

    await expect(adapter.send("Queued message")).resolves.toBe("staged");
    expect("click" in voiceButton && voiceButton.click).not.toHaveBeenCalled();
  });

  it("submits queued content that is already staged", async () => {
    const composer = {
      value: "Queued message",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const acceptedMessages: Element[] = [];
    const sendButton = {
      disabled: false,
      getAttribute: vi.fn(() => null),
      closest: vi.fn(() => null),
      click: vi.fn(() => {
        if ("value" in composer) {
          acceptedMessages.push({ textContent: composer.value } as Element);
          composer.value = "";
        }
      }),
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) => {
          if (selector === '[data-message-author-role="user"]')
            return acceptedMessages;
          if (includesSelector(CHATGPT_SELECTORS.composer, selector)) {
            return [composer];
          }

          if (includesSelector(CHATGPT_SELECTORS.sendButton, selector)) {
            return [sendButton];
          }

          return [];
        }) as unknown as ParentNode["querySelectorAll"],
      },
      async () => undefined,
    );

    await expect(adapter.send("Queued message")).resolves.toBe("sent");
    expect(composer.dispatchEvent).not.toHaveBeenCalled();
    expect("click" in sendButton && sendButton.click).toHaveBeenCalledOnce();
  });

  it("submits queued content normalized by the rich-text editor", async () => {
    const composer = {
      value: "Queued with\u00a0 two spaces",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const acceptedMessages: Element[] = [];
    const sendButton = {
      disabled: false,
      getAttribute: vi.fn(() => null),
      closest: vi.fn(() => null),
      click: vi.fn(() => {
        if ("value" in composer) {
          acceptedMessages.push({ textContent: composer.value } as Element);
          composer.value = "";
        }
      }),
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) => {
          if (selector === '[data-message-author-role="user"]')
            return acceptedMessages;
          if (includesSelector(CHATGPT_SELECTORS.composer, selector)) {
            return [composer];
          }

          if (includesSelector(CHATGPT_SELECTORS.sendButton, selector)) {
            return [sendButton];
          }

          return [];
        }) as unknown as ParentNode["querySelectorAll"],
      },
      async () => undefined,
    );

    await expect(adapter.send("Queued with  two spaces")).resolves.toBe("sent");
    expect(composer.dispatchEvent).not.toHaveBeenCalled();
    expect("click" in sendButton && sendButton.click).toHaveBeenCalledOnce();
  });

  it("waits for the controlled editor to settle before deferring", async () => {
    const composer = {
      value: "",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const acceptedMessages: Element[] = [];
    const sendButton = {
      disabled: false,
      getAttribute: vi.fn(() => null),
      closest: vi.fn(() => null),
      click: vi.fn(() => {
        if ("value" in composer) {
          acceptedMessages.push({ textContent: composer.value } as Element);
          composer.value = "";
        }
      }),
    } as unknown as Element;
    let settleCount = 0;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) => {
          if (selector === '[data-message-author-role="user"]')
            return acceptedMessages;
          if (includesSelector(CHATGPT_SELECTORS.composer, selector)) {
            return [composer];
          }

          if (includesSelector(CHATGPT_SELECTORS.sendButton, selector)) {
            return [sendButton];
          }

          return [];
        }) as unknown as ParentNode["querySelectorAll"],
      },
      async () => {
        settleCount += 1;

        if (settleCount === 1 && "value" in composer) {
          composer.value = "Queued messagx";
        }

        if (settleCount === 2 && "value" in composer) {
          composer.value = "Queued message";
        }
      },
    );

    await expect(adapter.send("Queued message")).resolves.toBe("sent");
    expect(settleCount).toBe(3);
    expect("click" in sendButton && sendButton.click).toHaveBeenCalledOnce();
  });

  it("retains an uncertain message when the send click is ignored", async () => {
    const composer = {
      value: "Queued message",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const acceptedMessages: Element[] = [];
    const sendButton = {
      disabled: false,
      getAttribute: vi.fn(() => null),
      closest: vi.fn(() => null),
      click: vi.fn(),
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) => {
          if (selector === '[data-message-author-role="user"]')
            return acceptedMessages;
          if (includesSelector(CHATGPT_SELECTORS.composer, selector)) {
            return [composer];
          }

          if (includesSelector(CHATGPT_SELECTORS.sendButton, selector)) {
            return [sendButton];
          }

          return [];
        }) as unknown as ParentNode["querySelectorAll"],
      },
      async () => undefined,
    );

    await expect(adapter.send("Queued message")).resolves.toBe("uncertain");
    await expect(adapter.send("Queued message")).resolves.toBe("uncertain");
    expect("click" in sendButton && sendButton.click).toHaveBeenCalledOnce();
    expect("value" in composer && composer.value).toBe("Queued message");
  });

  it("defers queued sending when the user has a draft", async () => {
    const composer = {
      value: "User draft",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) =>
          includesSelector(CHATGPT_SELECTORS.composer, selector)
            ? [composer]
            : [],
        ) as unknown as ParentNode["querySelectorAll"],
      },
      async () => undefined,
    );

    await expect(adapter.send("Queued message")).resolves.toBe("deferred");
    expect("value" in composer && composer.value).toBe("User draft");
    expect(composer.dispatchEvent).not.toHaveBeenCalled();
  });

  it("does not replace a user draft when the send button is enabled", async () => {
    const composer = {
      value: "User draft",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const acceptedMessages: Element[] = [];
    const sendButton = {
      disabled: false,
      getAttribute: vi.fn(() => null),
      closest: vi.fn(() => null),
      click: vi.fn(() => {
        if ("value" in composer) {
          composer.value = "";
        }
      }),
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) => {
          if (selector === '[data-message-author-role="user"]')
            return acceptedMessages;
          if (includesSelector(CHATGPT_SELECTORS.composer, selector)) {
            return [composer];
          }

          if (includesSelector(CHATGPT_SELECTORS.sendButton, selector)) {
            return [sendButton];
          }

          return [];
        }) as unknown as ParentNode["querySelectorAll"],
      },
      async () => undefined,
    );

    await expect(adapter.send("Queued message")).resolves.toBe("deferred");
    expect("value" in composer && composer.value).toBe("User draft");
    expect("click" in sendButton && sendButton.click).not.toHaveBeenCalled();
  });

  it("leaves queued text staged when automatic submission is unavailable", async () => {
    const composer = {
      value: "",
      dispatchEvent: vi.fn(),
    } as unknown as Element;
    const adapter = new ChatGptComposerAdapter(
      {
        querySelectorAll: vi.fn((selector: string) =>
          includesSelector(CHATGPT_SELECTORS.composer, selector)
            ? [composer]
            : [],
        ) as unknown as ParentNode["querySelectorAll"],
      },
      async () => undefined,
    );

    await expect(adapter.send("Queued message")).resolves.toBe("staged");
    expect("value" in composer && composer.value).toBe("Queued message");
  });

  it("handles missing composer selectors safely", () => {
    const adapter = new ChatGptComposerAdapter({
      querySelectorAll: vi.fn(() => {
        throw new Error("DOM unavailable");
      }),
    });

    expect(adapter.readMessage()).toBe("");
    expect(() => adapter.clearMessage()).not.toThrow();
  });
  it.each(["remounted", "paused", "cleared-only", "delayed"])(
    "handles a %s send safely",
    async (mode) => {
      const composer = {
        value: "",
        dispatchEvent: vi.fn(),
      } as unknown as Element;
      let active = composer;
      let allowed = true;
      let frames = 0;
      const messages: Element[] = [];
      const button = {
        getAttribute: () => null,
        click: vi.fn(() => {
          if ("value" in composer) composer.value = "";
        }),
      } as unknown as Element;
      const adapter = new ChatGptComposerAdapter(
        {
          querySelectorAll: ((selector: string) => {
            if (selector === '[data-message-author-role="user"]')
              return messages;
            if (includesSelector(CHATGPT_SELECTORS.composer, selector))
              return [active];
            if (includesSelector(CHATGPT_SELECTORS.sendButton, selector))
              return [button];
            return [];
          }) as unknown as ParentNode["querySelectorAll"],
        },
        async () => {
          frames += 1;
          if (frames === 1 && mode === "remounted")
            active = { value: "Message" } as unknown as Element;
          if (frames === 1 && mode === "paused") allowed = false;
          if (frames === 5 && mode === "delayed")
            messages.push({ textContent: "Message" } as Element);
        },
      );
      const result = await adapter.send("Message", () => allowed);
      expect(result).toBe(
        mode === "delayed"
          ? "sent"
          : mode === "cleared-only"
            ? "uncertain"
            : "deferred",
      );
      expect("click" in button && button.click).toHaveBeenCalledTimes(
        mode === "delayed" || mode === "cleared-only" ? 1 : 0,
      );
    },
  );
  it.each([false, true])(
    "acknowledges a consumed editor and new generation (canceled=%s)",
    async (canceled) => {
      const composer = {
        value: "",
        dispatchEvent: vi.fn(),
      } as unknown as Element;
      let generating = false;
      const button = {
        getAttribute: () => null,
        click: vi.fn(() => {
          if ("value" in composer) composer.value = "";
          generating = true;
          if (canceled) adapter.cancelPendingSend();
        }),
      } as unknown as Element;
      const stop = { getAttribute: () => null } as unknown as Element;
      const adapter = new ChatGptComposerAdapter(
        {
          querySelectorAll: ((selector: string) => {
            if (includesSelector(CHATGPT_SELECTORS.composer, selector))
              return [composer];
            if (includesSelector(CHATGPT_SELECTORS.sendButton, selector))
              return [button];
            if (
              generating &&
              includesSelector(CHATGPT_SELECTORS.stopButton, selector)
            )
              return [stop];
            return [];
          }) as unknown as ParentNode["querySelectorAll"],
        },
        async () => undefined,
      );
      await expect(adapter.send("Submitted message")).resolves.toBe(
        canceled ? "uncertain" : "sent",
      );
      expect("click" in button && button.click).toHaveBeenCalledOnce();
    },
  );
  it("uses saved pre-click counts to distinguish a delivered send from an older identical message", () => {
    const url = "https://chatgpt.com/c/receipt-test";
    const composer = {
      value: "",
      ownerDocument: { location: { href: url } },
    } as unknown as Element;
    const messages = [{ textContent: "Repeated text" } as Element];
    const adapter = new ChatGptComposerAdapter({
      querySelectorAll: ((selector: string) => {
        if (selector === '[data-message-author-role="user"]') return messages;
        if (includesSelector(CHATGPT_SELECTORS.composer, selector))
          return [composer];
        return [];
      }) as unknown as ParentNode["querySelectorAll"],
    });
    const evidence = { matchingMessages: 1, conversationUrl: url };
    expect(adapter.acknowledge("Repeated text", evidence)).toBe(false);
    messages.push({ textContent: "Repeated text" } as Element);
    expect(adapter.acknowledge("Repeated text", evidence)).toBe(true);
    expect(
      adapter.acknowledge("Repeated text", {
        ...evidence,
        conversationUrl: "https://chatgpt.com/c/another-chat",
      }),
    ).toBe(false);
  });
});
