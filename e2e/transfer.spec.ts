import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import { axeViolations, column, loginAs, toast } from "./helpers";

// Import, export and backup. The tests build on each other (one shared
// database, run in order): the Trello import creates the board the others use.
test.describe.configure({ mode: "serial" });

const TRELLO_FIXTURE = path.join(__dirname, "..", "src", "lib", "__tests__", "fixtures", "trello-board.json");
const BOARD = "Trello launch plan";

async function openImportedBoardSettings(page: Page) {
  await page.goto("/tasks");
  await page.getByRole("link", { name: new RegExp(BOARD) }).first().click();
  await page.waitForURL(/\/tasks\/[^/]+$/);
  await page.goto(`${page.url()}/settings`);
  await expect(page.getByRole("heading", { name: "Import and export" })).toBeVisible();
}

test("imports a Trello board from the new board dialog", async ({ page }) => {
  await loginAs(page, "admin");
  await page.getByRole("button", { name: "New board" }).first().click();
  await page.getByRole("dialog").getByRole("link", { name: "Import" }).click();
  await expect(page).toHaveURL(/\/tasks\/import$/);
  await expect(page.getByRole("heading", { name: "Import a board", level: 1 })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  await page.getByLabel("Board file (.json)").setInputFiles(TRELLO_FIXTURE);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText("Trello board imported.")).toBeVisible();
  await expect(page.getByText("Left out because archived in Trello: 1 lists, 2 cards.")).toBeVisible();
  await expect(page.getByText(/No Kanbun user for: ghost_user/)).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  await page.getByRole("link", { name: `Open ${BOARD}` }).click();
  await page.waitForURL(/\/tasks\/[^/]+$/);
  await expect(column(page, "Ideas")).toBeVisible();
  await expect(column(page, "Doing")).toBeVisible();
  await expect(column(page, "Ideas").getByText("Design the landing page")).toBeVisible();
  await expect(column(page, "Doing").getByText("Build the signup flow")).toBeVisible();
  // Exact: the board header has an "Archived cards" link.
  await expect(page.getByText("Archived card", { exact: true })).toHaveCount(0);
});

test("rejects a file that is not a board export", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/tasks/import");
  await page.getByLabel("Board file (.json)").setInputFiles({
    name: "notes.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"hello": "world"}'),
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Trello" })).toContainText("This does not look like a Trello board export.");
});

test("imports cards from CSV after a preview", async ({ page }) => {
  await loginAs(page, "admin");
  await openImportedBoardSettings(page);
  const csv = [
    "title;column;priority;deadline;tags;assignees",
    '"Plan, the launch";Ideas;high;2026-12-24;launch;admin',
    "Write the docs;Later;;;docs, launch;nobody",
    ";Ideas;;;;",
  ].join("\r\n");
  await page.getByLabel("CSV file").setInputFiles({ name: "cards.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });

  await expect(page.getByText("2 cards will be imported. Rows skipped: 1. Warnings: 1.")).toBeVisible();
  await expect(page.getByLabel("Separator")).toHaveValue(";");
  await expect(page.getByLabel("Title (required)")).toHaveValue("0");
  const preview = page.getByRole("table", { name: "Preview" });
  await expect(preview.getByRole("cell", { name: "Plan, the launch" })).toBeVisible();
  await expect(preview.getByRole("cell", { name: "Later" })).toBeVisible();
  await expect(page.getByText('Line 3: "nobody" is not a member of this board, not assigned.')).toBeVisible();
  await expect(page.getByText("Line 4: no title, the row is skipped.")).toBeVisible();
  await expect(page.getByText("New columns: Later.")).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  await page.getByRole("button", { name: "Import 2 cards" }).click();
  await expect(page.getByRole("status")).toContainText("2 cards imported");

  await page.getByRole("link", { name: new RegExp(BOARD) }).first().click();
  await page.waitForURL(/\/tasks\/[^/]+$/);
  await expect(column(page, "Ideas").getByText("Plan, the launch")).toBeVisible();
  await expect(column(page, "Later").getByText("Write the docs")).toBeVisible();
});

test("imports custom field columns from CSV: new fields, then the same fields by name", async ({ page }) => {
  await loginAs(page, "admin");
  await openImportedBoardSettings(page);
  const csv = ["title,Team,Points", "Field card one,Web,3", "Field card two,Ops,lots"].join("\r\n");
  await page.getByLabel("CSV file").setInputFiles({ name: "fields.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });

  // Columns that are not card details can become custom fields.
  const fields = page.getByRole("group", { name: "Custom fields" });
  await expect(fields.getByRole("combobox", { name: /^Team/ })).toHaveValue("");
  await fields.getByRole("combobox", { name: /^Team/ }).selectOption({ label: "New field: Dropdown" });
  await fields.getByRole("combobox", { name: /^Points/ }).selectOption({ label: "New field: Number" });
  await expect(page.getByText("New fields: Team, Points.")).toBeVisible();
  await expect(page.getByText("2 cards will be imported. Rows skipped: 0. Warnings: 1.")).toBeVisible();
  await expect(page.getByText('Line 3: "lots" does not fit Points, the value is left out.')).toBeVisible();
  const preview = page.getByRole("table", { name: "Preview" });
  await expect(preview.getByRole("columnheader", { name: "Team" })).toBeVisible();
  await expect(preview.getByRole("cell", { name: "Ops" })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  await page.getByRole("button", { name: "Import 2 cards" }).click();
  await expect(toast(page)).toContainText("2 cards imported");
  const section = page.getByRole("region", { name: "Custom fields" });
  await expect(section.getByRole("listitem").filter({ hasText: "Team" })).toContainText("Web, Ops");
  await expect(section.getByRole("listitem").filter({ hasText: "Points" })).toBeVisible();

  // A second file maps the same headers to those fields; an unknown option is reported.
  const again = ["title,team,points", 'Field card three,ops,"4,5"', "Field card four,Mobile,"].join("\r\n");
  await page.getByLabel("CSV file").setInputFiles({ name: "again.csv", mimeType: "text/csv", buffer: Buffer.from(again) });
  await expect(fields.getByRole("combobox", { name: /^team/ })).toHaveValue(/^field:/);
  await expect(fields.getByRole("combobox", { name: /^points/ })).toHaveValue(/^field:/);
  await expect(page.getByText(/New fields:/)).toHaveCount(0);
  await expect(page.getByText('Line 3: "Mobile" is not an option of Team, the value is left out.')).toBeVisible();
  await page.getByRole("button", { name: "Import 2 cards" }).click();
  await expect(page.getByRole("table", { name: "Preview" })).toHaveCount(0);
  // No field and no option was added for the unknown value.
  await expect(section.getByRole("listitem").filter({ hasText: "Team" })).toContainText("Web, Ops");
  await expect(section.getByRole("listitem").filter({ hasText: "Team" })).not.toContainText("Mobile");
});

test("exports a board as JSON and CSV, and the JSON imports as a new board", async ({ page }) => {
  await loginAs(page, "admin");
  await openImportedBoardSettings(page);

  const [jsonDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Download JSON" }).click(),
  ]);
  expect(jsonDownload.suggestedFilename()).toMatch(/^kanbun-trello-launch-plan-\d{4}-\d{2}-\d{2}\.json$/);
  const jsonPath = await jsonDownload.path();
  const data = JSON.parse(readFileSync(jsonPath, "utf8"));
  expect(data).toMatchObject({ format: "kanbun-export", version: 1, kind: "board" });
  expect(data.boards[0].name).toBe(BOARD);
  expect(data.boards[0].columns.map((c: { name: string }) => c.name)).toEqual(["Ideas", "Doing", "Later"]);

  const [csvDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Download CSV" }).click(),
  ]);
  expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/);
  const csv = readFileSync(await csvDownload.path(), "utf8");
  const lines = csv.replace(/^﻿/, "").split("\r\n");
  // The custom fields the CSV import created come after the built-in columns.
  expect(lines[0]).toBe("title,description,column,priority,deadline,tags,assignees,checklist,created,archived,estimate_minutes,spent_minutes,Team,Points");
  expect(csv).toContain('"Plan, the launch"');
  expect(lines.find((l) => l.startsWith("Field card three,"))).toMatch(/,Ops,4\.5$/);

  data.boards[0].name = "Re-imported plan";
  await page.goto("/tasks/import");
  await page.getByLabel("Board file (.json)").setInputFiles({
    name: "board.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText("Imported 1 board(s).")).toBeVisible();
  await page.getByRole("link", { name: "Open Re-imported plan" }).click();
  await page.waitForURL(/\/tasks\/[^/]+$/);
  await expect(column(page, "Later").getByText("Write the docs")).toBeVisible();
});

test("admin backup downloads a non-empty archive", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/admin/data");
  await expect(page.getByRole("heading", { name: "Backup", exact: true })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  if (process.env.E2E_POSTGRES_URL) {
    // One-click backup is SQLite only; on PostgreSQL the page points to pg_dump.
    await expect(page.getByRole("region", { name: "Backup", exact: true }).getByText(/pg_dump/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Download backup" })).toHaveCount(0);
    return;
  }

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Download backup" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^kanbun-backup-.*\.tar\.gz$/);
  const bytes = readFileSync(await download.path());
  expect(bytes.length).toBeGreaterThan(1024);
  expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]); // gzip

  // backup.json comes first: a 512-byte tar header, then the JSON.
  const tar = gunzipSync(bytes);
  expect(tar.subarray(0, 11).toString()).toBe("backup.json");
  const size = parseInt(tar.subarray(124, 136).toString().replace(/\0.*$/, ""), 8);
  const manifest = JSON.parse(tar.subarray(512, 512 + size).toString());
  if (process.env.ATTACHMENTS_S3_BUCKET) {
    // Files in S3 stay there: the manifest and the page say so.
    expect(manifest.contents.attachments).toBeNull();
    expect(manifest.attachmentStorage).toMatchObject({ type: "s3", included: false });
    await expect(page.getByTestId("backup-s3-note")).toContainText(process.env.ATTACHMENTS_S3_BUCKET);
  } else {
    expect(manifest.contents.attachments).toBe("attachments/");
    expect(manifest.attachmentStorage).toEqual({ type: "local" });
    await expect(page.getByTestId("backup-s3-note")).toHaveCount(0);
  }

  const full = await page.request.get("/api/admin/export");
  expect(full.status()).toBe(200);
  const everything = await full.json();
  expect(everything.kind).toBe("full");
  expect(everything.users.some((u: { username: string }) => u.username === "admin")).toBe(true);
  expect(JSON.stringify(everything)).not.toContain("passwordHash");
});

test("admin data page shows scheduled backups", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/admin/data");
  const section = page.getByRole("region", { name: "Scheduled backups" });
  await expect(section).toBeVisible();
  if (process.env.E2E_POSTGRES_URL) {
    // The job does nothing on PostgreSQL; the page shows a pg_dump schedule instead.
    await expect(section.getByText(/run pg_dump on a schedule/)).toBeVisible();
    await expect(section.locator("code")).toContainText("pg_dump");
    await expect(section.getByRole("button", { name: "Run backup now" })).toHaveCount(0);
    return;
  }
  // scripts/e2e-serve.sh turns them on: daily, to prisma/e2e-backups, keep 3.
  const details = section.getByTestId("scheduled-backup-details");
  await expect(details).toContainText("On");
  await expect(details).toContainText("Daily");
  await expect(details).toContainText("The newest 3 backups");
  await expect(details).toContainText(/e2e-backups/);

  await section.getByRole("button", { name: "Run backup now" }).click();
  await expect(page.getByText("Backup written.")).toBeVisible();
  await expect(details.getByText(/kanbun-backup-.*\.tar\.gz/)).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  await page.goto("/admin/audit?action=backup.scheduled");
  await expect(page.getByRole("cell", { name: /Scheduled backup written/ }).first()).toBeVisible();
});

test("members cannot download backups or full exports", async ({ page }) => {
  await loginAs(page, "marta");
  expect((await page.request.get("/api/admin/backup")).status()).toBe(403);
  expect((await page.request.get("/api/admin/export")).status()).toBe(403);
  await page.goto("/admin/data");
  await expect(page).toHaveURL(/\/tasks$/);
});
