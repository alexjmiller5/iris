import { chromium, expect } from "@playwright/test";
import { enrollmentHub } from "./enrollment-hub";
import { installCoreSchemas, logDDL } from "./workspace-regression-hub";

/** A date filter set to Tomorrow keeps only rows due on the next day and saves `relative: tomorrow`. */
const origin = process.env.IRIS_TEST_ORIGIN ?? "http://127.0.0.1:19640";
const source = process.argv[2];
if (!source || new URL(origin).hostname !== "127.0.0.1")
  throw new Error(
    "Provide a Soma checkout and use the disposable loopback workspace.",
  );
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ["saved-views"]);
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN due TEXT");
// Device-local dates, the same clock the browser filters with.
const day = (offset: number) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return date.toLocaleDateString("sv-SE");
};
hub.db.db.exec(`
	INSERT INTO catalog_properties (id,tbl,col,label,sort,type) VALUES ('widgets.due','widgets','due','Due date',5,'date');
	UPDATE widgets SET due='${day(0)}' WHERE id='fixture-record';
	UPDATE widgets SET due='${day(1)}' WHERE id='second-record';
	UPDATE widgets SET due='${day(2)}' WHERE id='legacy-record';
	INSERT INTO views (id,tbl,name,definition) VALUES ('fixture-filter','widgets','All','{"version":2}');
`);
const browser = await chromium.launch({
  executablePath: process.env.IRIS_CHROME,
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
try {
  await page.route(origin + "/api/soma-session", (route) =>
    route.fulfill({ status: 503 }),
  );
  await page.goto(origin + "/workspace");
  await page
    .getByRole("button", { name: "Connect to a hub", exact: true })
    .click();
  await page
    .locator("#workspace-sync-panel")
    .getByRole("button", { name: "Connect to a hub" })
    .click();
  await page.getByLabel("Hub address").fill(hub.server.url.origin);
  await page
    .getByRole("button", { name: "Approve this browser", exact: true })
    .click();
  const link = await page
    .getByRole("link", { name: "Open approval page" })
    .getAttribute("href");
  expect((await hub.approve(link!)).status).toBe(200);
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click();
  await page
    .locator("#sidebar")
    .getByRole("button", { name: "Widgets", exact: true })
    .click();
  await expect(page.locator('[data-record="legacy-record"]')).toBeVisible();
  await page
    .locator("#toolbar")
    .getByRole("button", { name: "Filter", exact: true })
    .click();
  const editor = page.getByRole("dialog", { name: "Filters", exact: true });
  await editor.getByRole("button", { name: "Due date", exact: true }).click();
  await editor.getByRole("button", { name: "Date: Specific date" }).click();
  await page.getByRole("option", { name: "Tomorrow", exact: true }).click();
  await expect(page.locator('[data-record="second-record"]')).toBeVisible();
  await expect(page.locator('[data-record="fixture-record"]')).toHaveCount(0);
  await expect(page.locator('[data-record="legacy-record"]')).toHaveCount(0);
  await expect
    .poll(
      () => {
        const row = hub.db.db
          .query("SELECT definition FROM views WHERE id='fixture-filter'")
          .get() as { definition: string };
        return JSON.parse(row.definition).filters;
      },
      { timeout: 20_000 },
    )
    .toEqual([{ column: "due", op: "eq", relative: "tomorrow" }]);
  if (process.env.IRIS_TEST_SHOTS)
    await page.screenshot({
      path: process.env.IRIS_TEST_SHOTS + "/tomorrow.png",
    });
  console.log("relative tomorrow: ok");
} catch (error) {
  if (process.env.IRIS_TEST_SHOTS)
    await page.screenshot({
      path: process.env.IRIS_TEST_SHOTS + "/tomorrow-failure.png",
    });
  throw error;
} finally {
  await browser.close();
  hub.server.stop(true);
}
