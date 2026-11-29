import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

async function openComposer(
  page: Page,
  variant: string,
  url = "https://chatgpt.com/c/updated-composer",
) {
  const html = await readFile(`e2e/composer-fixtures/${variant}.html`, "utf8");
  const harness = await readFile("e2e/composer-fixtures/harness.js", "utf8");
  const fixtureHtml = new URL(url).searchParams.has("no-main")
    ? html
        .replace("<main>", '<div data-transcript-root="true">')
        .replace("</main>", "</div>")
    : html;
  await page.route("https://chatgpt.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: fixtureHtml.replace(
        "</body>",
        `<script>${harness}</script></body>`,
      ),
    }),
  );
  await page.goto(url);
  await expect(page.getByTestId("queue-draft-button")).toBeVisible();
}

async function removeAttachment(page: Page) {
  await page.locator("[data-composer-attachments]").evaluate((area) => {
    area.replaceChildren();
    area.setAttribute("data-visible-attachments", "0");
  });
}

for (const variant of ["home", "thread", "logged-out", "signed-in-thread"]) {
  test(`${variant}: mounts, queues multiline text, remounts, and preserves native controls`, async ({
    page,
  }) => {
    await openComposer(page, variant);
    await removeAttachment(page);
    const editor = page.getByRole("textbox");
    // Native Enter must remain native despite hidden Stop/loading/error nodes.
    await editor.fill("Native Enter");
    await editor.press("Enter");
    await expect(page.locator("#messages li")).toHaveText(["Native Enter"]);
    await editor.fill("First paragraph\n\nSecond paragraph");
    await editor.press("Control+Shift+Enter");
    await expect(page.getByTestId("queue-item-preview")).toHaveText(
      "First paragraph\n\nSecond paragraph",
    );
    await page
      .locator("form")
      .evaluate((form) => form.replaceWith(form.cloneNode(true)));
    await expect(page.locator("ai-chat-queue-button")).toHaveCount(1);
    await expect(page.locator("ai-chat-queue")).toHaveCount(1);
    await page.locator("#finish").click();
    await expect(page.locator("#messages li")).toHaveText([
      "Native Enter",
      "First paragraph\n\nSecond paragraph",
    ]);
    await expect(page.getByTestId("queue-item")).toHaveCount(0);
    await page.locator("#finish").click();
    await editor.fill("Native button");
    await page.locator('form button[type="submit"]').click();
    await expect(page.locator("#messages li")).toHaveCount(3);
  });
}

test("protects attachment-only and text-plus-attachment drafts", async ({
  page,
}) => {
  await openComposer(page, "thread");
  const editor = page.getByRole("textbox");
  await expect(page.getByTestId("queue-draft-button")).toBeDisabled();
  await editor.fill("Keep with pasted file");
  await editor.press("Control+Shift+Enter");
  await expect(page.getByTestId("queue-item")).toHaveCount(0);
  await expect(editor).toHaveText("Keep with pasted file");
  await expect(page.locator("[data-composer-attachments] article")).toHaveCount(
    1,
  );
  await expect(page.getByTestId("queue-draft-button")).toBeDisabled();
  await removeAttachment(page);
  await expect(page.getByTestId("queue-draft-button")).toBeEnabled();
  await page.locator("#generate").click();
  await page.getByTestId("queue-draft-button").click();
  // An attachment added while the queue waits also blocks automatic draining.
  await page.locator("[data-composer-attachments]").evaluate((area) => {
    area.setAttribute("data-visible-attachments", "1");
    area.innerHTML = "<article>Uploading file</article>";
  });
  await page.locator("#finish").click();
  await expect(page.locator("#messages li")).toHaveCount(0);
  await expect(page.getByTestId("queue-item")).toHaveCount(1);
  await removeAttachment(page);
  await expect(page.locator("#messages li")).toHaveText([
    "Keep with pasted file",
  ]);
});

test("uses Send only from the active form", async ({ page }) => {
  await openComposer(page, "home");
  await page.evaluate(() => {
    const other = document.createElement("form");
    other.innerHTML =
      '<button data-testid="send-button" type="button">Unrelated Send</button>';
    other.onclick = () => {
      document.body.dataset.wrongFormClicked = "true";
    };
    document.body.prepend(other);
  });
  await page.locator("#generate").click();
  await page.getByRole("textbox").fill("Scoped message");
  await page.getByTestId("queue-draft-button").click();
  await page.locator("#finish").click();
  await expect(page.locator("#messages li")).toHaveText(["Scoped message"]);
  await expect(page.locator("body")).not.toHaveAttribute(
    "data-wrong-form-clicked",
  );
});

for (const mode of ["delayed", "ignored", "cleared-only"]) {
  test(`handles ${mode} submission without duplicate clicks or lost items`, async ({
    page,
  }) => {
    await openComposer(page, "home");
    await page.locator("form").evaluate((form, mode) => {
      form.dataset.sendMode = mode;
    }, mode);
    await page.locator("#generate").click();
    await page.getByRole("textbox").fill("Queued once");
    await page.getByTestId("queue-draft-button").click();
    await page.locator("#finish").click();
    if (mode === "delayed") {
      await expect(page.locator("#messages li")).toHaveText(["Queued once"]);
      await expect(page.getByTestId("queue-item")).toHaveCount(0);
    } else {
      await expect(page.getByTestId("queue-item")).toHaveAttribute(
        "data-status",
        "failed",
      );
      await page.locator("#generate").click();
      await page.locator("#finish").click();
      await expect(page.getByTestId("queue-item")).toContainText("Queued once");
      await expect(page.locator("#messages li")).toHaveCount(0);
    }
    await expect(page.locator("form")).toHaveAttribute("data-clicks", "1");
  });
}

test("blocks approval and error transitions until a safe completion", async ({
  page,
}) => {
  await openComposer(page, "home");
  await page.locator("#generate").click();
  await page.getByRole("textbox").fill("Wait for completion");
  await page.getByTestId("queue-draft-button").click();
  await page.locator("#approve").click();
  await expect(page.getByTestId("queue-item")).toHaveCount(1);
  await expect(page.locator("#messages li")).toHaveCount(0);
  await page.locator("#fail").click();
  await expect(page.getByTestId("queue-item")).toHaveCount(1);
  await expect(page.locator("#messages li")).toHaveCount(0);
  await page.locator("#finish").click();
  await expect(page.locator("#messages li")).toHaveText([
    "Wait for completion",
  ]);
});

test("autoSend=false keeps an updated-composer queue pending across turns", async ({
  page,
  context,
}) => {
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  await worker.evaluate(async () => {
    const extension = self as unknown as {
      chrome: {
        storage: {
          local: { set(value: Record<string, unknown>): Promise<void> };
        };
      };
    };
    await extension.chrome.storage.local.set({
      "message-queue:chatgpt%3Aconversation%3Aupdated-composer": {
        schemaVersion: 2,
        items: [],
        settings: { autoSend: false, paused: false },
        preferences: { collapsed: false },
      },
    });
  });
  await openComposer(page, "home");
  await page.locator("#generate").click();
  await page.getByRole("textbox").fill("Automatic sending is disabled");
  await page.getByTestId("queue-draft-button").click();
  await page.locator("#finish").click();
  await expect(page.getByTestId("queue-item")).toHaveAttribute(
    "data-status",
    "pending",
  );
  await expect(page.locator("#messages li")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("queue-item")).toContainText(
    "Automatic sending is disabled",
  );
  await page.getByRole("button", { name: "Resume queue" }).click();
  await page.locator("#generate").click();
  await page.locator("#finish").click();
  await expect(page.getByTestId("queue-item")).toHaveAttribute(
    "data-status",
    "pending",
  );
  await expect(page.locator("#messages li")).toHaveCount(0);
});

for (const variant of ["home", "logged-out", "signed-in-thread"]) {
  test(`${variant}: acknowledges generation without legacy transcript attributes and continues`, async ({
    page,
  }) => {
    await openComposer(page, variant);
    await page
      .locator("form")
      .evaluate((form) => form.setAttribute("data-no-author-role", ""));
    await page.locator("#generate").click();
    for (const text of ["test 1", "test 2", "test 3"]) {
      await page.getByRole("textbox").fill(text);
      await page.getByTestId("queue-draft-button").click();
    }
    for (let count = 1; count <= 3; count += 1) {
      await page.locator("#finish").click();
      await expect(page.locator("#messages li")).toHaveCount(count);
      await expect(page.getByTestId("queue-item")).toHaveCount(3 - count);
    }
    await expect(page.locator("#messages li")).toHaveText([
      "test 1",
      "test 2",
      "test 3",
    ]);
  });
}

test("settles a late accepted send without retrying its click", async ({
  page,
}) => {
  await openComposer(page, "logged-out");
  await page.locator("form").evaluate((form) => {
    form.dataset.sendMode = "late";
    form.setAttribute("data-no-author-role", "");
  });
  await page.locator("#generate").click();
  await page.getByRole("textbox").fill("Delayed server acceptance");
  await page.getByTestId("queue-draft-button").click();
  await page.locator("#finish").click();
  await expect(page.getByTestId("queue-item")).toHaveAttribute(
    "data-status",
    "failed",
  );
  await expect(page.locator("#messages li")).toHaveText([
    "Delayed server acceptance",
  ]);
  await expect(page.getByTestId("queue-item")).toHaveCount(0);
  await expect(page.locator("form")).toHaveAttribute("data-clicks", "1");
});

test("offers Resume for an idle signed-in queue with an empty composer", async ({
  page,
}) => {
  await openComposer(page, "home");
  await page.getByRole("textbox").fill("Start this queue");
  await page.getByTestId("queue-draft-button").click();
  await expect(page.getByTestId("queue-draft-button")).toBeDisabled();
  const resume = page.getByRole("button", { name: "Resume queue" });
  await expect(resume).toBeEnabled();
  await resume.click();
  await expect(page.locator("#messages li")).toHaveText(["Start this queue"]);
  await expect(page.getByTestId("queue-item")).toHaveCount(0);
});

test("lets the user mark an already-sent failure as sent and resume the remaining queue", async ({
  page,
}) => {
  await openComposer(page, "logged-out");
  await page.locator("form").evaluate((form) => {
    form.dataset.sendMode = "cleared-only";
  });
  await page.locator("#generate").click();
  for (const text of ["Already delivered", "Continue after recovery"]) {
    await page.getByRole("textbox").fill(text);
    await page.getByTestId("queue-draft-button").click();
  }
  await page.locator("#finish").click();
  await expect(page.getByTestId("queue-item").first()).toHaveAttribute(
    "data-status",
    "failed",
  );
  await page
    .getByRole("button", { name: "Mark queued message 1 as sent" })
    .click();
  await expect(page.getByTestId("queue-item")).toHaveCount(1);
  await page.locator("form").evaluate((form) => {
    delete form.dataset.sendMode;
  });
  await page.getByRole("button", { name: "Resume queue" }).click();
  await expect(page.locator("#messages li")).toHaveText([
    "Continue after recovery",
  ]);
  await expect(page.getByTestId("queue-item")).toHaveCount(0);
});

test("acknowledges a logged-out send across new-chat ID assignment", async ({
  page,
}) => {
  await openComposer(page, "logged-out", "https://chatgpt.com/");
  await page.locator("form").evaluate((form) => {
    form.setAttribute("data-no-author-role", "");
    form.dataset.promoteTo = "/uc/assigned-chat";
  });
  for (const text of ["First new-chat message", "Second new-chat message"]) {
    await page.getByRole("textbox").fill(text);
    await page.getByTestId("queue-draft-button").click();
  }
  await page.getByRole("button", { name: "Resume queue" }).click();
  await expect(page).toHaveURL("https://chatgpt.com/uc/assigned-chat");
  await expect(page.locator("#messages li")).toHaveText([
    "First new-chat message",
  ]);
  await expect(page.getByTestId("queue-item-preview")).toHaveText([
    "Second new-chat message",
  ]);
  await page.locator("#finish").click();
  await expect(page.locator("#messages li")).toHaveText([
    "First new-chat message",
    "Second new-chat message",
  ]);
  await expect(page.getByTestId("queue-item")).toHaveCount(0);
});

test("restores a delivered in-flight send after reload and resumes the remaining queue", async ({
  page,
}) => {
  const url =
    "https://chatgpt.com/c/updated-composer?persist-history&no-author-role";
  await openComposer(page, "signed-in-thread", url);
  for (const text of ["Delivered before reload", "Continue after reload"]) {
    await page.getByRole("textbox").fill(text);
    await page.getByTestId("queue-draft-button").click();
  }
  await page.locator("form").evaluate((form) => {
    form.dataset.sendMode = "reload";
  });
  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Resume queue" }).click();
  await reloaded;
  await expect(page.getByTestId("queue-item-preview")).toHaveText([
    "Continue after reload",
  ]);
  await page.getByRole("button", { name: "Resume queue" }).click();
  await expect(page.locator("#messages li")).toHaveText([
    "Delivered before reload",
    "Continue after reload",
  ]);
  await expect(page.getByTestId("queue-item")).toHaveCount(0);
});

test("a signed-in accepted message is confirmed without legacy transcript or Stop markers", async ({
  page,
}) => {
  await openComposer(
    page,
    "signed-in-thread",
    "https://chatgpt.com/c/updated-composer?no-author-role",
  );
  await page.getByRole("textbox").fill("Render this exactly once");
  await page.getByTestId("queue-draft-button").click();
  await page.getByRole("button", { name: "Resume queue" }).click();
  await expect(page.locator("#messages li")).toHaveText([
    "Render this exactly once",
  ]);
  await expect(page.getByTestId("queue-item")).toHaveCount(0);
  await expect(page.locator("form")).toHaveAttribute("data-clicks", "1");
});

test("explains an unconfirmed send and supports an explicit retry", async ({
  page,
}) => {
  await openComposer(page, "home");
  await page.locator("form").evaluate((form) => {
    form.dataset.sendMode = "cleared-only";
  });
  await page.getByRole("textbox").fill("Only retry if absent from chat");
  await page.getByTestId("queue-draft-button").click();
  await page.getByRole("button", { name: "Resume queue" }).click();
  await expect(page.getByTestId("queue-delivery-help")).toContainText(
    "Otherwise, choose Retry",
  );
  await expect(page.getByTestId("queue-item")).toContainText(
    "Check whether this was sent",
  );
  await page.locator("form").evaluate((form) => {
    delete form.dataset.sendMode;
  });
  await page.getByRole("button", { name: "Retry queued message 1" }).click();
  await expect(page.locator("#messages li")).toHaveText([
    "Only retry if absent from chat",
  ]);
  await expect(page.getByTestId("queue-item")).toHaveCount(0);
});

for (const reflow of [false, true]) {
  test(`confirms delivered text outside main without legacy markers (paragraph reflow=${reflow})`, async ({
    page,
  }) => {
    const url = `https://chatgpt.com/c/updated-composer?no-main&no-author-role&no-generation-signals${reflow ? "&reflow" : ""}`;
    await openComposer(page, "home", url);
    const text = reflow
      ? "First paragraph\nSecond paragraph"
      : "Delivered outside main";
    await expect(page.locator("main")).toHaveCount(0);
    await page.getByRole("textbox").fill(text);
    await page.getByTestId("queue-draft-button").click();
    await page.getByRole("button", { name: "Resume queue" }).click();
    await expect(page.locator("#messages li")).toHaveCount(1);
    await expect(page.getByTestId("queue-item")).toHaveCount(0);
    await expect(page.locator("form")).toHaveAttribute("data-clicks", "1");
  });
}
