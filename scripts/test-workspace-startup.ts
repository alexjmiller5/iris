import { chromium, expect } from "@playwright/test";
import { enrollmentHub } from "./enrollment-hub";
import { logDDL } from "./workspace-regression-hub";

/** Startup: the sidebar starts closed and one still set of ghost bars shows until the table loads. */
const origin = process.env.IRIS_TEST_ORIGIN ?? "http://127.0.0.1:19640";
if (new URL(origin).hostname !== "127.0.0.1")
  throw new Error("Use the disposable local workspace.");
const source = process.argv[2];
if (!source)
  throw new Error("Provide a Soma checkout for the isolated Worker fixture.");
const shots = process.env.IRIS_TEST_SHOTS;
const hub = await enrollmentHub(source, origin);
logDDL(
  hub.db,
  `CREATE TABLE projects (
	id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))), title TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	deleted_at TEXT, hub_at TEXT
)`,
);
hub.db.db.exec(`
	INSERT INTO catalog_tables(id,kind,display) VALUES ('projects','table','title');
	INSERT INTO catalog_columns(id,tbl,col,label,sort,type) VALUES ('projects.title','projects','title','Title',0,'text');
	INSERT INTO projects(id,title) VALUES ('garden','Garden redesign');
`);
const browser = await chromium.launch({
  executablePath: process.env.IRIS_CHROME,
  headless: true,
});
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  ignoreHTTPSErrors: true,
});
try {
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
  await expect(
    page.locator("#database").getByText("Fixture record"),
  ).toBeVisible();
  await page
    .locator("#sidebar")
    .getByRole("button", { name: "Projects", exact: true })
    .click();
  await expect(
    page.locator("#database").getByText("Garden redesign"),
  ).toBeVisible();

  // Every frame of a fresh open, sampled until the table shows.
  await page.addInitScript(() => {
    const frames: unknown[] = [];
    (window as any).__frames = frames;
    // A slow device, so every loading step paints.
    const postMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...args) {
      setTimeout(() => Reflect.apply(postMessage, this, args), 60);
    };
    // Where every visible ghost bar sits, the title's included.
    const ghosts = () =>
      [
        ...document.querySelectorAll(
          ".startup-title, .loading-skeleton span, .ghost-row span",
        ),
      ]
        .filter((bar) =>
          bar.checkVisibility({
            visibilityProperty: true,
            opacityProperty: true,
          }),
        )
        .map((bar) => {
          const { x, y, width, height } = bar.getBoundingClientRect();
          // Without height it is not painted: the stylesheet is still on its way.
          return height && [x, y, width].map(Math.round).join(",");
        })
        .filter(Boolean)
        .join(" ");
    const sample = () => {
      const root = document.querySelector(".iris-workspace");
      const visible = (s: string) => {
        const el = document.querySelector(s) as HTMLElement | null;
        return (
          !!el &&
          !el.hidden &&
          el.getClientRects().length > 0 &&
          getComputedStyle(el).visibility !== "hidden"
        );
      };
      // Text a person could actually see in a region.
      const seen = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return "";
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let text = "";
        while (walker.nextNode()) {
          const parent = walker.currentNode.parentElement;
          if (
            parent?.checkVisibility({
              visibilityProperty: true,
              opacityProperty: true,
            })
          )
            text += walker.currentNode.textContent;
        }
        return text.replace(/\s+/g, " ").trim().slice(0, 80);
      };
      frames.push({
        t: Math.round(performance.now()),
        sidebarOpen:
          !!root &&
          !root.classList.contains("sidebar-closed") &&
          visible("#sidebar"),
        skeleton: visible("#workspace-startup"),
        ghosts: ghosts(),
        sidebarMoving: document
          .getAnimations()
          .some(
            (a) =>
              (a.effect as KeyframeEffect | null)?.target?.id === "sidebar",
          ),
        top: seen("#top"),
        heading: seen("#heading"),
        toolbar: seen("#toolbar"),
        status: seen("#workspace-status"),
        database: seen("#database"),
      });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  /** Opens Iris and checks every frame until `rows` shows, then a while longer. */
  const launch = async (name: string, path: string, rows: string) => {
    await page.goto(origin + path);
    await expect(page.locator("#database").getByText(rows)).toBeVisible();
    await page.waitForTimeout(1500);
    if (shots) await page.screenshot({ path: `${shots}/startup-${name}.png` });
    const frames = (await page.evaluate(
      () => (window as any).__frames,
    )) as any[];
    const loaded = frames.findIndex((f) => f.database.includes(rows));
    const before = frames.slice(0, loaded);
    expect(
      frames.every((f) => !f.sidebarOpen),
      `${name}: sidebar starts closed`,
    ).toBe(true);
    for (const f of before)
      expect(
        {
          top: f.top,
          heading: f.heading,
          toolbar: f.toolbar,
          status: f.status,
          database: f.database,
        },
        `${name}: nothing but loaders at ${f.t} ms`,
      ).toEqual({
        top: "",
        heading: "",
        toolbar: "",
        status: "",
        database: "",
      });
    expect(
      new Set(
        before.slice(before.findIndex((f) => f.ghosts)).map((f) => f.ghosts),
      ).size,
      `${name}: one set of ghost bars holds still until the rows show`,
    ).toBe(1);
    expect(
      frames.slice(loaded).some((f) => f.ghosts),
      `${name}: no ghost bars once the rows show`,
    ).toBe(false);
    expect(
      frames.some((f) => f.sidebarMoving),
      `${name}: the sidebar never slides on open`,
    ).toBe(false);
  };
  // A fresh launch opens the bare address, like the desktop app does.
  await launch("saved-table", "/workspace", "Garden redesign");
  await launch("link", "/workspace?table=widgets", "Fixture record");
  await launch("other-table", "/workspace", "Fixture record");
  await launch(
    "record",
    "/workspace?table=widgets&row=fixture-record",
    "Fixture record",
  );
  await launch("saved-record", "/workspace", "Fixture record");
  // A person toggling it still gets the slide.
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click();
  expect(
    await page.evaluate(
      () =>
        getComputedStyle(document.querySelector("#sidebar")!)
          .transitionDuration,
    ),
  ).not.toBe("0s");
  console.log("workspace startup: ok");
} finally {
  await browser.close();
  hub.server.stop(true);
}
