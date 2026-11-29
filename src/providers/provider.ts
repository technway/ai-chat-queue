import type { MessageSender } from "../message-sender";

export type GenerationState =
  | "available"
  | "generating"
  | "awaiting"
  | "unavailable"
  | "error"
  | "unknown";

export type ProviderTheme = "light" | "dark";

export interface ProviderGenerationAdapter {
  getState(): GenerationState;
  observeState(callback: (state: GenerationState) => void): () => void;
}

export interface ProviderComposerAdapter extends MessageSender {
  isComposerTarget(target: EventTarget | null): boolean;
  isSendButtonTarget(target: EventTarget | null): boolean;
  getContainer?(): Element | null;
  hasAttachments?(): boolean;
  readMessage(): string;
  clearMessage(): void;
  focusMessage(): void;
}

export type ProviderComposerPort = Pick<
  ProviderComposerAdapter,
  | "hasAttachments"
  | "isComposerTarget"
  | "isSendButtonTarget"
  | "readMessage"
  | "clearMessage"
  | "focusMessage"
>;

export type ProviderGenerationPort = Pick<
  ProviderGenerationAdapter,
  "getState"
>;

export interface Provider {
  readonly id: string;
  readonly name: string;
  readonly urlPatterns: readonly string[];
  readonly composerContainerSelector: string;
  matches(url: URL): boolean;
  createGenerationState(root: Document): ProviderGenerationAdapter;
  createComposer(root: Document): ProviderComposerAdapter;
  getQueueScope(url: URL, root: Document): string;
  isPersistentQueueScope(scope: string): boolean;
  isQueueScopePromotion?(currentScope: string, nextScope: string): boolean;
  isProvisionalQueueScope?(scope: string): boolean;
  getTheme(root: Document): ProviderTheme | undefined;
}
