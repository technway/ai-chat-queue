import { CHATGPT_SELECTORS } from "./selectors";

export type QueryRoot = Pick<ParentNode, "querySelectorAll">;

export function isVisible(element: Element): boolean {
  // Check ancestors too: computed visibility on a child doesn't reflect an
  // ancestor with display:none, as used by the logged-out composer.
  let current: Element | null = element;
  while (current) {
    if (
      ("hidden" in current && current.hidden) ||
      current.getAttribute?.("aria-hidden") === "true"
    )
      return false;
    const style = current.ownerDocument?.defaultView?.getComputedStyle(current);
    if (
      style?.display === "none" ||
      style?.visibility === "hidden" ||
      style?.visibility === "collapse"
    )
      return false;
    current = current.parentElement;
  }
  return true;
}

export function queryFirstVisible(
  root: QueryRoot,
  selectors: readonly string[],
): Element | null {
  for (const selector of selectors) {
    try {
      for (const element of root.querySelectorAll(selector)) {
        if (isVisible(element)) return element;
      }
    } catch {
      // Keep legacy fallbacks working when one selector isn't supported.
    }
  }
  return null;
}

export function findComposer(root: QueryRoot): Element | null {
  const editors = CHATGPT_SELECTORS.composer;
  // Prefer the focused editor when multiple responsive composers coexist.
  const focused = queryFirstVisible(
    root,
    editors.map((selector) => `${selector}:focus`),
  );
  return focused ?? queryFirstVisible(root, editors);
}

export function composerForm(composer: Element | null): Element | null {
  return composer?.closest?.("form") ?? null;
}

export function hasAttachments(composer: Element | null): boolean {
  const form = composerForm(composer);
  if (!form) return false;
  for (const area of form.querySelectorAll("[data-composer-attachments]")) {
    // The empty area (and empty file inputs) are not drafts. A populated
    // area also protects uploads which have not finished rendering a card.
    const visibleCount = area.getAttribute("data-visible-attachments");
    if (
      (visibleCount !== null &&
        visibleCount !== "" &&
        visibleCount !== "0" &&
        visibleCount !== "false") ||
      area.childElementCount > 0
    )
      return true;
  }
  return Array.from(form.querySelectorAll('input[type="file"]')).some(
    (input) => "files" in input && (input as HTMLInputElement).files?.length,
  );
}
