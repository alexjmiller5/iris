import { chromium, expect } from "@playwright/test";
import { enrollmentHub } from "./enrollment-hub";
import { installCoreSchemas, logDDL } from "./workspace-regression-hub";

/** Reference columns end to end: titles, opening a linked page over the current table,
 * editing it, and leaving for its own table. Uses a disposable hub and browser. */
const origin = process.env.IRIS_TEST_ORIGIN ?? "http://127.0.0.1:19640";
if (new URL(origin).hostname !== "127.0.0.1")
  throw new Error("Use the disposable local workspace.");
const source = process.argv[2];
if (!source)
  throw new Error("Provide a Soma checkout for the isolated Worker fixture.");
const shots = process.env.IRIS_TEST_SHOTS;
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ["saved-views", "catalog-log"]);
logDDL(
  hub.db,
  `CREATE TABLE projects (
	id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))), title TEXT, status TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	deleted_at TEXT, hub_at TEXT
)`,
);
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN project_id TEXT");
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN related_ids TEXT");
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN lead_ids TEXT");
hub.db.db.exec(`
	INSERT INTO catalog_tables(id,kind,display) VALUES ('projects','table','title');
	INSERT INTO catalog_tables(id,kind,display) VALUES ('catalog_properties','system','id');
	INSERT INTO catalog_properties(id,tbl,col,label,sort,type,ref_table,options) VALUES
		('projects.title','projects','title','Title',0,'text',NULL,NULL),
		('projects.status','projects','status','Status',1,'select',NULL,'[{"v":"Active","color":"blue"},{"v":"Paused"}]'),
		('widgets.project_id','widgets','project_id','Project',7,'ref','projects',NULL),
		('widgets.related_ids','widgets','related_ids','Related projects',8,'multi_ref','projects',NULL),
		('widgets.lead_ids','widgets','lead_ids','Lead project',9,'multi_ref','projects',NULL);
	UPDATE catalog_properties SET max_items=1 WHERE id='widgets.lead_ids';
	INSERT INTO projects(id,title,status) VALUES
		('garden','Garden redesign','Active'),('kitchen','Kitchen refresh','Paused'),
		('archive','Photo archive','Active');
	INSERT INTO projects(id,title,deleted_at) VALUES ('gone','Trashed project','2026-01-01T00:00:00.000Z');
	UPDATE widgets SET project_id='garden', related_ids='["kitchen","archive"]', lead_ids='["archive"]' WHERE id='fixture-record';
	UPDATE widgets SET project_id='gone' WHERE id='second-record';
	UPDATE catalog_properties SET updated_at='2026-01-01T00:00:00.000Z' WHERE updated_at IS NULL;
`);
const browser = await chromium.launch({
  executablePath: process.env.IRIS_CHROME,
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const shot = async (name: string) => {
  if (!shots) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shots}/${name}.png` });
};
try {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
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
  if (!link) throw new Error("Approval link missing.");
  expect((await hub.approve(link)).status).toBe(200);
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click();
  await page
    .locator("#sidebar")
    .getByRole("button", { name: "Widgets", exact: true })
    .click();

  const row = page.locator("#database tr[data-record=fixture-record]");
  const project = row.locator("td[data-col=project_id]");
  const related = row.locator("td[data-col=related_ids]");
  const peek = page.locator("#peek");
  const heading = page.locator("#heading");
  // Titles replace IDs, and a target in the trash is not a link.
  await expect(
    project.getByRole("button", { name: "Open Garden redesign" }),
  ).toBeVisible();
  await expect(related.locator(".file-property")).toHaveText([
    "Kitchen refresh",
    "Photo archive",
  ]);
  const gone = page.locator(
    "tr[data-record=second-record] td[data-col=project_id]",
  );
  await expect(gone).toContainText("Unavailable");
  await expect(gone.locator("[data-action=open-reference]")).toHaveCount(0);
  await shot("table");

  // The linked page opens over this table in the layout the workspace opens rows in.
  for (const mode of ["Full screen", "Side view", "Center view"]) {
    await page.locator("#toolbar [data-action=settings]").click();
    await page
      .locator("#menu")
      .getByRole("button", { name: mode, exact: true })
      .click();
    await project.getByRole("button", { name: "Open Garden redesign" }).click();
    await expect(peek.locator(".record-title")).toHaveValue("Garden redesign");
    await expect(
      peek.getByRole("button", { name: mode, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(heading).toContainText("Widgets");
    await expect(row).toHaveCount(1);
    await expect(peek.locator(".pill")).toHaveText("Active");
    await shot("page-" + mode.split(" ")[0].toLowerCase());
    await page.getByRole("button", { name: "Close page", exact: true }).click();
    await expect(peek).toBeHidden();
    await expect(
      project.getByRole("button", { name: "Open Garden redesign" }),
    ).toBeFocused();
  }

  // Edits go to the linked page's table, and the chip behind it follows the title.
  await project.getByRole("button", { name: "Open Garden redesign" }).click();
  await peek.locator("[data-field=status]").click();
  await page.locator("#menu [data-choice=Paused]").click();
  await expect(peek.locator(".pill")).toHaveText("Paused");
  await peek.locator(".record-title").fill("Garden plan");
  await page.keyboard.press("Enter");
  await expect(project.locator(".file-property")).toHaveText("Garden plan");
  await expect(peek.locator(".record-title")).toHaveValue("Garden plan");
  await expect
    .poll(() =>
      hub.db.db
        .query("SELECT title,status FROM projects WHERE id='garden'")
        .get(),
    )
    .toEqual({ title: "Garden plan", status: "Paused" });
  expect(
    hub.db.db
      .query("SELECT title FROM widgets WHERE id='fixture-record'")
      .get(),
  ).toEqual({
    title: "Fixture record",
  });

  // The address reopens the same page over the same table, and Back returns through it.
  expect(new URL(page.url()).searchParams.get("rowTable")).toBe("projects");
  await page.reload();
  await expect(peek.locator(".record-title")).toHaveValue("Garden plan");
  await expect(heading).toContainText("Widgets");
  await peek.getByRole("button", { name: "Open the Projects table" }).click();
  await expect(heading).toContainText("Projects");
  await expect(peek).toBeHidden();
  await expect(page.locator("#database tr[data-record]")).toHaveCount(3);
  await page.goBack();
  await expect(heading).toContainText("Widgets");
  await expect(peek.locator(".record-title")).toHaveValue("Garden plan");
  await page.getByRole("button", { name: "Close page", exact: true }).click();

  // The column's own menu goes to the table it points at.
  await page
    .getByRole("button", { name: "Project column", exact: true })
    .click();
  await page
    .locator("#menu")
    .getByRole("button", { name: "Open Projects table" })
    .click();
  await expect(heading).toContainText("Projects");
  await expect(page.locator("#menu")).toBeHidden();
  await page.goBack();
  await expect(heading).toContainText("Widgets");

  // The info button in the column menu edits the description, as in Notion.
  await page
    .getByRole("button", { name: "Project column", exact: true })
    .click();
  await page
    .locator("#menu")
    .getByRole("button", { name: "Add a description" })
    .click();
  const description = page.getByRole("textbox", {
    name: "Project description",
  });
  await expect(description).toBeFocused();
  await description.fill("Project this widget belongs to.");
  await description.press("Enter");
  await expect(page.locator("#menu")).toBeHidden();
  // The page-only session ended at the reload above, so check the local replica.
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (
            await (window as any).irisWorkspaceBackend.load("widgets")
          ).columns.find((col: { id: string }) => col.id === "project_id")
            .description,
      ),
    )
    .toBe("Project this widget belongs to.");
  await expect(
    page.locator("#database th[data-col=project_id] [data-column-info]"),
  ).toBeAttached();
  await page
    .getByRole("button", { name: "Project column", exact: true })
    .click();
  await page
    .locator("#menu")
    .getByRole("button", { name: "Show description" })
    .click();
  await expect(description).toHaveValue("Project this widget belongs to.");
  await page.keyboard.press("Escape");
  await expect(page.locator("#menu")).toBeHidden();

  // The rest of the cell still edits the reference, and the find bar matches titles.
  await project.locator("[data-action=cell]").click();
  await page.locator("#menu [data-choice=archive]").click();
  await expect(project.locator(".file-property")).toHaveText("Photo archive");
  // The reload ended the page-only session, so read the replica.
  expect(
    await page.evaluate(() =>
      (window as any).irisWorkspaceBackend.loadRecord(
        "widgets",
        "fixture-record",
      ),
    ),
  ).toMatchObject({ project_id: "archive" });
  await page.locator("#toolbar [data-action=search]").click();
  await page.locator("#query").fill("kitchen");
  await expect(page.locator("#database tr[data-record]")).toHaveCount(1);
  await page.locator("#query").fill("");

  // A reference inside an ordinary page opens the same way.
  await row.locator("[data-action=open-row]").click({ force: true });
  await shot("own-page");
  await peek.getByRole("button", { name: "Open Kitchen refresh" }).click();
  await expect(peek.locator(".record-title")).toHaveValue("Kitchen refresh");
  await page.goBack();
  await expect(peek.locator(".record-title")).toHaveValue("Fixture record");
  await page.getByRole("button", { name: "Close page", exact: true }).click();

  expect(
    await page.evaluate(() =>
      (window as any).irisWorkspaceBackend.loadRecord(
        "widgets",
        "fixture-record",
      ),
    ),
  ).toMatchObject({ name: "Fixture record" });

  // A list capped at one target swaps its target instead of failing on a second pick.
  const lead = row.locator("td[data-col=lead_ids]");
  await lead.locator("[data-action=cell]").click();
  await page.locator("#menu [data-choice=kitchen]").click();
  await expect(lead.locator(".file-property")).toHaveText(["Kitchen refresh"]);
  await page.keyboard.press("Escape");
  expect(
    await page.evaluate(() =>
      (window as any).irisWorkspaceBackend.loadRecord(
        "widgets",
        "fixture-record",
      ),
    ),
  ).toMatchObject({ lead_ids: '["kitchen"]' });

  // Trash acts on the linked page, never on the row that links to it.
  await related.getByRole("button", { name: "Open Kitchen refresh" }).click();
  await peek.getByRole("button", { name: "Page actions" }).click();
  await page
    .locator("#menu")
    .getByRole("button", { name: "Move to trash" })
    .click();
  await expect(peek).toBeHidden();
  await expect(related.locator(".unavailable")).toHaveCount(1);
  await expect(row).toHaveCount(1);

  await page.setViewportSize({ width: 390, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  await project.getByRole("button", { name: "Open Photo archive" }).click();
  await expect(
    peek.getByRole("button", { name: "Open the Projects table" }),
  ).toBeInViewport({
    ratio: 1,
  });
  await shot("phone-dark");
  expect(errors).toEqual([]);
  console.log(
    "Reference columns show titles and open, edit, trash and leave for linked pages.",
  );
} catch (error) {
  if (shots) await page.screenshot({ path: shots + "/failure.png" });
  throw error;
} finally {
  await browser.close();
  hub.server.stop(true);
}
