# ChatGPT provider adapters

These adapters implement the ChatGPT provider contract. They are the only
place, together with `src/providers/chatgpt.ts`, that knows how to read
ChatGPT's DOM.

`getState()` returns:

- `generating` when a visible stop or pause button exists
- `awaiting` when a tool approval / native "Follow up" surface is visible and the current turn is still unfinished
- `available` when the send button is visible and enabled (and no approval is pending)
- `unavailable` when the send button is visible but disabled
- `unknown` when the expected controls cannot be found safely

`isGenerating()` is the boolean form used by queue consumers. `observeState()` immediately reports the current state, reports later state changes through a `MutationObserver`, and returns a cleanup function.

Selector fallbacks and duplicate matches are scanned until a visible control is found. Update `selectors.ts` when ChatGPT changes its controls. Queue code should not query these selectors directly.

The updated signed-in editor uses `form[data-chatgpt-composer]` and
`[data-composer-markdown][contenteditable="true"][role="textbox"]`. The
logged-out textarea and legacy selectors remain supported. Discovery skips
hidden ancestors and resolves Send inside the editor's form. Rich-text writes
use paragraphs, including empty paragraphs; reads preserve their line breaks.
The runtime rechecks the active form when the page replaces its composer.

Attachment cards, nonempty attachment counters, and selected file uploads are
protected drafts. They block explicit queue capture and automatic submission;
empty file inputs alone do not. Attachments are not stored in the text queue.

A staged message has not been clicked and can be retried when controls become
ready. After a click, the adapter accepts either an additional matching user
message in the transcript, or consumption of the submitted editor together with a newly
active generation/approval turn. Clearing or replacing the editor alone is not
acknowledgment. New-chat ID assignment is allowed; explicit navigation and user
edits cancel pending acknowledgment.

Unconfirmed clicks and interrupted sends remain as **Check whether this was sent** and block
later messages without retrying automatically. Late evidence can settle a timed
out send; a later unrelated turn cannot settle an editor that was already empty
at timeout. If the message is visibly delivered, use the row's **Mark as sent**
checkmark to remove it, then **Resume queue**. The row also explains how to use **Retry** when the message is absent from the
chat. Removing or editing an unconfirmed item releases its runtime block. Reloading is not required to recover.

Before a click, the adapter records the number of existing matching transcript
messages and the conversation URL. The queue flushes this evidence to storage
before dispatching Send. On reload, an additional matching message confirms
that the interrupted send was delivered; the queue removes it and Resume can
continue with the next item. An older identical message does not confirm a new
send. Transcript matching includes rendered text outside composer and
navigation controls, so confirmation does not require legacy author-role
attributes. Nested wrappers count as one message. Matching does not require a `<main>`
wrapper, and rendered paragraph whitespace is normalized only for delivery
confirmation. Saved evidence records its matcher version so an older count is
not compared with a newer matching rule. Older interrupted entries
without saved evidence still need a one-time delivery check or explicit retry.

An idle queue waiting for a turn shows **Resume queue**, rather than appearing to
run with a Pause icon. The separate **Queue** button adds the current composer
draft; it is correctly disabled when the editor is empty, even when the queue
already contains messages.

Automatic draining requires `autoSend`, an unpaused queue, no protected draft,
and the current conversation scope. An enabled Send button does not arm an idle
queue: a generating/approval turn must have been observed, or the user must
explicitly resume. Visible turn errors block draining. Hidden Stop/loading/error
nodes do not count as active state.

`e2e/composer-fixtures` reconstructs the three DOM variants from the structural
attributes documented in issue #13, plus the signed-in thread HTML supplied in
the follow-up report (empty ProseMirror paragraph, hidden attachment area, and
Voice control that changes to Send for a draft). These are sanitized fixtures.
The harness provides deterministic transitions and does not emulate ProseMirror's
internal state.

Live signed-in verification is still required before release (no connected
browser was available during implementation):

1. In both a project home chat and an existing thread, queue multiline text with
   the button and Ctrl/Cmd+Shift+Enter; confirm editor clearing, paragraph
   preservation, staging, and accepted transcript text.
2. Send normally with Enter and the native Send button. Navigate between chats
   and verify the queue controls remount without affecting native controls.
3. Try pasted-text cards, file uploads in progress, and attachment-only drafts;
   confirm the queue neither separates nor sends their contents.
4. Observe real generating, approval/follow-up, completion, stop, and error
   transitions. Verify their DOM signals before adding any new selectors.
5. Pause/resume, reload, disable `autoSend`, and follow a new-chat ID assignment;
   check message order, scope persistence, and absence of duplicate submissions.

For local build verification, the content-script startup log includes
`deliveryChecks: "transcript-v4"`. If the page still shows the old "Needs
attention" label or the startup log lacks this value, reload the extension from
`.output/chrome-mv3` and refresh the ChatGPT tab.
