import { expect, test } from "@playwright/test";

test("Playwright smoke test configuration check", async ({ page }) => {
  await page.setContent("<main><h1>BackStage Test Harness Ready</h1></main>");
  await expect(page.getByRole("heading")).toHaveText(
    "BackStage Test Harness Ready"
  );
});
