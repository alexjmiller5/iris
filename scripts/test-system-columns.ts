import { chromium, expect } from "@playwright/test";
import { enrollmentHub } from "./enrollment-hub";
import { installCoreSchemas, logDDL } from "./workspace-regression-hub";

// Created, Last edited and ID: hidden until a view asks, sortable and filterable by local day,
// read-only on an open page, and usable as a calendar date.
//   cd apps/web && bunx wrangler dev --local --local-protocol https --port 19623
//   IRIS_CHROME=/path/to/chrome bun scripts/test-system-columns.ts <soma-checkout>
// IRIS_TEST_SHOTS=<dir> keeps light, dark and phone screenshots.
const origin = process.env.IRIS_TEST_ORIGIN ?? "https://127.0.0.1:19623";
const source = process.argv[2];
if (!source || new URL(origin).hostname !== "127.0.0.1")
  throw new Error(
    "Provide a Soma checkout and use the disposable loopback workspace.",
  );
const shots = process.env.IRIS_TEST_SHOTS;
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ["saved-views", "view-defaults"]);
logDDL(
  hub.db,
  `CREATE TABLE iris_preferences (
	id TEXT PRIMARY KEY NOT NULL, key TEXT NOT NULL DEFAULT '', scope TEXT, value TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT, hub_at TEXT
)`,
);
hub.db.db
  .exec(`INSERT INTO catalog_tables(id,kind,display) VALUES ('iris_preferences','config','key');
	INSERT INTO catalog_properties(id,tbl,col,label,sort,type) VALUES
		('iris_preferences.key','iris_preferences','key','Key',0,'text'),
		('iris_preferences.scope','iris_preferences','scope','Scope',1,'text'),
		('iris_preferences.value','iris_preferences','value','Value',2,'json')`);
logDDL(hub.db, 'ALTER TABLE "widgets" ADD COLUMN "added_by" TEXT');
// Late on March 9 in New York is already March 10 in UTC.
hub.db.db
  .exec(`INSERT INTO views(id,tbl,name,definition) VALUES ('plain','widgets','Plain','{"version":2}'),
		('asks','widgets','Asks','{"version":2,"columns":["title","created_at"],"sort":[{"column":"created_at","direction":"desc"}]}');
	DELETE FROM widgets;
	INSERT INTO widgets(id,title,added_by,created_at,updated_at) VALUES
		('row-a','Alpha','music-sync','2026-03-09T16:00:00.000Z','2026-03-12T16:00:00.000Z'),
		('row-b','Beta',NULL,'2026-03-10T03:30:00.000Z','2026-03-11T16:00:00.000Z'),
		('row-c','Gamma','Mac-mini','2026-03-10T16:00:00.000Z','2026-03-10T16:00:00.000Z')`);

const browser = await chromium.launch({
  executablePath: process.env.IRIS_CHROME,
  headless: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    ignoreHTTPSErrors: true,
    timezoneId: "America/New_York",
  });
  const errors: string[] = [];
  // The self-signed fixture origin cannot register the service worker.
  page.on(
    "pageerror",
    (error) =>
      /ServiceWorker/.test(String(error)) || errors.push(String(error)),
  );
  await page.goto(origin + "/workspace");
  await page.locator("#workspace-sync").click();
  await page
    .locator("#workspace-sync-panel")
    .getByRole("button", { name: "Connect to a hub" })
    .click();
  await page.getByLabel("Hub address").fill(hub.server.url.origin);
  await page
    .getByRole("button", { name: "Approve this browser", exact: true })
    .click();
  const approval = page.getByRole("link", { name: "Open approval page" });
  await expect(approval).toBeVisible();
  expect(
    (await hub.approve((await approval.getAttribute("href"))!)).status,
  ).toBe(200);
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click({ timeout: 45_000 });
  await page
    .getByRole("complementary", { name: "Workspace" })
    .getByRole("button", { name: "Widgets", exact: true })
    .click();
  const head = (id: string) => page.locator(`#database th[data-col="${id}"]`);
  const titles = () =>
    page.locator("#database tr[data-record] td[data-col=name]").allInnerTexts();
  const order = (...names: string[]) =>
    expect
      .poll(
        async () => (await titles()).map((text) => text.trim().split("\n")[0]),
        {
          timeout: 20_000,
        },
      )
      .toEqual(names);
  const tab = (name: string) =>
    page.getByRole("tab", { name, exact: true }).click();
  const menu = page.locator("#menu");

  await expect(page.locator("#database tr[data-record]").first()).toBeVisible({
    timeout: 45_000,
  });
  await tab("Plain");
  await expect(head("quantity")).toBeVisible();
  for (const id of ["added_by", "created_at", "updated_at", "id"])
    await expect(head(id)).toHaveCount(0);
  await tab("Asks");
  await expect(head("created_at")).toBeVisible();
  await expect(head("updated_at")).toHaveCount(0);
  await order("Gamma", "Beta", "Alpha");
  console.log("PASS: hidden by default, shown in a view that lists one");

  // Visibility is the ordinary per-view setting and survives a reload.
  await tab("Plain");
  await head("quantity").locator(".head-cell").click();
  await menu.getByRole("button", { name: "Property visibility" }).click();
  if (shots) await page.screenshot({ path: `${shots}/visibility.png` });
  for (const name of [
    "Show Added by",
    "Show Created",
    "Show Last edited",
    "Show ID",
  ])
    await menu.getByRole("button", { name, exact: true }).click();
  await page.keyboard.press("Escape");
  await head("updated_at").locator(".head-cell").click();
  await expect(
    menu.getByRole("button", { name: "Add a description" }),
  ).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/column-menu.png` });
  await menu.getByRole("button", { name: "Sort descending" }).click();
  await order("Alpha", "Beta", "Gamma");
  await expect
    .poll(
      () =>
        hub.db.db
          .query(
            "SELECT count(*) n FROM iris_preferences WHERE key LIKE '%layout.widgets.plain' AND value LIKE '%updated_at%'",
          )
          .get(),
      { timeout: 20_000 },
    )
    .toEqual({ n: 1 });
  await page.reload();
  await expect(head("updated_at")).toBeVisible({ timeout: 45_000 });
  await expect(head("id")).toBeVisible();
  await order("Alpha", "Beta", "Gamma");
  const cell = page
    .locator("#database tr[data-record] td[data-col=created_at]")
    .nth(1);
  await expect(cell).toContainText("Mar 9");
  await expect(
    page.locator("#database tr[data-record] td[data-col=added_by]"),
  ).toHaveText(["music-sync", "", "Mac-mini"]);
  await cell.click();
  await expect(menu).toBeHidden();
  console.log(
    "PASS: shown, sorted, kept after a reload and read-only in local time",
  );

  // A day means the local day: Beta was made late on March 9 in New York.
  await head("created_at").locator(".head-cell").click();
  await menu.getByRole("button", { name: "Filter", exact: true }).click();
  const day = page.locator("#view-options input[aria-label=Value]").last();
  await day.fill("2026-03-09");
  await day.press("Tab");
  await order("Alpha", "Beta");
  if (shots) await page.screenshot({ path: `${shots}/filter.png` });
  await page.keyboard.press("Escape");
  console.log("PASS: a day filter covers the local day");

  // An open page shows all three, and an edit moves Last edited.
  await page.locator("#database tr[data-record]").first().hover();
  await page
    .locator("#database [data-action=open-row][data-row=row-a]")
    .first()
    .click();
  const field = (id: string) =>
    page.locator(`#peek .record-property-label[data-sync-field=${id}] + .cell`);
  await expect(field("created_at")).toContainText("Mar 9");
  await expect(field("id")).toHaveText("row-a");
  await expect(field("updated_at")).toContainText("Mar 12");
  if (shots) await page.screenshot({ path: `${shots}/page-light.png` });
  await page.locator("#peek [data-action=cell][data-field=quantity]").click();
  await page.locator("#peek .cell-input").fill("7");
  await page.keyboard.press("Enter");
  await expect(field("updated_at")).not.toContainText("Mar 12", {
    timeout: 20_000,
  });
  await page.keyboard.press("Escape");
  console.log("PASS: an open page shows them and Last edited follows an edit");

  await page.getByRole("button", { name: "Add a view", exact: true }).click();
  const dialog = page.locator("#add-view-dialog");
  await dialog.getByLabel("Name").fill("By day");
  await dialog.getByLabel("Layout").selectOption("chart");
  const axis = dialog.getByLabel("Horizontal axis");
  expect(await axis.locator("option").allInnerTexts()).toEqual(
    expect.arrayContaining(["Created", "Last edited"]),
  );
  expect(await axis.locator("option").allInnerTexts()).not.toContain("ID");
  await axis.selectOption({ label: "Created" });
  await dialog.getByLabel("Group dates by").selectOption("day");
  await dialog
    .getByRole("button", { name: "Create view", exact: true })
    .click();
  await expect(page.locator("#database .chart-note")).toContainText("Total 3", {
    timeout: 30_000,
  });
  await page.getByRole("button", { name: "Add a view", exact: true }).click();
  await dialog.getByLabel("Name").fill("Made on");
  await dialog.getByLabel("Layout").selectOption("calendar");
  await dialog
    .getByLabel("Date property", { exact: true })
    .selectOption({ label: "Created" });
  await dialog
    .getByRole("button", { name: "Create view", exact: true })
    .click();
  await expect(page.locator(".month-grid")).toBeVisible({ timeout: 30_000 });
  while (!(await page.locator('[data-calendar-date="2026-03-09"]').count()))
    await page
      .getByRole("button", {
        name:
          new Date() > new Date("2026-03-09") ? "Previous month" : "Next month",
      })
      .click();
  const made = page.locator('[data-calendar-date="2026-03-09"] .month-entry');
  await expect(made).toHaveCount(2);
  await expect(made.first()).not.toHaveAttribute("draggable", "true");
  await expect
    .poll(
      () =>
        hub.db.db
          .query(
            "SELECT count(*) n FROM views WHERE definition LIKE '%created_at%' AND name IN ('By day','Made on')",
          )
          .get(),
      { timeout: 20_000 },
    )
    .toEqual({ n: 2 });
  await tab("Plain");
  await page.getByRole("button", { name: "New page", exact: true }).click();
  const draft = page.getByRole("textbox", {
    name: "New page title",
    exact: true,
  });
  await draft.fill("Delta");
  await draft.press("Enter");
  await expect
    .poll(
      () =>
        hub.db.db
          .query("SELECT added_by FROM widgets WHERE id NOT LIKE 'row-%'")
          .all(),
      { timeout: 20_000 },
    )
    .toEqual([{ added_by: "iris" }]);
  console.log("PASS: a row made here is stamped iris on the hub");
  console.log("PASS: Created drives a chart and a calendar that sync");

  if (shots) {
    for (const [name, width, height] of [
      ["desktop", 1280, 900],
      ["phone", 390, 844],
    ] as const)
      for (const colorScheme of ["light", "dark"] as const) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme });
        await page.goto(origin + "/workspace");
        await expect(page.locator("#database")).toBeVisible({
          timeout: 45_000,
        });
        await tab("Asks").catch(() => {});
        await expect(head("created_at")).toBeAttached();
        await head("created_at").locator(".head-cell").click();
        await page.screenshot({
          path: `${shots}/${name}-${colorScheme}-menu.png`,
        });
        await page.keyboard.press("Escape");
        await page
          .locator("#database [data-action=open-row][data-row=row-b]")
          .first()
          .click({ force: true });
        await expect(field("id")).toHaveText("row-b");
        await field("id").scrollIntoViewIfNeeded();
        await page.screenshot({
          path: `${shots}/${name}-${colorScheme}-page.png`,
        });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
      }
  }
  expect(errors).toEqual([]);
} finally {
  await browser.close().catch(() => {});
  hub.server.stop(true);
}
