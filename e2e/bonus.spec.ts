import { test, expect } from "@playwright/test";
test("a friend adds to a shared cart and the host sees the update live", async ({
  browser,
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Try a demo account" }).click();
  await page
    .getByRole("button", { name: "Invite friends to add dishes" })
    .click();
  const link = page.getByLabel("Group invitation link");
  await expect(link).toBeVisible();
  const invite = await link.inputValue();
  const guest = await browser.newContext();
  try {
    const friend = await guest.newPage();
    await friend.goto(invite);
    await friend.getByRole("button", { name: "Try a demo account" }).click();
    await expect(
      friend.getByRole("heading", { name: "Add something for yourself" }),
    ).toBeVisible();
    await friend
      .getByRole("button", { name: "Add to shared cart" })
      .first()
      .click();
    await expect(page.getByRole("button", { name: "Cart 1" })).toBeVisible({
      timeout: 10000,
    });
    await expect(
      friend.getByRole("heading", { name: "Group cart" }),
    ).toBeVisible();
  } finally {
    await guest.close();
  }
});
test("voice controls use selected language, populate chat and read reply aloud", async ({
  page,
}) => {
  await page.addInitScript(() => {
    class SpeechRecognitionMock {
      lang = "";
      onstart?: () => void;
      onend?: () => void;
      onresult?: (value: any) => void;
      start() {
        (window as any).__recognitionLanguage = this.lang;
        this.onstart?.();
        this.onresult?.({ results: [[{ transcript: "something nice" }]] });
        this.onend?.();
      }
    }
    Object.defineProperty(window, "SpeechRecognition", {
      value: SpeechRecognitionMock,
      configurable: true,
    });
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        cancel() {},
        speak(message: any) {
          (window as any).__spoken = { text: message.text, lang: message.lang };
        },
      },
      configurable: true,
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Try a demo account" }).click();
  await page.getByLabel("Voice language").selectOption("hi-IN");
  await page.getByRole("button", { name: "Voice input" }).click();
  await expect(
    page.getByPlaceholder("Tell Genie what you'd like to eat…"),
  ).toHaveValue("something nice");
  expect(await page.evaluate(() => (window as any).__recognitionLanguage)).toBe(
    "hi-IN",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page.getByText(/What kind of food are you in the mood for/),
  ).toBeVisible();
  await page.getByTitle("Read aloud").click();
  expect(await page.evaluate(() => (window as any).__spoken.lang)).toBe(
    "hi-IN",
  );
});
