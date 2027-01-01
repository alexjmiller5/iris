import { chromium, expect } from "@playwright/test";
import { enrollmentHub } from "./enrollment-hub";
import { logDDL } from "./workspace-regression-hub";

const origin = process.env.IRIS_TEST_ORIGIN ?? "http://127.0.0.1:19628";
const source = process.argv[2];
if (!source || new URL(origin).hostname !== "127.0.0.1")
  throw new Error(
    "Provide a Soma checkout and use the disposable loopback workspace.",
  );
const hub = await enrollmentHub(source, origin);
for (const table of ["projects_fixture", "notes_fixture"]) {
  logDDL(
    hub.db,
    `CREATE TABLE ${table} (
		id TEXT PRIMARY KEY NOT NULL, title TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT, hub_at TEXT
	)`,
  );
  hub.db.db.exec(`
		INSERT INTO catalog_tables(id,kind,display) VALUES ('${table}','table','title');
		INSERT INTO catalog_columns(id,tbl,col,type) VALUES ('${table}.title','${table}','title','text');
	`);
}

const browser = await chromium.launch({
  executablePath: process.env.IRIS_CHROME,
  headless: true,
});
try {
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  await page.goto(origin + "/workspace");
  const sync = page.locator("#workspace-sync");
  const syncHeading = page.locator("#workspace-sync-heading");
  const connect = page
    .locator("#workspace-sync-panel")
    .getByRole("button", { name: "Connect to a hub" });
  await expect(sync).toBeVisible();
  await sync.press("Enter");
  await expect(syncHeading).toBeFocused();
  await expect(syncHeading).toHaveCSS("outline-style", "none");
  await expect(connect).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(connect).toBeFocused();
  await expect(connect).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Escape");
  await sync.click();
  await expect(syncHeading).toBeFocused();
  await expect(syncHeading).toHaveCSS("outline-style", "none");
  await connect.click();
  await page.getByLabel("Hub address").fill(hub.server.url.origin);
  await page
    .getByRole("button", { name: "Approve this browser", exact: true })
    .click();
  const approval = page.getByRole("link", { name: "Open approval page" });
  await expect(approval).toBeVisible();
  expect(
    (await hub.approve((await approval.getAttribute("href"))!)).status,
  ).toBe(200);
  const sidebar = page.getByRole("complementary", { name: "Workspace" });
  const widgets = sidebar.getByRole("button", { name: "Widgets", exact: true });
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click({ timeout: 45_000 });
  await expect(sync).toHaveAccessibleName("Up to date", { timeout: 45_000 });
  await widgets.click();
  const newPage = page
    .locator("#database table")
    .getByRole("button", { name: "New row" });
  const footerCell = page.getByRole("cell", { name: "New row", exact: true });
  // A background refresh can redraw the footer between these steps.
  await expect(async () => {
    await footerCell.scrollIntoViewIfNeeded({ timeout: 1000 });
    const footer = (await footerCell.boundingBox())!;
    await page.mouse.move(footer.x + 20, footer.y + footer.height - 2);
    expect(
      await newPage.evaluate((button) => button.matches(":hover"), null, {
        timeout: 1000,
      }),
    ).toBe(true);
  }).toPass({ timeout: 15_000 });

  const tabs = page.getByRole("tablist", { name: "Workspace tabs" });
  const heading = page.locator("#heading h1");
  const active = () => tabs.getByRole("tab", { selected: true });

  await expect(active(), "opening the table names the initial tab").toHaveText(
    "Widgets",
  );
  await expect(page.locator('#top [data-action="home"]')).toHaveCount(0);
  await expect(page.locator("#top .left")).toBeHidden();
  await page.keyboard.press("Meta+t");
  await expect(page.locator("#workspace-search")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tabs.getByRole("tab")).toHaveCount(1);
  await expect(active()).toHaveText("Widgets");
  // True when the workspace kept the shortcut; false leaves it to the window.
  const closeKey = () =>
    page.evaluate(
      () =>
        !window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "w",
            code: "KeyW",
            metaKey: true,
            cancelable: true,
          }),
        ),
    );
  expect(
    await closeKey(),
    "Cmd+W on the last tab is left to close the window",
  ).toBe(false);
  await expect(tabs.getByRole("tab")).toHaveCount(1);
  await page.keyboard.press("Meta+t");
  const instantResults = await page
    .locator("#global-query")
    .evaluate((input: HTMLInputElement) => {
      input.value = "Projects fixture";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return document.querySelector("#workspace-results")?.textContent;
    });
  expect(instantResults).toContain("Projects fixture");
  await page.keyboard.press("Enter");
  await expect(tabs.getByRole("tab")).toHaveCount(2);
  await expect(active()).toHaveText("Projects fixture");
  expect(await closeKey(), "Cmd+W closes a tab while another remains").toBe(
    true,
  );
  await expect(tabs.getByRole("tab")).toHaveCount(1);
  await page.keyboard.press("Meta+Shift+t");
  await expect(tabs.getByRole("tab")).toHaveCount(2);
  await expect(active()).toHaveText("Projects fixture");
  const instantTab = await page.evaluate(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "1",
        code: "Digit1",
        metaKey: true,
        cancelable: true,
      }),
    );
    return document.querySelector('#workspace-tabs [aria-selected="true"]')
      ?.textContent;
  });
  expect(instantTab).toBe("Widgets");
  await expect(heading).toHaveText("Widgets");
  await page.keyboard.press("Meta+2");
  await expect(heading).toHaveText("Projects fixture");

  await page.keyboard.press("Meta+Shift+BracketRight");
  await expect(active(), "cycling right wraps to the first tab").toHaveText(
    "Widgets",
  );
  await expect(heading).toHaveText("Widgets");
  await page.keyboard.press("Meta+Shift+BracketLeft");
  await expect(heading).toHaveText("Projects fixture");

  await page.keyboard.press("Meta+BracketLeft");
  await expect(
    active(),
    "Back follows the second tab’s own history",
  ).toHaveText("Widgets");
  await expect(heading).toHaveText("Widgets");
  await page.keyboard.press("Meta+BracketRight");
  await expect(heading).toHaveText("Projects fixture");

  await page
    .getByRole("button", { name: "Close tab: Projects fixture", exact: true })
    .click();
  await expect(tabs.getByRole("tab")).toHaveCount(1);
  await expect(heading).toHaveText("Widgets");
  await page.keyboard.press("Meta+Shift+t");
  await expect(tabs.getByRole("tab")).toHaveCount(2);
  await expect(heading).toHaveText("Projects fixture");
  await page.keyboard.press("Meta+BracketLeft");
  await expect(heading).toHaveText("Widgets");
  await page.keyboard.press("Meta+BracketRight");
  await expect(heading).toHaveText("Projects fixture");

  await tabs.getByRole("tab", { name: "Widgets", exact: true }).click();
  await expect(heading).toHaveText("Widgets");
  await page
    .getByRole("button", { name: "Close tab: Projects fixture", exact: true })
    .click();
  await page.getByRole("button", { name: "Row menu", exact: true }).click();
  await page
    .getByRole("button", { name: "Reopen closed tab", exact: true })
    .click();
  await expect(heading).toHaveText("Projects fixture");

  const projectTab = tabs.getByRole("tab", { name: "Projects fixture" });
  const widgetTab = tabs.getByRole("tab", { name: "Widgets" });
  await projectTab.dragTo(widgetTab, { targetPosition: { x: 2, y: 10 } });
  await expect(tabs.getByRole("tab")).toHaveText([
    "Projects fixture",
    "Widgets",
  ]);
  await page.keyboard.press("Meta+2");
  await expect(heading).toHaveText("Widgets");
  await page.reload();
  // Every open starts with the sidebar closed.
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click();
  await expect(tabs.getByRole("tab")).toHaveText([
    "Projects fixture",
    "Widgets",
  ]);
  await expect(active()).toHaveText("Widgets");
  await page.keyboard.press("Meta+1");
  await expect(heading).toHaveText("Projects fixture");

  await page.keyboard.press("Meta+t");
  await page.locator("#global-query").fill("Notes fixture");
  await expect(
    page.getByRole("option", { name: /Notes fixture/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(tabs.getByRole("tab")).toHaveText([
    "Projects fixture",
    "Notes fixture",
    "Widgets",
  ]);
  await projectTab.click();
  await tabs
    .getByRole("tab", { name: "Notes fixture", exact: true })
    .click({ modifiers: ["Shift"] });
  await expect(tabs.locator('[data-in-range="true"]')).toHaveCount(2);
  await tabs
    .getByRole("tab", { name: "Notes fixture", exact: true })
    .dragTo(widgetTab, {
      targetPosition: { x: (await widgetTab.boundingBox())!.width - 3, y: 10 },
    });
  await expect(tabs.getByRole("tab")).toHaveText([
    "Widgets",
    "Projects fixture",
    "Notes fixture",
  ]);
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(tabs.getByRole("tab")).toHaveText([
    "Projects fixture",
    "Notes fixture",
    "Widgets",
  ]);

  // A held tab follows the pointer, stays in the bar, and the others make room before the drop.
  const lefts = () =>
    tabs
      .locator("[data-tab-item]")
      .evaluateAll((items) =>
        Object.fromEntries(
          items.map((item) => [
            item.textContent,
            item.getBoundingClientRect().left,
          ]),
        ),
      );
  const settled = async (expected: Record<string, number>) =>
    expect(async () => {
      const now = await lefts();
      for (const [name, left] of Object.entries(expected))
        expect(now[name]).toBeCloseTo(left, 0);
    }).toPass({ timeout: 2000 });
  await projectTab.click();
  await expect(heading).toHaveText("Projects fixture");
  const rest = await lefts();
  const width = rest["Notes fixture"] - rest["Projects fixture"];
  const widgetBox = (await widgetTab.boundingBox())!;
  const grab = { x: widgetBox.x + 40, y: widgetBox.y + 10 };
  const hold = async (dx: number, dy = 0) => {
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + dx, grab.y + dy, { steps: 8 });
  };
  await hold(-width * 0.4);
  await expect(active(), "picking a tab up selects it").toHaveText("Widgets");
  await settled({ ...rest, Widgets: rest["Widgets"] - width * 0.4 });
  await page.mouse.move(grab.x - width * 0.7, grab.y + 60, { steps: 4 });
  await settled({
    "Projects fixture": rest["Projects fixture"],
    Widgets: rest["Widgets"] - width * 0.7,
    "Notes fixture": rest["Widgets"],
  });
  await expect(
    tabs.getByRole("tab"),
    "nothing is saved before the drop",
  ).toHaveText(["Projects fixture", "Notes fixture", "Widgets"]);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await settled(rest);
  await hold(-2000);
  await settled({
    Widgets: rest["Projects fixture"],
    "Projects fixture": rest["Notes fixture"],
  });
  await page.mouse.up();
  await expect(tabs.getByRole("tab")).toHaveText([
    "Widgets",
    "Projects fixture",
    "Notes fixture",
  ]);
  await settled({
    Widgets: rest["Projects fixture"],
    "Notes fixture": rest["Widgets"],
  });
  await expect(active()).toHaveText("Widgets");
  await expect(heading).toHaveText("Widgets");
  await projectTab.click();
  await expect(heading, "a click after a drag still switches").toHaveText(
    "Projects fixture",
  );
  await widgetTab.click();
  await page.keyboard.press("Alt+ArrowRight");
  await page.keyboard.press("Alt+ArrowRight");
  await expect(tabs.getByRole("tab")).toHaveText([
    "Projects fixture",
    "Notes fixture",
    "Widgets",
  ]);

  // A finger scrolls the bar with a swipe and picks a tab up by holding it.
  const touch = await page.context().newCDPSession(page);
  const finger = (type: "touchStart" | "touchMove" | "touchEnd", x = 0) =>
    touch.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: grab.y }],
    });
  const swipe = async (wait: number) => {
    await finger("touchStart", grab.x);
    await page.waitForTimeout(wait);
    for (let step = 1; step <= 8; step++)
      await finger("touchMove", grab.x - (width * step) / 8);
    await finger("touchEnd");
  };
  await projectTab.click();
  await swipe(100);
  await expect(tabs.getByRole("tab")).toHaveText([
    "Projects fixture",
    "Notes fixture",
    "Widgets",
  ]);
  await expect(active()).toHaveText("Projects fixture");
  // Chrome cancels a touch whose first move waits too long on a busy machine, so try again then.
  await expect(async () => {
    await swipe(500);
    await expect(tabs.getByRole("tab")).toHaveText(
      ["Projects fixture", "Widgets", "Notes fixture"],
      { timeout: 500 },
    );
  }).toPass({ timeout: 15_000 });
  await expect(active(), "a tab moved by touch is selected").toHaveText(
    "Widgets",
  );
  await page.keyboard.press("Alt+ArrowRight");
  await expect(tabs.getByRole("tab")).toHaveText([
    "Projects fixture",
    "Notes fixture",
    "Widgets",
  ]);
  await tabs.getByRole("tab", { name: "Notes fixture", exact: true }).click();
  await expect(heading).toHaveText("Notes fixture");
  const close = page.getByRole("button", {
    name: "Close tab: Widgets",
    exact: true,
  });
  await expect(close).toHaveCSS("opacity", "0");
  await widgetTab.hover();
  await expect(close).toHaveCSS("opacity", "1");
  // One highlight covers the whole tab, over its name or its close button; neither paints its own.
  const clear = "rgba(0, 0, 0, 0)";
  for (const part of [widgetTab, close]) {
    await part.hover();
    await expect(page.locator("[data-tab-item]:hover")).not.toHaveCSS(
      "background-color",
      clear,
    );
    await expect(widgetTab).toHaveCSS("background-color", clear);
    await expect(close).toHaveCSS("background-color", clear);
  }

  await page.goto(origin + "/workspace");
  await expect(tabs.getByRole("tab")).toHaveText([
    "Projects fixture",
    "Notes fixture",
    "Widgets",
  ]);
  await expect(active()).toHaveText("Notes fixture");
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click();
  await widgets.click();
  await expect(heading).toHaveText("Widgets");
  const findButton = page.locator('#toolbar [data-action="search"]');
  const findInput = page.getByRole("textbox", { name: "Search database" });
  const firstRecord = page.locator('[data-record="fixture-record"]');
  await expect(firstRecord).toBeVisible();
  await findButton.click();
  await expect(findInput).toHaveValue("");
  await expect(findInput).toBeFocused();
  await expect(findButton).toHaveAttribute("aria-expanded", "true");
  await findInput.fill("no matching record");
  await expect(firstRecord).toHaveCount(0);
  await heading.click();
  await expect(findInput).toHaveValue("no matching record");
  await expect(findInput).toBeInViewport();
  await expect(findButton).toHaveAttribute("aria-expanded", "true");
  await expect(firstRecord).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(findInput).toHaveValue("");
  await expect(findButton).toHaveAttribute("aria-expanded", "false");
  await expect(firstRecord).toBeVisible();

  await page.keyboard.press("Meta+f");
  await expect(findInput).toHaveValue("");
  await expect(findInput).toBeFocused();
  await expect(findButton).toHaveAttribute("aria-expanded", "true");
  await findInput.fill("no matching record");
  await findInput.press("Meta+a");
  await findInput.press("Backspace");
  await expect(findInput).toHaveValue("");
  await expect(findButton).toHaveAttribute("aria-expanded", "false");
  await expect(firstRecord).toBeVisible();

  await findButton.click();
  await findInput.fill("no matching record");
  await findInput.press("Escape");
  await expect(findButton).toHaveAttribute("aria-expanded", "false");
  await expect(findButton).toBeFocused();
  await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(
    sidebar.getByRole("button", { name: "Collapse sidebar" }),
  ).toBeVisible();

  console.log(
    "Workspace tabs respond immediately and support history, cancellation, range moves, and local restoration.",
  );
} finally {
  await browser.close();
  hub.server.stop(true);
  hub.db.db.close();
  hub.auth.db.close();
}
