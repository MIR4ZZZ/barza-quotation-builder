const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../order-core.js");

function draftFromQuantities(groups) {
  const draft = Core.createDraft();
  draft.models = groups.map((quantities, modelIndex) => ({
    id: `model-${modelIndex}`,
    catalogId: "",
    name: `${modelIndex + 4}\u201d Test mattress`,
    description: "Test construction",
    referencePrice: "",
    sizes: quantities.map((qty, sizeIndex) => Core.createSize({
      length: 75,
      width: 36 + sizeIndex * 6,
      thickness: modelIndex + 4,
      qty,
    })),
  }));
  return draft;
}

test("preloads all 13 supplied mattress models", () => {
  assert.equal(Core.DEFAULT_CATALOG.length, 13);
  assert.deepEqual(
    [...new Set(Core.DEFAULT_CATALOG.map((model) => model.name.split(" ").find((part) => /Sleepcare|Medisleep|Goodfeel/i.test(part))))],
    ["Sleepcare", "Medisleep", "Goodfeel"],
  );
  assert.ok(Core.DEFAULT_CATALOG.every((model) => model.referencePrice === ""), "public presets must not expose historical prices");
});

test("calculates the supplied 14, 90, 93 and 200 piece orders", () => {
  const fixtures = [
    [14, [[5], [3, 2, 2], [2]]],
    [90, [[4], [12], [8, 4], [15, 10], [15, 10], [8, 4]]],
    [93, [[8, 5], [25, 6, 5, 3], [20, 2, 5, 6], [4, 4]]],
    [200, [[2, 4], [5, 1], [15, 2, 6], [6, 6], [3], [6], [25, 10, 10], [25, 4, 2, 10], [6, 10, 20, 3, 3], [4], [10, 2]]],
  ];
  fixtures.forEach(([expected, groups]) => assert.equal(Core.totalPieces(draftFromQuantities(groups)), expected));
});

test("accepts unusual custom sizes and warns without changing a mismatched thickness", () => {
  const size = Core.createSize({ length: 75, width: 38, thickness: 5, qty: 6 });
  assert.equal(Core.formatSize(size), '75/38/5\u201d - 6');
  assert.equal(Core.thicknessWarning("Medisleep 8\u201d (Eurotop)", size.thickness), "Model name says 8\u201d, but this size uses 5\u201d.");
  assert.equal(size.thickness, 5);
});

test("reads catalogue depth in common inch notations", () => {
  for (const suffix of ['"', "''", "”", "″", " inches"]) {
    assert.equal(Core.expectedThickness(`Goodfeel Foam 4${suffix}`), 4);
  }
  assert.equal(Core.expectedThickness("Goodfeel Foam 4 models"), null);
});

test("shows only an explicitly supplied model reference price", () => {
  const draft = draftFromQuantities([[2], [3]]);
  draft.models[0].referencePrice = "1234 + GST";
  const message = Core.formatMessage(draft);
  assert.match(message, /Reference price: 1234 \+ GST/);
  assert.equal((message.match(/Reference price:/g) || []).length, 1);
  assert.match(message, /\(5 Pcs\)/);
  assert.match(message, /Thanks & regards\nBarza Trading$/);
});

test("prices sizes by area using the base price for their model and thickness", () => {
  const draft = draftFromQuantities([[2, 1, 3, 1], [1]]);
  const [firstModel, secondModel] = draft.models;
  Object.assign(firstModel, { basePrice: "4321", referencePrice: "Legacy reference" });
  Object.assign(secondModel, { basePrice: "8642" });
  Object.assign(firstModel.sizes[0], { length: 72, width: 36 });
  Object.assign(firstModel.sizes[1], { length: 75, width: 60, colour: "Blue" });
  Object.assign(firstModel.sizes[2], { length: 75, width: 60, thickness: 5 });
  Object.assign(firstModel.sizes[3], { width: "" });
  Object.assign(secondModel.sizes[0], { length: 75, width: 60 });

  const message = Core.formatMessage(draft);
  assert.ok(message.includes("72/36/4” - 2 · ₹4,321 each"));
  assert.ok(message.includes("75/60/4” - 1 · ₹7,502 each (Blue)"));
  assert.ok(message.includes("75/60/5” - 3\n"));
  assert.ok(message.includes("75/?/4” - 1\n"));
  assert.ok(message.includes("75/60/5” - 1 · ₹15,003 each"));
  assert.doesNotMatch(message, /Legacy reference/);
  assert.equal(Core.sizePriceLabel({ referencePrice: "4321" }, firstModel.sizes[0]), "");
  assert.equal(Core.sizePriceLabel({ ...firstModel, basePrice: "-4321" }, firstModel.sizes[0]), "");
  assert.equal(Core.sizePriceLabel({ ...firstModel, baseThickness: "5" }, firstModel.sizes[0]), "");
  assert.equal(Core.sizePriceLabel({ ...firstModel, name: "Custom foam" }, firstModel.sizes[0]), "");
  assert.equal(Core.sizePriceLabel({ ...firstModel, name: "Custom foam", baseThickness: "4" }, firstModel.sizes[0]), "₹4,321 each");
});

test("saved order snapshots remain independent of later catalog edits", () => {
  const workspace = Core.createWorkspace();
  Object.assign(workspace.catalog[0], { basePrice: "8000", baseThickness: "6" });
  const draftModel = Core.modelFromCatalog(workspace.catalog[0]);
  const saved = Core.clone({ draft: { ...Core.createDraft(), models: [draftModel] } });
  workspace.catalog[0].description = "Changed catalog description";
  workspace.catalog[0].basePrice = "9000";
  assert.notEqual(saved.draft.models[0].description, workspace.catalog[0].description);
  assert.equal(saved.draft.models[0].basePrice, "8000");
  assert.equal(saved.draft.models[0].baseThickness, "6");
});

test("draft content detects edits since a snapshot while ignoring sync timestamps", () => {
  const draft = draftFromQuantities([[2]]);
  const saved = Core.clone(draft);
  draft.updatedAt = "2026-12-31T12:00:00.000Z";
  assert.equal(Core.draftContent(draft), Core.draftContent(saved));

  draft.models[0].sizes[0].qty = 3;
  assert.notEqual(Core.draftContent(draft), Core.draftContent(saved));
  draft.models[0].sizes[0].qty = 2;
  draft.models[0].basePrice = "6500.50";
  assert.notEqual(Core.draftContent(draft), Core.draftContent(saved));

  const blank = Core.createDraft();
  const named = { ...blank, name: "New showroom order" };
  assert.notEqual(Core.draftContent(blank), Core.draftContent(named));
});
