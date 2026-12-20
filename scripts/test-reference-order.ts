import { chromium, expect } from "@playwright/test";
import { enrollmentHub } from "./enrollment-hub";
import { installCoreSchemas, logDDL } from "./workspace-regression-hub";

/** Ordered reference lists reorder by drag and by Alt+arrow; unordered lists stay fixed.
 * Uses a disposable hub and browser. */
const origin = process.env.IRIS_TEST_ORIGIN ?? "http://127.0.0.1:19641";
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
	id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))), title TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	deleted_at TEXT, hub_at TEXT
)`,
);
if (
  !hub.db.db
    .query(
      "SELECT 1 FROM pragma_table_info('catalog_properties') WHERE name='ordered'",
    )
    .get()
)
  logDDL(hub.db, "ALTER TABLE catalog_properties ADD COLUMN ordered INTEGER");
logDDL(
  hub.db,
  `CREATE TABLE documents (
	id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))), title TEXT, body TEXT, draft_key TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	deleted_at TEXT, hub_at TEXT
)`,
);
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN note_document_ids TEXT");
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN step_ids TEXT");
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN related_ids TEXT");
hub.db.db.exec(`
	INSERT INTO catalog_tables(id,kind,display) VALUES ('projects','table','title');
	INSERT INTO catalog_properties(id,tbl,col,label,sort,type,ref_table,ordered) VALUES
		('projects.title','projects','title','Title',0,'text',NULL,NULL),
		('widgets.step_ids','widgets','step_ids','Steps',7,'multi_ref','projects',1),
		('widgets.related_ids','widgets','related_ids','Related',8,'multi_ref','projects',NULL);
	INSERT INTO catalog_tables(id,kind,display) VALUES ('documents','table','title');
	INSERT INTO catalog_properties(id,tbl,col,label,sort,type,ref_table,ordered) VALUES
		('documents.title','documents','title','Title',0,'text',NULL,NULL),
		('documents.body','documents','body','Body',1,'markdown',NULL,NULL),
		('documents.draft_key','documents','draft_key','Draft key',2,'text',NULL,NULL),
		('widgets.note_document_ids','widgets','note_document_ids','Note Files',9,'multi_ref','documents',1);
	INSERT INTO documents(id,title,body) VALUES ('d1','First note','one'),('d2','Second note','two'),('d3','Third note','three');
	UPDATE widgets SET note_document_ids='["d1","d2","d3"]' WHERE id='fixture-record';
	INSERT INTO projects(id,title) VALUES ('a','Alpha'),('b','Bravo'),('c','Charlie');
	UPDATE widgets SET step_ids='["a","b","c"]', related_ids='["a","b"]' WHERE id='fixture-record';
	UPDATE catalog_properties SET updated_at='2026-01-01T00:00:00.000Z' WHERE updated_at IS NULL;
`);
const browser = await chromium.launch({
  executablePath: process.env.IRIS_CHROME,
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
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
  const steps = row.locator("td[data-col=step_ids] .file-property");
  const related = row.locator("td[data-col=related_ids]");
  const stored = (col: string) =>
    (
      hub.db.db
        .query(`SELECT ${col} AS v FROM widgets WHERE id='fixture-record'`)
        .get() as { v: string }
    ).v;
  await expect(steps).toHaveText(["Alpha", "Bravo", "Charlie"]);
  await expect(related.locator("[draggable]")).toHaveCount(0);

  await steps.nth(2).dragTo(steps.nth(0));
  await expect(steps).toHaveText(["Charlie", "Alpha", "Bravo"]);
  await expect.poll(() => stored("step_ids")).toBe('["c","a","b"]');

  await steps.nth(1).focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(steps).toHaveText(["Charlie", "Bravo", "Alpha"]);
  await expect(steps.nth(2)).toBeFocused();
  await expect.poll(() => stored("step_ids")).toBe('["c","b","a"]');
  await page.keyboard.press("Alt+ArrowDown");
  await expect(steps).toHaveText(["Charlie", "Bravo", "Alpha"]);

  await page.keyboard.press("Meta+z");
  await expect(steps).toHaveText(["Charlie", "Alpha", "Bravo"]);
  // The same list reorders on the open record page.
  await row.getByRole("button", { name: /^Open/ }).first().click();
  const peek = page.locator("#peek");
  const peekSteps = peek.locator(
    '.file-list[data-field="step_ids"] .file-property',
  );
  await expect(peekSteps).toHaveText(["Charlie", "Alpha", "Bravo"]);
  const shot = async (name: string) => {
    if (shots) await peek.screenshot({ path: `${shots}/${name}.png` });
  };
  await peekSteps.nth(2).hover();
  await shot("1-before");
  await peekSteps.nth(2).dragTo(peekSteps.nth(0));
  await expect(peekSteps).toHaveText(["Bravo", "Charlie", "Alpha"]);
  await expect.poll(() => stored("step_ids")).toBe('["b","c","a"]');
  await shot("2-after-drag");
  await peekSteps.nth(0).focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(peekSteps).toHaveText(["Charlie", "Bravo", "Alpha"]);
  await shot("3-after-keyboard");
  // Mid-drag the other chips make room, and a drop in the list's own gap still saves.
  const box = async (index: number) =>
    (await peekSteps.nth(index).boundingBox())!;
  const first = await box(0);
  const last = await box(2);
  await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2);
  await page.mouse.down();
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2, {
    steps: 8,
  });
  await expect(peekSteps).toHaveText(["Alpha", "Charlie", "Bravo"]);
  const moved = await box(0);
  await page.mouse.move(moved.x + moved.width + 2, moved.y + moved.height / 2, {
    steps: 3,
  });
  await page.mouse.up();
  await expect.poll(() => stored("step_ids")).toBe('["a","c","b"]');
  await expect(peekSteps).toHaveText(["Alpha", "Charlie", "Bravo"]);
  await peekSteps.nth(0).dragTo(peekSteps.nth(1));
  await peekSteps.nth(2).dragTo(peekSteps.nth(1));
  await expect(peekSteps).toHaveText(["Charlie", "Bravo", "Alpha"]);
  await expect.poll(() => stored("step_ids")).toBe('["c","b","a"]');

  // Note Files are an ordered list of documents and reorder the same way.
  const notes = peek.locator(
    '.file-list[data-field="note_document_ids"] .file-property',
  );
  await expect(notes).toHaveText(["First note", "Second note", "Third note"]);
  await notes.nth(2).dragTo(notes.nth(0));
  await expect(notes).toHaveText(["Third note", "First note", "Second note"]);
  await expect.poll(() => stored("note_document_ids")).toBe('["d3","d1","d2"]');
  await shot("4-note-files-after-drag");
  await notes.nth(0).focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(notes).toHaveText(["First note", "Third note", "Second note"]);
  await expect.poll(() => stored("note_document_ids")).toBe('["d1","d3","d2"]');
  await page.keyboard.press("Escape");
  await expect(page.locator("#peek")).toBeHidden();
  await expect(steps).toHaveText(["Charlie", "Bravo", "Alpha"]);
  await steps.nth(0).click();
  await expect(page.locator("#peek .record-title, #heading")).not.toHaveCount(
    0,
  );
  expect(stored("related_ids")).toBe('["a","b"]');

  expect(errors).toEqual([]);
  console.log(
    "Ordered reference lists reorder by drag and keyboard, persist, undo, and still open.",
  );
} finally {
  await browser.close();
  hub.server.stop(true);
}
