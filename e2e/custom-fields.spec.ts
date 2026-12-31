import { expect, test, type Page } from "@playwright/test";
import { axeViolations, card, loginAs, openDemoBoard, toast } from "./helpers";

// Custom fields (docs/CUSTOM_FIELDS.md): a board owner adds a dropdown and a
// number field in board settings, sets them on a card, sees them as list view
// columns, filters by one, and deletes the fields again. A member who is not
// an owner has no settings, and the values stay readable for everyone.

const listRows = (page: Page) => page.getByRole("region", { name: "Cards on this board" }).locator("tbody tr");

test("a board owner adds fields, sets them on a card, lists and filters by them", async ({ page }) => {
  const suffix = String(Date.now() % 100000);
  const size = `Size ${suffix}`;
  const estimate = `Estimate ${suffix}`;

  await loginAs(page, "marta");
  await openDemoBoard(page);
  const boardUrl = page.url();

  // Board settings: add a dropdown and a number field.
  await page.goto(`${boardUrl}/settings`);
  const section = page.getByRole("region", { name: "Custom fields" });
  const addForm = section.locator("form", { has: page.getByRole("button", { name: "Add field" }) });
  await addForm.getByLabel("Field name").fill(size);
  await addForm.getByLabel("Type").selectOption({ label: "Dropdown" });
  await addForm.getByLabel("Options").fill("Small\nMedium\nLarge");
  await addForm.getByRole("button", { name: "Add field" }).click();
  await expect(toast(page)).toContainText("Field added");
  await expect(section.getByRole("listitem").filter({ hasText: size })).toContainText("Small, Medium, Large");

  await addForm.getByLabel("Field name").fill(estimate);
  await addForm.getByLabel("Type").selectOption({ label: "Number" });
  await addForm.getByRole("button", { name: "Add field" }).click();
  await expect(section.getByRole("listitem").filter({ hasText: estimate })).toBeVisible();

  // Move the number field above the dropdown.
  await section.getByRole("button", { name: `Move ${estimate} up` }).click();
  await expect(section.getByRole("listitem").first()).toContainText(estimate);
  expect(await axeViolations(page)).toEqual([]);

  // The card panel: set both values.
  await page.goto(boardUrl);
  await card(page, "In progress", "Migrate blog to MDX").getByRole("link").click();
  await page.waitForURL(/\/cards\//);
  const panel = page.getByRole("dialog", { name: "Open card" });
  await panel.getByLabel(size, { exact: true }).selectOption({ label: "Large" });
  await expect(panel.getByRole("listitem").filter({ hasText: `set ${size} to Large` })).toBeVisible();
  const number = panel.getByLabel(estimate, { exact: true });
  await number.fill("5.50");
  await number.press("Enter");
  await expect(panel.getByRole("listitem").filter({ hasText: `set ${estimate} to 5.5` })).toBeVisible();
  await expect(number).toHaveValue("5.5");
  // A value that is not a number is refused and the old one stays.
  await number.fill("lots");
  await number.press("Enter");
  await expect(toast(page)).toContainText("isn't valid");
  await expect(number).toHaveValue("5.5");
  expect(await axeViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");

  // List view: a sortable column per field.
  await page.goto(`${boardUrl}?view=list`);
  const sizeHeader = page.getByRole("columnheader", { name: size });
  await expect(sizeHeader).toBeVisible();
  await expect(page.getByRole("columnheader", { name: estimate })).toBeVisible();
  await expect(listRows(page).filter({ hasText: "Migrate blog to MDX" })).toContainText("Large");
  await sizeHeader.getByRole("button").click();
  await expect(sizeHeader).toHaveAttribute("aria-sort", "ascending");
  // The only card with a value comes first; cards without one go last.
  await expect(listRows(page).first()).toContainText("Migrate blog to MDX");

  // Filter by the dropdown.
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByLabel("Custom field", { exact: true }).selectOption({ label: size });
  await page.getByLabel(`Value of ${size}`).selectOption({ label: "Large" });
  await expect(listRows(page)).toHaveCount(1);
  await page.getByLabel(`Value of ${size}`).selectOption({ label: "No value" });
  await expect(listRows(page).filter({ hasText: "Migrate blog to MDX" })).toHaveCount(0);
  await page.getByRole("button", { name: "Clear", exact: true }).click();

  // Deleting the fields removes them (and their values) everywhere.
  await page.goto(`${boardUrl}/settings`);
  for (const name of [size, estimate]) {
    await section.getByRole("button", { name: `Delete field ${name}` }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText(`Delete the field ${name}?`);
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(section.getByRole("listitem").filter({ hasText: name })).toHaveCount(0);
  }
  await page.goto(`${boardUrl}?view=list`);
  await expect(page.getByRole("columnheader", { name: size })).toHaveCount(0);
});

test("a field marked Show on card is a pill on the board and on the share link; others stay hidden", async ({ page, browser }) => {
  const suffix = String(Date.now() % 100000);
  const client = `Client ${suffix}`;
  const budget = `Budget ${suffix}`;

  await loginAs(page, "marta");
  await openDemoBoard(page);
  const boardUrl = page.url();

  // Two text fields; only the first will be shown on cards.
  await page.goto(`${boardUrl}/settings`);
  const section = page.getByRole("region", { name: "Custom fields" });
  const addForm = section.locator("form", { has: page.getByRole("button", { name: "Add field" }) });
  for (const name of [client, budget]) {
    await addForm.getByLabel("Field name").fill(name);
    await addForm.getByLabel("Type").selectOption({ label: "Text" });
    await addForm.getByRole("button", { name: "Add field" }).click();
    await expect(section.getByRole("listitem").filter({ hasText: name })).toBeVisible();
  }
  const showClient = section.getByRole("checkbox", { name: `Show on card: ${client}` });
  await expect(showClient).not.toBeChecked();
  await expect(section.getByRole("checkbox", { name: `Show on card: ${budget}` })).not.toBeChecked();

  // Both values set on a card: nothing on its face yet.
  await page.goto(boardUrl);
  const face = card(page, "In progress", "Migrate blog to MDX");
  await face.getByRole("link").click();
  await page.waitForURL(/\/cards\//);
  const panel = page.getByRole("dialog", { name: "Open card" });
  const longClient = "ACME Corporation International Holdings";
  for (const [name, value] of [
    [client, longClient],
    [budget, "Top secret 4711"],
  ]) {
    const input = panel.getByLabel(name, { exact: true });
    await input.fill(value);
    await input.press("Enter");
    await expect(panel.getByRole("listitem").filter({ hasText: `set ${name} to` })).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(face.locator("[data-field-pill]")).toHaveCount(0);

  // The owner marks one field "Show on card".
  await page.goto(`${boardUrl}/settings`);
  await showClient.check();
  await expect(toast(page)).toContainText("Changes saved");
  await expect(showClient).toBeChecked();
  expect(await axeViolations(page)).toEqual([]);

  // On the board: a pill with the clipped value and the whole value in its tooltip.
  await page.goto(boardUrl);
  const pill = face.locator("[data-field-pill]");
  await expect(pill).toHaveCount(1);
  await expect(pill).toContainText(client);
  await expect(pill).toContainText("ACME Corporation");
  await expect(pill).toHaveAttribute("title", `${client}: ${longClient}`);
  await expect(face).not.toContainText("Top secret 4711");
  // No colored edges: the card keeps one neutral 1px border all around (DESIGN.md 4.1).
  const edges = await face.locator("a").first().evaluate((el) => {
    const s = getComputedStyle(el);
    return [s.borderLeftColor, s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftWidth, s.borderTopWidth];
  });
  expect(new Set(edges.slice(0, 4)).size).toBe(1);
  expect(edges.slice(4)).toEqual(["1px", "1px"]);
  expect(await axeViolations(page)).toEqual([]);

  // A share link shows the same pill, and nothing of the hidden field.
  await page.getByRole("button", { name: "Share link" }).click();
  const dialog = page.getByRole("dialog", { name: /Share link for/ });
  if (await dialog.getByRole("button", { name: "Turn off" }).isVisible()) {
    await dialog.getByRole("button", { name: "Turn off" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Turn off" }).click();
  }
  await dialog.getByRole("button", { name: "Turn on link" }).click();
  const url = await dialog.getByRole("textbox", { name: "Share link (read only)" }).inputValue();
  const context = await browser.newContext();
  try {
    const viewer = await context.newPage();
    await viewer.goto(url);
    const shared = viewer
      .getByRole("region", { name: "In progress", exact: true })
      .locator("[data-card-id]")
      .filter({ hasText: "Migrate blog to MDX" });
    const sharedPill = shared.locator("[data-field-pill]");
    await expect(sharedPill).toHaveCount(1);
    await expect(sharedPill).toHaveAttribute("title", `${client}: ${longClient}`);
    const html = await viewer.content();
    expect(html).not.toContain("Top secret 4711");
    expect(html).not.toContain(budget);
    expect(await axeViolations(viewer)).toEqual([]);
    // The card's read-only details list the shown field only.
    await shared.locator("a").click();
    const detail = viewer.getByRole("dialog", { name: "Migrate blog to MDX" });
    await expect(detail.getByText(longClient)).toBeVisible();
    await expect(detail).not.toContainText("Top secret 4711");
  } finally {
    await context.close();
  }

  // Clean up: turn the link off and delete both fields.
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.getByRole("button", { name: "Turn off" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Turn off" }).click();
  await expect(dialog.getByRole("button", { name: "Turn on link" })).toBeVisible();
  await page.goto(`${boardUrl}/settings`);
  for (const name of [client, budget]) {
    await section.getByRole("button", { name: `Delete field ${name}` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(section.getByRole("listitem").filter({ hasText: name })).toHaveCount(0);
  }
});

// v1.9: checkbox, link and person fields.
test("checkbox, link and person fields: set on the card panel, shown on the card, filtered", async ({ page }) => {
  const suffix = String(Date.now() % 100000);
  const approved = `Approved ${suffix}`;
  const spec = `Spec ${suffix}`;
  const lead = `Lead ${suffix}`;

  await loginAs(page, "marta");
  await openDemoBoard(page);
  const boardUrl = page.url();

  await page.goto(`${boardUrl}/settings`);
  const section = page.getByRole("region", { name: "Custom fields" });
  const addForm = section.locator("form", { has: page.getByRole("button", { name: "Add field" }) });
  for (const [name, type] of [
    [approved, "Checkbox"],
    [spec, "Link"],
    [lead, "Person"],
  ]) {
    await addForm.getByLabel("Field name").fill(name);
    await addForm.getByLabel("Type").selectOption({ label: type });
    // Only a dropdown asks for options.
    await expect(addForm.getByLabel("Options")).toHaveCount(0);
    await addForm.getByRole("button", { name: "Add field" }).click();
    await expect(section.getByRole("listitem").filter({ hasText: name })).toContainText(type);
  }
  for (const name of [approved, lead]) await section.getByRole("checkbox", { name: `Show on card: ${name}` }).check();
  await expect(toast(page)).toBeVisible();

  await page.goto(boardUrl);
  await card(page, "In progress", "Migrate blog to MDX").getByRole("link").click();
  await page.waitForURL(/\/cards\//);
  const panel = page.getByRole("dialog", { name: "Open card" });
  await panel.getByLabel(approved, { exact: true }).check();
  await expect(panel.getByRole("listitem").filter({ hasText: `ticked ${approved}` })).toBeVisible();

  const link = panel.getByLabel(spec, { exact: true });
  await link.fill("example.com/spec");
  await link.press("Enter");
  await expect(link).toHaveValue("https://example.com/spec");
  await expect(panel.getByRole("link", { name: `Open link ${spec}` })).toHaveAttribute("href", "https://example.com/spec");
  await link.fill("javascript:alert(1)");
  await link.press("Enter");
  await expect(toast(page)).toContainText("isn't valid");
  await expect(link).toHaveValue("https://example.com/spec");

  const person = panel.getByLabel(lead, { exact: true });
  await expect(person.locator("option", { hasText: "Marta Nowak" })).toHaveCount(1);
  await person.selectOption({ label: "Marta Nowak" });
  await expect(panel.getByRole("listitem").filter({ hasText: `set ${lead} to Marta Nowak` })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");

  // The card face: the person by name and the ticked box.
  const face = card(page, "In progress", "Migrate blog to MDX");
  await expect(face.locator("[data-field-pill]").filter({ hasText: lead })).toContainText("Marta Nowak");
  await expect(face.locator("[data-field-pill]").filter({ hasText: approved })).toContainText("Yes");

  // Filter by the person.
  await page.goto(`${boardUrl}?view=list`);
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByLabel("Custom field", { exact: true }).selectOption({ label: lead });
  await page.getByLabel(`Value of ${lead}`).selectOption({ label: "Marta Nowak" });
  await expect(listRows(page)).toHaveCount(1);
  await expect(listRows(page).first()).toContainText("example.com/spec");
  await page.getByRole("button", { name: "Clear", exact: true }).click();

  await page.goto(`${boardUrl}/settings`);
  for (const name of [approved, spec, lead]) {
    await section.getByRole("button", { name: `Delete field ${name}` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(section.getByRole("listitem").filter({ hasText: name })).toHaveCount(0);
  }
});
