export interface SendAttemptEvidence {
  readonly matchingMessages: number;
  readonly conversationUrl: string;
  readonly matcherVersion?: string;
}

export type RecordSendAttempt = (
  evidence: SendAttemptEvidence,
) => Promise<void>;

/**
 * sent: transcript evidence or a cleared draft plus a newly active turn confirms acceptance.
 * deferred: no submission was attempted; a safety guard prevented it.
 * staged: text is ready but no enabled Send control has been clicked.
 * uncertain: a click was dispatched without acceptance evidence; never retry automatically.
 */
export type MessageSendResult = "sent" | "deferred" | "staged" | "uncertain";

export interface MessageSender {
  acknowledge?(content: string, evidence?: SendAttemptEvidence): boolean;
  forgetSend?(content: string): void;
  cancelPendingSend?(): void;
  send(
    content: string,
    canSend?: () => boolean,
    recordAttempt?: RecordSendAttempt,
  ): MessageSendResult | Promise<MessageSendResult>;
}
