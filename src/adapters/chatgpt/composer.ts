import {
  hasSameMessageContent,
  normalizeMessageContent,
} from "../../message-content";
import type {
  MessageSendResult,
  RecordSendAttempt,
  SendAttemptEvidence,
} from "../../message-sender";
import { composerForm, findComposer, hasAttachments, isVisible } from "./dom";
import { detectGenerationState } from "./generation-state";
import { CHATGPT_SELECTORS } from "./selectors";

type ComposerRoot = Pick<ParentNode, "querySelectorAll">;
type SettleDom = () => Promise<void>;
interface SendAttempt {
  readonly content: string;
  readonly url: string | undefined;
  readonly editor: Element;
  readonly matchingCount: number;
  startedTurn: boolean;
  canceled: boolean;
  timedOut: boolean;
  stagedAtTimeout: boolean;
}

const USER_MESSAGES = '[data-message-author-role="user"]';

// ChatGPT's controlled rich-text editor can reconcile a programmatic input
// over more than one animation frame. Give it a small bounded window to settle
// without making automatic sends wait noticeably when the editor is healthy.
const COMPOSER_SETTLE_ATTEMPTS = 3;

function settleDom(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => resolve());
      return;
    }

    setTimeout(resolve, 0);
  });
}

function asElement(target: EventTarget | null): Element | null {
  return target && "closest" in target ? (target as Element) : null;
}

function matchesAny(element: Element, selectors: readonly string[]): boolean {
  for (const selector of selectors) {
    try {
      if (element.matches(selector) || element.closest(selector)) {
        return true;
      }
    } catch {
      // A selector failure should not break native composer behavior.
    }
  }

  return false;
}

function isDisabled(element: Element): boolean {
  return (
    ("disabled" in element && element.disabled === true) ||
    element.getAttribute("aria-disabled") === "true"
  );
}

function isVoiceButton(element: Element): boolean {
  const label = element.getAttribute("aria-label")?.toLowerCase() ?? "";

  if (
    /\b(voice|dictation|stop|pause|cancel|approve|allow|continue)\b|follow up/.test(
      label,
    )
  ) {
    return true;
  }

  try {
    return (
      typeof element.querySelector === "function" &&
      element.querySelector('use[href*="voice" i]') !== null
    );
  } catch {
    return false;
  }
}

function readComposer(composer: Element): string {
  if ("value" in composer && typeof composer.value === "string") {
    return composer.value;
  }

  if (composer.hasAttribute?.("data-composer-markdown")) {
    // innerText inserts layout-dependent blank lines between <p> elements.
    // Serialize editor blocks instead, retaining explicit empty paragraphs.
    const readNode = (node: Node): string => {
      if (node.nodeName === "BR") return "\n";
      if (node.nodeType === 3) return node.textContent ?? "";
      const children = Array.from(node.childNodes);
      if (children.length === 1 && children[0]?.nodeName === "BR") return "";
      return children.map(readNode).join("");
    };
    return Array.from(composer.childNodes).map(readNode).join("\n");
  }

  if ("innerText" in composer && typeof composer.innerText === "string") {
    return composer.innerText;
  }

  return composer.textContent ?? "";
}

function writeComposer(composer: Element, content: string): void {
  if ("value" in composer && typeof composer.value === "string") {
    const prototype = Object.getPrototypeOf(composer);
    const valueSetter = Object.getOwnPropertyDescriptor(
      prototype,
      "value",
    )?.set;

    if (valueSetter) {
      valueSetter.call(composer, content);
    } else {
      composer.value = content;
    }
  } else {
    const doc = composer.ownerDocument;
    if (doc && composer.hasAttribute("data-composer-markdown")) {
      // Preserve ProseMirror's block structure, including empty paragraphs.
      const paragraphs = content.split(/\r\n|\r|\n/).map((line) => {
        const paragraph = doc.createElement("p");
        if (line) paragraph.textContent = line;
        else paragraph.append(doc.createElement("br"));
        return paragraph;
      });
      composer.replaceChildren(...paragraphs);
    } else {
      composer.textContent = content;
    }
  }

  const view = composer.ownerDocument?.defaultView;
  const InputEventConstructor = view?.InputEvent ?? globalThis.InputEvent;
  const EventConstructor = view?.Event ?? Event;

  if (typeof InputEventConstructor === "function") {
    composer.dispatchEvent(
      new InputEventConstructor("input", {
        bubbles: true,
        composed: true,
        data: content || null,
        inputType: content ? "insertText" : "deleteContentBackward",
      }),
    );
  } else {
    composer.dispatchEvent(new EventConstructor("input", { bubbles: true }));
  }

  composer.dispatchEvent(new EventConstructor("change", { bubbles: true }));
}

export class ChatGptComposerAdapter {
  private readonly attempts = new Set<SendAttempt>();

  constructor(
    private readonly root: ComposerRoot,
    private readonly waitForDom: SettleDom = settleDom,
    private readonly isSameConversation: (
      previous: string,
      next: string,
    ) => boolean = (previous, next) => previous === next,
  ) {}

  isComposerTarget(target: EventTarget | null): boolean {
    const element = asElement(target);
    if (!element || !matchesAny(element, CHATGPT_SELECTORS.composer))
      return false;
    const active = this.findComposer();
    return !active || element === active || active.contains?.(element) === true;
  }

  isSendButtonTarget(target: EventTarget | null): boolean {
    const element = asElement(target);
    if (!element || !matchesAny(element, CHATGPT_SELECTORS.sendButton))
      return false;
    const form = composerForm(this.findComposer());
    return !form || element.closest("form") === form;
  }

  hasAttachments(): boolean {
    return hasAttachments(this.findComposer());
  }

  getContainer(): Element | null {
    const editor = this.findComposer();
    return (
      composerForm(editor) ??
      editor?.closest?.(CHATGPT_SELECTORS.composerContainer.join(",")) ??
      null
    );
  }

  readMessage(): string {
    const composer = this.findComposer();
    return composer ? readComposer(composer) : "";
  }

  clearMessage(): void {
    const composer = this.findComposer();

    if (!composer) {
      return;
    }

    try {
      this.writeMessage(composer, "");
    } catch {
      // Clearing the DOM value is still useful if an input event cannot be sent.
    }
  }

  focusMessage(): void {
    const composer = this.findComposer();

    if (!composer) {
      return;
    }

    try {
      (
        composer as unknown as {
          focus?: (options?: { preventScroll?: boolean }) => void;
        }
      ).focus?.({ preventScroll: false });
    } catch {
      // Losing focus here must never break an explicit queue action.
    }
  }

  async send(
    content: string,
    canSend: () => boolean = () => true,
    recordAttempt?: RecordSendAttempt,
  ): Promise<MessageSendResult> {
    if (!canSend() || this.isTurnBlocked()) return "deferred";
    const composer = this.findComposer();

    if (!composer) {
      throw new Error("ChatGPT composer is unavailable");
    }

    if (hasAttachments(composer)) return "deferred";
    const initialUrl = composer.ownerDocument?.location?.href;
    const prior = this.findAttempt(content);
    if (prior) return this.acknowledge(content) ? "sent" : "uncertain";
    const existingContent = readComposer(composer);
    const hasUserDraft =
      existingContent.trim().length > 0 &&
      !hasSameMessageContent(existingContent, content);

    if (hasUserDraft) {
      console.log("[ai-chat-queue] automatic send deferred", {
        draftLength: existingContent.length,
        reason: "user-draft-present",
      });
      return "deferred";
    }

    if (!hasSameMessageContent(existingContent, content)) {
      this.writeMessage(composer, content);
    }

    let activeComposer: Element | null = null;
    let activeContent = "";

    for (let attempt = 0; attempt < COMPOSER_SETTLE_ATTEMPTS; attempt += 1) {
      await this.waitForDom();

      activeComposer = this.findComposer();

      if (!activeComposer) {
        continue;
      }

      activeContent = readComposer(activeComposer);

      if (hasSameMessageContent(activeContent, content)) {
        break;
      }
    }

    if (!activeComposer) {
      throw new Error("ChatGPT composer disappeared before sending");
    }

    if (!hasSameMessageContent(activeContent, content)) {
      console.log("[ai-chat-queue] automatic send deferred", {
        actualLength: activeContent.length,
        expectedLength: content.length,
        reason: "composer-changed",
      });
      return "deferred";
    }

    // Never cross a navigation/remount boundary during an asynchronous stage.
    if (
      activeComposer !== composer ||
      hasAttachments(activeComposer) ||
      composer.ownerDocument?.location?.href !== initialUrl ||
      !canSend() ||
      this.isTurnBlocked()
    )
      return "deferred";

    let sendButton = this.findEnabledSendButton(activeComposer);

    if (!sendButton) {
      // React enables the button later. Keep the exact queued text for retry.
      return "staged";
    }

    const attempt: SendAttempt = {
      content,
      url: initialUrl,
      editor: composer,
      matchingCount: this.countMatchingMessages(content),
      startedTurn: false,
      canceled: false,
      timedOut: false,
      stagedAtTimeout: false,
    };
    // Retain evidence after a timeout so a late acceptance can settle the
    // queue without dispatching another click.
    if (recordAttempt) {
      await recordAttempt({
        matchingMessages: attempt.matchingCount,
        conversationUrl: initialUrl ?? "",
        matcherVersion: "rendered-text-v2",
      });
      // Persisting the receipt can span a navigation, pause, or user edit.
      if (
        !canSend() ||
        this.isTurnBlocked() ||
        this.findComposer() !== composer ||
        composer.ownerDocument?.location?.href !== initialUrl ||
        hasAttachments(composer) ||
        !hasSameMessageContent(readComposer(composer), content) ||
        isDisabled(sendButton) ||
        !isVisible(sendButton)
      )
        return "deferred";
      sendButton = this.findEnabledSendButton(composer);
      if (!sendButton) return "staged";
    }
    this.attempts.add(attempt);
    sendButton.click();
    for (let frame = 0; frame < 120; frame += 1) {
      await this.waitForDom();
      if (!this.isAttemptCurrent(attempt)) break;
      if (this.acknowledge(content)) return "sent";
    }
    attempt.timedOut = true;
    attempt.stagedAtTimeout = hasSameMessageContent(
      readComposer(attempt.editor),
      content,
    );
    return "uncertain";
  }

  acknowledge(content: string, evidence?: SendAttemptEvidence): boolean {
    const currentUrl = this.findComposer()?.ownerDocument?.location?.href;
    if (
      evidence &&
      (evidence.matcherVersion === undefined ||
        evidence.matcherVersion === "rendered-text-v2") &&
      currentUrl &&
      this.isSameConversation(evidence.conversationUrl, currentUrl) &&
      this.countMatchingMessages(
        content,
        evidence.matcherVersion === undefined,
      ) > evidence.matchingMessages
    )
      return true;
    const attempt = this.findAttempt(content);
    if (!attempt || attempt.canceled || !this.isAttemptCurrent(attempt))
      return false;
    const transcriptAccepted =
      this.countMatchingMessages(content) > attempt.matchingCount;
    const state = detectGenerationState(this.root);
    attempt.startedTurn ||= state === "generating" || state === "awaiting";
    // When the legacy author-role attribute is unavailable, use turn evidence.
    // Require both a newly active turn and consumption of the exact editor we
    // submitted. A cleared editor on its own is never acknowledgment.
    const turnAccepted =
      attempt.startedTurn &&
      (!attempt.timedOut || attempt.stagedAtTimeout) &&
      this.findComposer() === attempt.editor &&
      readComposer(attempt.editor).trim() === "" &&
      !hasAttachments(attempt.editor);
    if (!transcriptAccepted && !turnAccepted) return false;
    this.attempts.delete(attempt);
    return true;
  }

  forgetSend(content: string): void {
    for (const attempt of this.attempts) {
      if (attempt.content === content) this.attempts.delete(attempt);
    }
  }

  cancelPendingSend(): void {
    for (const attempt of this.attempts) attempt.canceled = true;
  }

  private findAttempt(content: string): SendAttempt | undefined {
    return Array.from(this.attempts).find(
      (attempt) =>
        !attempt.canceled &&
        attempt.content === content &&
        this.isAttemptCurrent(attempt),
    );
  }

  private isAttemptCurrent(attempt: SendAttempt): boolean {
    const currentUrl = attempt.editor.ownerDocument?.location?.href;
    return (
      attempt.url === currentUrl ||
      (!!attempt.url &&
        !!currentUrl &&
        this.isSameConversation(attempt.url, currentUrl))
    );
  }

  private countMatchingMessages(content: string, legacy = false): number {
    const matches: Element[] = [];
    const selector = legacy
      ? "main p, main pre, main div, main span, main li"
      : "p, pre, div, span, li";
    // Transcript layout whitespace is not part of delivery identity. Keep
    // this tolerant comparison separate from strict editor/draft comparisons.
    const normalize = (text: string) =>
      normalizeMessageContent(text).replace(/\s+/gu, " ").trim();
    const expected = normalize(content);
    const letters = expected.replace(/\s/gu, "");
    // Prefer semantic user-message markers. The updated signed-in transcript
    // can omit them, so also recognize exact rendered text outside controls.
    // Count nested wrappers as one occurrence and snapshot the count before
    // clicking; existing identical messages never confirm a new submission.
    const candidates = [
      ...this.root.querySelectorAll(USER_MESSAGES),
      ...this.root.querySelectorAll(selector),
    ];
    for (const element of candidates) {
      const raw = element.textContent ?? readComposer(element);
      if (
        legacy &&
        !hasSameMessageContent(
          (content.includes("\n") ? readComposer(element) : raw).trim(),
          content.trim(),
        )
      )
        continue;
      if (!legacy && normalize(raw) !== expected) {
        // Block elements may omit separators from textContent. Only measure
        // rendered text for plausible matches, rather than forcing layout for
        // every node in a long conversation.
        if (
          normalize(raw).replace(/\s/gu, "") !== letters ||
          normalize(readComposer(element)) !== expected
        )
          continue;
      }
      if (
        element.closest?.(
          'form, nav, aside, header, footer, [role="navigation"], [role="menu"], [role="dialog"], button, a, [contenteditable], [data-message-author-role="assistant"], [data-markdown-copy="exclude"], ai-chat-queue, ai-chat-queue-button',
        )
      )
        continue;
      if (
        element.querySelector?.(
          "form, [contenteditable], ai-chat-queue, ai-chat-queue-button",
        )
      )
        continue;
      if (!isVisible(element)) continue;
      if (
        matches.some(
          (match) =>
            match === element ||
            match.contains?.(element) ||
            element.contains?.(match),
        )
      )
        continue;
      matches.push(element);
    }
    return matches.length;
  }

  private isTurnBlocked(): boolean {
    return ["generating", "awaiting", "error"].includes(
      detectGenerationState(this.root),
    );
  }

  private findComposer(): Element | null {
    return findComposer(this.root);
  }

  private writeMessage(composer: Element, content: string): void {
    writeComposer(composer, content);
  }

  private findEnabledSendButton(composer: Element): HTMLElement | null {
    const root = composerForm(composer) ?? this.root;
    for (const selector of CHATGPT_SELECTORS.sendButton) {
      try {
        const buttons = root.querySelectorAll(selector);

        for (const button of buttons) {
          if (
            isVisible(button) &&
            !isDisabled(button) &&
            !isVoiceButton(button)
          ) {
            return button as HTMLElement;
          }
        }
      } catch {
        // Try the remaining selector fallbacks.
      }
    }

    return null;
  }
}
