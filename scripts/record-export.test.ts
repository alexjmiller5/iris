import { expect, test } from "bun:test";
import {
  serializeExport,
  type ExportSnapshot,
} from "../apps/web/src/lib/export/serialize";

const snapshot: ExportSnapshot = {
  table: "entries",
  properties: [
    { tbl: "entries", col: "body", type: "markdown" },
    { tbl: "entries", col: "empty", type: "text" },
  ],
  rows: [
    {
      id: "e\u0301",
      body: "# Raw\r\n\n_tag_  \n雪",
      empty: "",
      nullable: null,
    },
    { id: "\u00e9", body: "=2+2", empty: null },
  ],
  scope: "loaded",
  completeness: {
    rows: "unknown",
    columns: "full",
    reasons: ["Only loaded rows."],
  },
  acquisition: {
    source: "local-replica",
    capturedAt: "2026-01-01T00:00:00.000Z",
    freshness: "unknown",
    lastSync: null,
    skippedTables: [],
    pendingUiEdits: null,
    rejectedEdits: null,
  },
};

test("JSON export retains exact IDs, raw Markdown, null, empty and absent values", () => {
  const artifact = serializeExport(snapshot, { format: "json" });
  expect(artifact.rowCount).toBe(2);
  const data = JSON.parse(artifact.files[0].text);
  expect(data.rows).toEqual([
    {
      id: "e\u0301",
      body: "# Raw\r\n\n_tag_  \n雪",
      empty: "",
      nullable: null,
    },
    { id: "\u00e9", body: "=2+2", empty: null },
  ]);
  expect(data.acquisition).toEqual({
    source: "local-replica",
    capturedAt: "2026-01-01T00:00:00.000Z",
    freshness: "unknown",
    lastSync: null,
    skippedTables: [],
    pendingUiEdits: null,
    rejectedEdits: null,
  });
  expect(data.scope).toEqual({ kind: "loaded", rowCount: 2 });
  expect(data.completeness.rows).toBe("unknown");
});

test("CSV keeps formula protection and a sidecar from the same capture", () => {
  const artifact = serializeExport(snapshot, { format: "csv" });
  expect(artifact.files).toHaveLength(2);
  expect(artifact.files[0].text).toBe(
    '"id","body","empty","nullable"\r\n' +
      '"e\u0301","# Raw\r\n\n_tag_  \n雪","",\r\n' +
      '"\u00e9","\'=2+2",,\r\n',
  );
  const sidecar = JSON.parse(artifact.files[1].text);
  expect(sidecar.scope).toEqual({ kind: "loaded", rowCount: 2 });
  expect(sidecar.completeness).toEqual(snapshot.completeness);
  expect(sidecar.acquisition).toEqual(snapshot.acquisition);
  expect(sidecar.csv.lossless).toBe(false);
  expect(sidecar).not.toHaveProperty("rows");
});

test("empty selection differs from omitted selection and Unicode IDs stay distinct", () => {
  expect(serializeExport(snapshot, { format: "json", selectedIds: [] }).rowCount).toBe(
    0,
  );
  const selected = serializeExport(snapshot, {
    format: "json",
    selectedIds: ["\u00e9"],
  });
  expect(JSON.parse(selected.files[0].text).rows).toEqual([
    { id: "\u00e9", body: "=2+2", empty: null },
  ]);
  for (const selectedIds of [["missing"], ["\u00e9", "\u00e9"]]) {
    expect(() => serializeExport(snapshot, { format: "json", selectedIds })).toThrow(
      /selection/i,
    );
  }
});

test("invalid numbers do not poison later exports", () => {
  for (const value of [-0, 9007199254740992, Infinity]) {
    const input = { ...snapshot, rows: [{ id: "one", value }] };
    expect(() => serializeExport(input, { format: "json" })).toThrow(/number/i);
  }
  expect(serializeExport(snapshot, { format: "json" }).rowCount).toBe(2);
});

test("content crosses as data without evaluating its Markdown or quoted IDs", () => {
  const body = "'); globalThis.injected = true; //\n<script>throw 1</script>";
  const result = serializeExport({ ...snapshot, rows: [{ id: '"\\opaque', body }] }, { format: "json" });
  expect(JSON.parse(result.files[0].text).rows).toEqual([
    { id: '"\\opaque', body },
  ]);
});

test("JSON export refuses false table completeness and duplicate identities", () => {
  expect(() =>
    serializeExport({
      ...snapshot,
      scope: "table",
      completeness: { ...snapshot.completeness, rows: "complete" },
    }, { format: "json" }),
  ).toThrow(/coverage/i);
  expect(() =>
    serializeExport({ ...snapshot, rows: [{ id: "same" }, { id: "same" }] }, { format: "json" }),
  ).toThrow(/identity/i);
});
