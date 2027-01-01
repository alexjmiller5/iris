import { chromium, expect } from "@playwright/test";
import { enrollmentHub } from "./enrollment-hub";
import { installCoreSchemas, logDDL } from "./workspace-regression-hub";

// A chart saved view: created from the New view dialog, it loads every row of
// the view and draws the chosen measure per bucket.
//   cd apps/web && bunx wrangler dev --local --local-protocol https --port 19623
//   IRIS_CHROME=/path/to/chrome bun scripts/test-chart-view.ts <soma-checkout>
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
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN made TEXT");
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN kind TEXT");
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN closed TEXT");
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN checked TEXT");
logDDL(hub.db, "ALTER TABLE widgets ADD COLUMN until TEXT");
logDDL(
  hub.db,
  `CREATE TABLE chart_values (
	id TEXT PRIMARY KEY, title TEXT, color TEXT, icon TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT, hub_at TEXT
)`,
);
logDDL(
  hub.db,
  `CREATE TABLE chart_markers (
	id TEXT PRIMARY KEY, title TEXT, starts_on TEXT, ends_on TEXT, color TEXT, topics TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT, hub_at TEXT
)`,
);
const nested = (last: string) => [
  {
    match: "any",
    filters: [{ column: "quantity", op: "eq", value: 99 }],
    groups: [
      {
        match: "all",
        filters: [{ column: "kind", op: "eq", value: "Small" }],
        groups: [
          {
            match: "any",
            filters: ["2026-01-15", last].map((value) => ({
              column: "made",
              op: "eq",
              value,
            })),
          },
        ],
      },
    ],
  },
];
// 450 rows over three months: more than one page, so the chart must load the rest.
hub.db.db
  .exec(`INSERT INTO catalog_columns(id,tbl,col,label,sort,type,options)
	VALUES ('widgets.made','widgets','made','Made',5,'date',NULL),
	('widgets.kind','widgets','kind','Kind',6,'select','[{"v":"Small"},{"v":"Large"}]'),
	('widgets.closed','widgets','closed','Closed',7,'date',NULL),
	('widgets.checked','widgets','checked','Checked',8,'datetime',NULL),
	('widgets.until','widgets','until','Until',9,'datetime',NULL),
	('chart_values.title','chart_values','title','Title',0,'text',NULL),
	('chart_values.color','chart_values','color','Color',1,'text',NULL),
	('chart_values.icon','chart_values','icon','Icon',2,'text',NULL),
	('chart_markers.title','chart_markers','title','Title',0,'text',NULL),
	('chart_markers.starts_on','chart_markers','starts_on','Date',1,'date',NULL),
	('chart_markers.ends_on','chart_markers','ends_on','End',2,'date',NULL),
	('chart_markers.color','chart_markers','color','Color',3,'select','[{"v":"blue"}]'),
	('chart_markers.topics','chart_markers','topics','Topics',4,'multi_select','[{"v":"Money"},{"v":"Moves"}]');
	INSERT INTO catalog_tables(id,kind,display) VALUES ('chart_markers','table','title'),('chart_values','table','title');
	INSERT INTO chart_values(id,title,color) VALUES ('small','Small','#ff0000');
	INSERT INTO chart_markers(id,title,starts_on,ends_on,color,topics) VALUES
		('bonus','Sample bonus','2026-02-10',NULL,'blue','["Money"]'),
		('move','Sample move','2026-03-01','2026-03-10',NULL,'["Moves"]');
	INSERT INTO views(id,tbl,name,definition) VALUES ('all','widgets','All','{"version":2}'),
		('nested','widgets','Nested','${JSON.stringify({
      version: 2,
      groups: nested("2026-04-15"),
      presentation: {
        kind: "chart",
        xColumn: "made",
        bucket: "month",
        measure: "count",
        chartKind: "bar",
      },
    })}');
	DELETE FROM widgets;
	WITH RECURSIVE sample(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sample WHERE n<450)
	INSERT INTO widgets(id,title,quantity,made,kind,closed,checked) SELECT printf('sample-%04d',n),printf('Sample %04d',n),2,
		CASE WHEN n<=100 THEN '2026-01-15' WHEN n<=300 THEN '2026-02-15' ELSE '2026-04-15' END,
		CASE WHEN n%2 THEN 'Small' ELSE 'Large' END,
		CASE WHEN n<=50 THEN '2026-02-20' END,
		CASE WHEN n=1 THEN '2026-03-09T16:00:00.000Z' ELSE '2026-03-10T06:30:00.000Z' END FROM sample;
	UPDATE widgets SET until='2026-03-09T16:45:00.000Z' WHERE id='sample-0001';
	UPDATE widgets SET until='2026-03-10T07:00:00.000Z' WHERE id='sample-0002'`);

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
  await expect(page.locator("#database tr[data-record]").first()).toBeVisible({
    timeout: 45_000,
  });

  // A control that cannot apply shows its reason when tapped, and does nothing else.
  // This workspace has no favorites table, so the star is off.
  const star = page.locator("#top [data-action=favorite][aria-disabled=true]");
  await star.click({ force: true });
  await expect(page.locator("#cell-notice-message")).toHaveText(
    "Sidebar pins need provisioning; sync their schema and catalog first.",
  );
  await expect(star).not.toHaveClass(/starred/);
  // A layout or measure the table has no column for says which column it needs.
  await page.evaluate(`realFields = viewCreationFields;
    viewCreationFields = (layout) => (layout === "board" ? [] : realFields(layout));
    numberTypes = chartNumberTypes.splice(0)`);
  await page.getByRole("button", { name: "Add a view", exact: true }).click();
  const choice = (value: string) =>
    page.locator(`#add-view-dialog option[value=${value}]`);
  await expect(choice("board")).toHaveText("Board (needs a select column)");
  await expect(choice("board")).toHaveAttribute("disabled");
  await expect(choice("calendar")).toHaveText("Calendar");
  await page.locator("#add-view-dialog").getByLabel("Layout").selectOption("chart");
  await expect(choice("sum")).toHaveText(
    "Sum of a number (needs a number column)",
  );
  await expect(choice("sum")).toHaveAttribute("disabled");
  await page.keyboard.press("Escape");
  await page.evaluate(
    "viewCreationFields = realFields; chartNumberTypes.push(...numberTypes)",
  );
  await page.getByRole("button", { name: "Add a view", exact: true }).click();
  await expect(choice("board")).toHaveText("Board");
  const dialog = page.locator("#add-view-dialog");
  await dialog.getByLabel("Name").fill("Quantity by month");
  await dialog.getByLabel("Layout").selectOption("chart");
  await dialog.getByLabel("Horizontal axis").selectOption({ label: "Made" });
  await expect(dialog.getByLabel("Group dates by")).toHaveValue("month");
  await expect(dialog.getByLabel("Number column")).toBeHidden();
  await dialog.getByLabel("Show").selectOption("sum");
  await dialog.getByLabel("Number column").selectOption({ label: "Quantity" });
  await dialog.getByLabel("Split by").selectOption({ label: "Kind" });
  await dialog
    .getByRole("button", { name: "Create view", exact: true })
    .click();

  const note = page.locator("#database .chart-note");
  await expect(note).toHaveText(
    "Sum of Quantity by Made · Total 900 · 225 per month",
    {
      timeout: 30_000,
    },
  );
  const drawn = () =>
    page.locator("#database canvas").evaluate((canvas) => {
      const pixels = (canvas as HTMLCanvasElement)
        .getContext("2d")!
        .getImageData(
          0,
          0,
          (canvas as HTMLCanvasElement).width,
          (canvas as HTMLCanvasElement).height,
        ).data;
      let inked = 0;
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) inked++;
      return inked;
    });
  await expect.poll(drawn, { timeout: 15_000 }).toBeGreaterThan(5000);
  await expect(page.locator("#database canvas")).toHaveAttribute(
    "aria-label",
    "Sum of Quantity by Made",
  );
  await expect(
    page.getByRole("tab", { name: "Quantity by month", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const saved = hub.db.db.query(
    "SELECT definition FROM views WHERE name='Quantity by month'",
  );
  await expect
    .poll(
      () =>
        JSON.parse(
          (saved.get() as { definition: string } | null)?.definition ?? "{}",
        ),
      {
        timeout: 20_000,
      },
    )
    .toMatchObject({
      presentation: {
        kind: "chart",
        xColumn: "made",
        bucket: "month",
        measure: "sum",
        valueColumn: "quantity",
        seriesColumn: "kind",
        chartKind: "bar",
      },
    });
  console.log(
    "PASS: a chart view saves its settings, loads every row and draws",
  );

  const presentation = () =>
    JSON.parse(
      (saved.get() as { definition: string } | null)?.definition ?? "{}",
    ).presentation;
  const options = page.getByRole("button", {
    name: "Chart options",
    exact: true,
  });
  const menu = page.locator("#menu");
  await expect(
    page.locator("#toolbar").getByRole("button", { name: "Sort" }),
  ).toHaveCount(0);

  // The range: a preset, a dragged handle, a calendar day.
  await options.click();
  await menu.getByRole("button", { name: /^Range/ }).click();
  await menu.getByRole("button", { name: "Last 90 days" }).click();
  await expect(note).toContainText("Total 700");
  await expect
    .poll(presentation, { timeout: 20_000 })
    .toMatchObject({ range: "last_90_days" });
  await page.keyboard.press("Escape");
  const start = page.getByRole("slider", { name: "Start date" });
  const box = (await start.boundingBox())!;
  const track = (await page.locator(".chart-track").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * 0.7, track.y + 18, {
    steps: 6,
  });
  await page.mouse.up();
  await expect(note).toContainText("Total 300");
  await expect.poll(presentation, { timeout: 20_000 }).toMatchObject({
    rangeStart: expect.stringMatching(/^2026-03/),
    rangeEnd: "2026-04-15",
  });
  expect(presentation().range).toBeUndefined();
  await page.locator("[data-chart-day=start]").click();
  await menu.locator("[data-date-field=start]").fill("Feb 1, 2026");
  await menu.locator("[data-date-field=start]").press("Enter");
  await expect(note).toContainText("Total 700");
  await expect
    .poll(presentation, { timeout: 20_000 })
    .toMatchObject({ rangeStart: "2026-02-01" });
  await page.keyboard.press("Escape");

  // Hidden values and toggles redraw, stay in the menu and survive a reload.
  await options.click();
  await menu.getByRole("button", { name: /^Visible values/ }).click();
  await menu.getByRole("button", { name: "Small" }).click();
  await expect(menu.getByRole("button", { name: "Small" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(note).toContainText("Total 350");
  await menu.getByRole("button", { name: "Visible values" }).click();
  await menu.getByRole("switch", { name: "Running total" }).click();
  await expect(note).toContainText("Now 350");
  await expect
    .poll(presentation, { timeout: 20_000 })
    .toMatchObject({ hiddenSeries: ["Small"], runningTotal: true });
  await page.reload();
  await expect(note).toContainText("Now 350", { timeout: 30_000 });
  await options.click();
  await menu.getByRole("switch", { name: "Hide amounts" }).click();
  await expect(note).toContainText("•••");
  await menu.getByRole("switch", { name: "Hide amounts" }).click();
  await expect(note).toContainText("Now 350");
  await menu.getByRole("switch", { name: "Running total" }).click();
  await menu.getByRole("button", { name: /^Range/ }).click();
  await menu.getByRole("button", { name: "All dates" }).click();
  await page.keyboard.press("Escape");
  await page
    .locator(".chart-key")
    .getByRole("button", { name: "Small" })
    .click();
  await expect(note).toHaveText(
    "Sum of Quantity by Made · Total 900 · 225 per month",
  );

  // Markers by topic, a running total from the first record, open counts and the day boundary.
  const choose = async (...names: (string | RegExp)[]) => {
    for (const name of names) await menu.getByRole("button", { name }).click();
  };
  await options.click();
  await choose(/^Markers/, "Money");
  const markers = page.locator(".chart-markers li");
  await expect(markers).toHaveCount(1);
  await expect(markers).toContainText("Sample bonus");
  await expect
    .poll(presentation, { timeout: 20_000 })
    .toMatchObject({ markerTopics: ["Money"] });
  await choose("Moves");
  await expect(markers).toHaveCount(2);
  if (shots) {
    await page.keyboard.press("Escape");
    await page.screenshot({ path: `${shots}/chart-markers.png` });
    await options.click();
  } else
    await menu.getByRole("button", { name: "Markers", exact: true }).click();
  await choose(/^Range/, "Last 90 days");
  await menu.getByRole("switch", { name: "Running total" }).click();
  await expect(note).toContainText("Now 700");
  await menu
    .getByRole("switch", { name: "Count from the first record" })
    .click();
  await expect(note).toContainText("Now 900");
  await expect
    .poll(presentation, { timeout: 20_000 })
    .toMatchObject({ runningFromFirst: true });
  await menu.getByRole("switch", { name: "Running total" }).click();
  await choose(/^Range/, "All dates", /^Show/, "Open on each day", "Closed");
  await expect(note).toHaveText("Open rows by Made · Now 400");
  await expect
    .poll(presentation, { timeout: 20_000 })
    .toMatchObject({ measure: "open", endColumn: "closed" });
  // A level is a running total already: its switch is on, and off draws the change per bucket.
  const running = menu.getByRole("switch", { name: "Running total" });
  await expect(running).toBeEnabled();
  await expect(running).toHaveAttribute("aria-checked", "true");
  await running.click();
  await expect(note).toContainText("Change in open rows by Made · Total 400");
  await expect(running).toHaveAttribute("aria-checked", "false");
  await expect
    .poll(presentation, { timeout: 20_000 })
    .toMatchObject({ measure: "open", runningTotal: false });
  await running.click();
  await expect(note).toHaveText("Open rows by Made · Now 400");
  await expect
    .poll(presentation, { timeout: 20_000 })
    .not.toHaveProperty("runningTotal");
  // A switch that cannot apply stays in place and says why.
  await choose(/^Show/, "Average");
  await expect(running).toBeDisabled();
  await expect(running).toContainText("Averages cannot be added up");
  await expect(menu.getByRole("switch", { name: "14-day average" })).toBeEnabled();
  if (shots) await page.screenshot({ path: `${shots}/chart-options.png` });
  await choose(
    /^Show/,
    "Number of rows",
    /^Column Made/,
    "Checked",
    /^Group by/,
    "Day",
  );
  await expect(page.locator("[data-chart-day=end]")).toContainText("Mar 10");
  await choose(/^Day starts/, "3:00 AM");
  await expect(page.locator(".chart-range")).toBeHidden();
  await expect
    .poll(
      () => JSON.parse((saved.get() as { definition: string }).definition),
      { timeout: 20_000 },
    )
    .toMatchObject({ timeZone: "America/New_York", dayStartMinutes: 180 });
  await choose(/^Column Checked/, "Made", /^Group by/, "Month", /^Show/, "Sum");
  await page.keyboard.press("Escape");
  await expect(note).toHaveText(
    "Sum of Quantity by Made · Total 900 · 225 per month",
  );
  console.log(
    "PASS: markers, first-record totals, open counts and the day boundary save",
  );

  // A timeline draws each row from its start to its end, and a number can be the axis.
  await options.click();
  await choose(/^Draw as/, "Timeline", /^Ends/, "Until");
  await expect(note).toHaveText(
    "Time by Checked · Total 1h 15m · 38m per day · 448 without a date left out",
  );
  await expect
    .poll(presentation, { timeout: 20_000 })
    .toMatchObject({
      chartKind: "timeline",
      xColumn: "checked",
      endColumn: "until",
    });
  await expect(
    menu.getByRole("switch", { name: "Percent of total" }),
  ).toBeDisabled();
  await expect(
    page.locator(".chart-key .chart-swatch").first(),
  ).toHaveAttribute("style", /#ff0000|var\(--chart/);
  if (shots) {
    await page.keyboard.press("Escape");
    await page.screenshot({ path: `${shots}/chart-timeline.png` });
    await options.click();
  }
  await choose(/^Draw as/, "Bars", /^Column Checked/, "Quantity");
  await expect(note).toHaveText("Rows by Quantity · Total 450");
  await expect
    .poll(presentation, { timeout: 20_000 })
    .toMatchObject({ xColumn: "quantity" });
  expect(presentation()).not.toHaveProperty("endColumn");
  await choose(/^Visible values/, "Hide all");
  await menu.getByLabel("Search values").fill("sma");
  await expect(menu.getByRole("button", { name: "Large" })).toBeHidden();
  await menu.getByRole("button", { name: "Small" }).click();
  await expect(note).toContainText("Total 225");
  await expect(menu.getByLabel("Search values")).toHaveValue("sma");
  await choose(
    "Show all",
    "Visible values",
    /^Column Quantity/,
    "Made",
    /^Show/,
    "Sum",
  );
  // Only a date axis has markers.
  await choose(/^Markers/, "Money", "Moves", /^Markers$/);
  await page.keyboard.press("Escape");
  await expect(note).toHaveText(
    "Sum of Quantity by Made · Total 900 · 225 per month",
  );
  console.log("PASS: timelines, number axes and value search save to the view");

  // A filter keeps charting every match while its menu is open.
  await page.locator("#toolbar [data-action=filter]").click();
  await page
    .locator("#view-filter-properties [data-add-view-property=kind]")
    .click();
  await page
    .locator("#view-options")
    .getByRole("button", { name: /^Value:/ })
    .click();
  await page.getByRole("option", { name: "Large", exact: true }).click();
  await expect(note).toContainText("Total 450", { timeout: 20_000 });
  await page.keyboard.press("Escape");

  // On a phone, touching a bucket lists its amounts under the chart.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(note).toContainText("Total 450", { timeout: 30_000 });
  const plot = (await page.locator("#database canvas").boundingBox())!;
  await page.mouse.click(plot.x + plot.width * 0.9, plot.y + plot.height * 0.6);
  await expect(page.locator(".chart-detail")).toContainText("Apr 2026");
  await expect(page.locator(".chart-detail")).toContainText("150");
  // A long marker list never pushes the tapped amounts down.
  expect((await page.locator(".chart-detail").boundingBox())!.y).toBeLessThan(
    (await page.locator(".chart-markers").boundingBox())!.y,
  );
  // A finger drawn sideways across the chart reads each bucket and moves nothing.
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const finger = (type: "touchStart" | "touchMove" | "touchEnd", at?: number) =>
    touch.send("Input.dispatchTouchEvent", {
      type,
      touchPoints:
        at === undefined
          ? []
          : [{ x: plot.x + plot.width * at, y: plot.y + plot.height * 0.6 }],
    });
  const read = new Set<string>();
  await finger("touchStart", 0.95);
  for (let at = 0.93; at > 0.15; at -= 0.02) {
    await finger("touchMove", at);
    // Rows that arrive under the finger redraw the chart without ending the drag.
    if (read.size === 1) await page.evaluate("database()");
    await page.waitForTimeout(16);
    read.add(
      (await page
        .locator(".chart-detail > div:first-child > span:first-child")
        .textContent())!,
    );
  }
  await finger("touchEnd");
  expect([...read]).toEqual(["Apr 2026", "Mar 2026", "Feb 2026", "Jan 2026"]);
  const sideways = await page.locator("#database canvas").evaluate((canvas) => {
    const found: string[] = [];
    for (let box = canvas.parentElement; box; box = box.parentElement)
      if (
        box.scrollLeft ||
        (box.scrollWidth > box.clientWidth &&
          ["auto", "scroll"].includes(getComputedStyle(box).overflowX))
      )
        found.push(
          `${box.id || box.className}: ${box.scrollWidth} in ${box.clientWidth}`,
        );
    return found;
  });
  expect(sideways).toEqual([]);
  await expect(page.locator("#database canvas")).toHaveCSS(
    "touch-action",
    "pan-y",
  );
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  // An open chart follows a theme change.
  const grid = () =>
    page.locator("#database canvas").evaluate((canvas) => {
      const { width, height } = canvas as HTMLCanvasElement;
      const context = (canvas as HTMLCanvasElement).getContext("2d")!;
      let light = 0;
      const pixels = context.getImageData(0, 0, width, height).data;
      for (let i = 0; i < pixels.length; i += 4)
        if (
          pixels[i + 3] > 200 &&
          pixels[i] > 215 &&
          pixels[i + 1] > 215 &&
          pixels[i + 2] > 215
        )
          light++;
      return light;
    });
  const inLight = await grid();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(grid).toBeLessThan(inLight / 2);
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(grid).toBeGreaterThan(inLight / 2);
  await page.setViewportSize({ width: 1280, height: 900 });
  console.log(
    "PASS: range, values, toggles, filters and phone detail save to the view",
  );

  // Groups three deep open, edit and save with their shape intact.
  const quantity = page.getByRole("tab", {
    name: "Quantity by month",
    exact: true,
  });
  await page.getByRole("tab", { name: "Nested", exact: true }).click();
  await expect(note).toContainText("Total 125", { timeout: 20_000 });
  await page.locator("#toolbar [data-action=filter]").click();
  const filters = page.locator("#view-options");
  await expect(filters.locator(".query-group-nested")).toHaveCount(3);
  if (shots) await page.screenshot({ path: `${shots}/chart-nested.png` });
  await filters.locator("input[aria-label=Value]").last().fill("2026-02-15");
  await filters.locator("input[aria-label=Value]").last().press("Tab");
  await expect(note).toContainText("Total 150", { timeout: 20_000 });
  await expect
    .poll(
      () =>
        JSON.parse(
          (
            hub.db.db
              .query("SELECT definition FROM views WHERE id='nested'")
              .get() as {
              definition: string;
            }
          ).definition,
        ).groups,
      { timeout: 20_000 },
    )
    .toEqual(nested("2026-02-15"));
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(note).toContainText("Total 150", { timeout: 30_000 });
  await quantity.click();
  await expect(note).toContainText("Total 450", { timeout: 20_000 });
  console.log("PASS: filter groups three deep keep their shape");

  if (shots) {
    await page.screenshot({ path: `${shots}/chart-light.png` });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await expect(note).toContainText("Total 450", { timeout: 30_000 });
    await expect.poll(drawn, { timeout: 15_000 }).toBeGreaterThan(5000);
    await page.screenshot({ path: `${shots}/chart-dark.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(drawn, { timeout: 15_000 }).toBeGreaterThan(2000);
    await page.screenshot({ path: `${shots}/chart-phone.png` });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  }
} finally {
  await browser.close().catch(() => {});
  hub.server.stop(true);
}
