import type { GenerationState } from "../../providers/provider";
import { CHATGPT_SELECTORS } from "./selectors";

export type { GenerationState } from "../../providers/provider";

import {
  composerForm,
  findComposer,
  type QueryRoot,
  queryFirstVisible,
} from "./dom";

function isDisabled(element: Element): boolean {
  return (
    ("disabled" in element && element.disabled === true) ||
    element.getAttribute("aria-disabled") === "true"
  );
}

export function detectGenerationState(
  root: QueryRoot | null | undefined,
): GenerationState {
  if (!root) {
    return "unknown";
  }

  const composer = findComposer(root);
  const controls = composerForm(composer) ?? root;
  const stopButton = queryFirstVisible(controls, CHATGPT_SELECTORS.stopButton);
  const pauseButton = queryFirstVisible(
    controls,
    CHATGPT_SELECTORS.pauseButton,
  );

  if (stopButton || pauseButton) {
    return "generating";
  }

  // ChatGPT can keep the send button enabled while the current turn is still
  // active (native "Follow up" during a tool approval). Treat any visible
  // approval/follow-up surface as an unfinished turn so the queue never treats
  // it as an idle state worth draining into.
  if (queryFirstVisible(root, CHATGPT_SELECTORS.approval)) {
    return "awaiting";
  }

  if (
    queryFirstVisible(root, ['[data-testid="conversation-turn-error-message"]'])
  )
    return "error";
  if (queryFirstVisible(controls, ['[role="status"][aria-busy="true"]']))
    return "generating";

  const sendButton = queryFirstVisible(controls, CHATGPT_SELECTORS.sendButton);

  if (sendButton) {
    return isDisabled(sendButton) ? "unavailable" : "available";
  }

  // Signed-in ChatGPT removes the send button while the composer is empty.
  // A visible composer still gives the queue a safe place to stage text; the
  // composer adapter will retry the send once ChatGPT renders the button.
  return queryFirstVisible(root, CHATGPT_SELECTORS.composer)
    ? "unavailable"
    : "unknown";
}
