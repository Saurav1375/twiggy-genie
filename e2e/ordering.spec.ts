import { test, expect } from "@playwright/test";
test("demo user orders through chat and sees live status", async ({ page }) => {
  test.setTimeout(90000);
  await page.goto("/");
  await page.getByRole("button", { name: "Try a demo account" }).click();
  await expect(
    page.getByRole("heading", { name: "What are you craving today?" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Something spicy under ₹300" })
    .click();
  await expect(page.getByRole("button", { name: "Confirm order" })).toBeVisible(
    { timeout: 65000 },
  );
  await expect(page.getByText("Order preview", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Confirm order" }).click();
  await expect(page.getByText(/Order placed!/)).toBeVisible();
  await expect(
    page.getByText("Live order tracking", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".inlineTracking small")).toHaveText(
    /accepted|preparing|out for delivery|delivered/i,
    { timeout: 22000 },
  );
  await page.getByRole("button", { name: "Orders", exact: true }).click();
  await expect(
    page
      .locator("aside")
      .getByText(/^(ACCEPTED|PREPARING|OUT FOR DELIVERY|DELIVERED)$/),
  ).toBeVisible();
});
