// Deterministic transitions for sanitized DOM fixtures, not a ProseMirror mock.
let state = "idle";
const form = () =>
  document.querySelector(
    "form[data-chatgpt-composer], form[data-mobile-composer]",
  );
const editor = () => form().querySelector("[contenteditable], textarea");
const send = () =>
  form().querySelector('[data-fixture-primary], [type="submit"]');
const read = () => {
  if ("value" in editor()) return editor().value;
  if (
    editor().children.length &&
    Array.from(editor().children).every((child) => child.tagName === "P")
  ) {
    return Array.from(editor().children)
      .map((child) => child.textContent)
      .join("\n");
  }
  return editor().innerText;
};
function update() {
  if (send().hasAttribute("data-fixture-primary")) {
    const hasText = read().trim().length > 0;
    send().type = hasText && state !== "generating" ? "submit" : "button";
    send().setAttribute(
      "aria-label",
      state === "generating" ? "Stop" : hasText ? "Send" : "Start Voice",
    );
  }
  send().setAttribute(
    "aria-disabled",
    String(!read().trim() || state === "generating"),
  );
}
function setState(next) {
  state = next;
  form().querySelector(
    '[data-testid="stop-button"], [data-fixture-stop]',
  ).parentElement.hidden =
    next !== "generating" ||
    new URL(location.href).searchParams.has("no-generation-signals");
  document.querySelector('[data-testid="tool-approval"]').hidden =
    next !== "awaiting";
  document.querySelector("#error").hidden = next !== "error";
  update();
}
function submit() {
  if (state !== "idle" && state !== "awaiting") return;
  const content = read();
  if (!content.trim()) return;
  const mode = form().dataset.sendMode;
  form().dataset.clicks = String(Number(form().dataset.clicks ?? 0) + 1);
  if (mode === "ignored") return;
  const accept = () => {
    const message = document.createElement("li");
    if (!form().hasAttribute("data-no-author-role"))
      message.dataset.messageAuthorRole = "user";
    message.textContent = content;
    message.style.whiteSpace = "pre-wrap";
    if (new URL(location.href).searchParams.has("reflow")) {
      message.replaceChildren(
        ...content.split("\n").map((line) => {
          const paragraph = document.createElement("p");
          paragraph.textContent = line;
          return paragraph;
        }),
      );
      message.style.whiteSpace = "normal";
    }
    document.querySelector("#messages").append(message);
    if (new URL(location.href).searchParams.has("persist-history")) {
      sessionStorage.setItem(
        "fixture-history",
        JSON.stringify(
          Array.from(document.querySelectorAll("#messages li")).map(
            (node) => node.textContent,
          ),
        ),
      );
    }
    if (form().dataset.promoteTo) {
      history.replaceState({}, "", form().dataset.promoteTo);
      delete form().dataset.promoteTo;
    }
    if ("value" in editor()) editor().value = "";
    else editor().replaceChildren();
    editor().dispatchEvent(new Event("input", { bubbles: true }));
    setState("generating");
    if (mode === "reload") location.reload();
  };
  if (mode === "cleared-only") {
    if ("value" in editor()) editor().value = "";
    else editor().replaceChildren();
    update();
  } else if (mode === "late") setTimeout(accept, 2500);
  else if (mode === "delayed") setTimeout(accept, 150);
  else accept();
}
document.addEventListener("submit", (event) => {
  event.preventDefault();
  submit();
});
document.addEventListener("input", update);
document.addEventListener("keydown", (event) => {
  if (
    event.target === editor() &&
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing
  ) {
    event.preventDefault();
    submit();
  }
});
document.querySelector("#finish").onclick = () => setState("idle");
document.querySelector("#generate").onclick = () => setState("generating");
document.querySelector("#approve").onclick = () => setState("awaiting");
document.querySelector("#fail").onclick = () => setState("error");
update();

if (new URL(location.href).searchParams.has("no-author-role"))
  form().setAttribute("data-no-author-role", "");
if (new URL(location.href).searchParams.has("persist-history")) {
  for (const content of JSON.parse(
    sessionStorage.getItem("fixture-history") ?? "[]",
  )) {
    const message = document.createElement("li");
    message.textContent = content;
    document.querySelector("#messages").append(message);
  }
}
