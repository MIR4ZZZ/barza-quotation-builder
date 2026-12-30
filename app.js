const STORAGE_KEY = "barza-quotation-builder-v1";
const quotationCatalog = globalThis.QUOTATION_CATALOG || [];
const { itemDisplayName } = globalThis.QuotationCore;

const today = new Date();
const todayIso = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

function makeId() {
  return globalThis.crypto?.randomUUID?.() || `item-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function findCatalogProduct(productId) {
  return quotationCatalog.find((product) => product.id === productId);
}

function findCatalogOption(product, optionId) {
  return product?.options.find((option) => option.id === optionId);
}

function applyCatalogOption(item, product, option) {
  item.catalogId = product.id;
  item.optionId = option.id;
  item.name = option.name;
  item.customName = "";
  item.customSize = "";
  item.mrp = option.mrp;
}

function applyCustomCatalogSize(item, product) {
  Object.assign(item, { optionId: "", name: product.name, customName: "", customSize: "", mrp: 0 });
}

function makeCatalogItem(product = quotationCatalog[0], option = product?.options[0]) {
  const item = { id: makeId(), catalogId: "", optionId: "", name: "New item", customName: "", customSize: "", qty: 1, mrp: 0, price: 0 };
  if (product && option) applyCatalogOption(item, product, option);
  return item;
}

const defaultState = {
  quoteNumber: "QT-125",
  quoteDate: todayIso,
  customer: "Customer - Bangalore",
  priceNote: "Customer-specific sale prices shown below",
  taxInclusive: true,
  items: [makeCatalogItem()],
};

let state = loadState();
let saveTimer;
let previewFullSize = false;

const elements = {
  quoteNumber: document.querySelector("#quoteNumber"),
  quoteDate: document.querySelector("#quoteDate"),
  customer: document.querySelector("#customer"),
  priceNote: document.querySelector("#priceNote"),
  taxInclusive: document.querySelector("#taxInclusive"),
  itemEditor: document.querySelector("#itemEditor"),
  itemTemplate: document.querySelector("#itemRowTemplate"),
  previewItems: document.querySelector("#previewItems"),
  saveStatus: document.querySelector("#saveStatus"),
  mobileViewButtons: document.querySelectorAll(".mobile-view-switch [data-mobile-view]"),
  previewShell: document.querySelector("#quotationPreview"),
  previewScroll: document.querySelector("#previewScroll"),
  previewStage: document.querySelector("#previewStage"),
  quotationPaper: document.querySelector("#quotationPaper"),
  previewZoomButton: document.querySelector("#previewZoomButton"),
};

function cloneDefaultState() {
  return {
    ...defaultState,
    items: defaultState.items.map((item) => ({ ...item, id: makeId() })),
  };
}

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!saved || !Array.isArray(saved.items)) return cloneDefaultState();
    return {
      ...cloneDefaultState(),
      ...saved,
      items: saved.items.map((item) => {
        const product = findCatalogProduct(item.catalogId);
        const option = findCatalogOption(product, item.optionId);
        return {
          id: item.id || makeId(),
          catalogId: product?.id || "",
          optionId: option?.id || "",
          name: option?.name || product?.name || String(item.name || ""),
          customName: product ? "" : String(item.customName || item.name || ""),
          customSize: option ? "" : String(item.customSize || ""),
          qty: numberValue(item.qty),
          mrp: option?.mrp ?? numberValue(item.mrp),
          price: Math.round(numberValue(item.price)),
        };
      }),
    };
  } catch {
    return cloneDefaultState();
  }
}

function numberValue(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function formatNumber(value) {
  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatInr(value, symbol = false) {
  return `${symbol ? "₹" : "INR "}${formatNumber(value)}`;
}

function formatDate(value) {
  if (!value) return "";
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return value;
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(year, month - 1, day));
}

function totals() {
  return state.items.reduce(
    (result, item) => {
      result.qty += numberValue(item.qty);
      result.mrp += numberValue(item.qty) * numberValue(item.mrp);
      result.sale += numberValue(item.qty) * numberValue(item.price);
      return result;
    },
    { qty: 0, mrp: 0, sale: 0 },
  );
}

function scheduleSave() {
  clearTimeout(saveTimer);
  elements.saveStatus.textContent = "Unsaved changes";
  saveTimer = setTimeout(saveDraft, 650);
}

function saveDraft() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  elements.saveStatus.textContent = "Draft saved";
}

function setText(selector, value) {
  const element = document.querySelector(selector);
  if (element) element.textContent = value;
}

function renderEditor() {
  elements.quoteNumber.value = state.quoteNumber;
  elements.quoteDate.value = state.quoteDate;
  elements.customer.value = state.customer;
  elements.priceNote.value = state.priceNote;
  elements.taxInclusive.checked = state.taxInclusive;

  elements.itemEditor.replaceChildren();
  state.items.forEach((item, index) => {
    const row = elements.itemTemplate.content.firstElementChild.cloneNode(true);
    const productSelect = row.querySelector(".item-product");
    const optionSelect = row.querySelector(".item-option");
    const priceInput = row.querySelector(".item-price");
    const customNameInput = row.querySelector(".item-custom-name");
    const customSizeInput = row.querySelector(".item-custom-size");
    const customSizeButton = row.querySelector(".item-custom-size-toggle");
    const selectedProduct = findCatalogProduct(item.catalogId);
    row.dataset.id = item.id;

    quotationCatalog.forEach((product) => productSelect.add(new Option(product.name, product.id)));
    productSelect.add(new Option("Custom item", ""));
    productSelect.value = selectedProduct?.id || "";

    if (selectedProduct) {
      selectedProduct.options.forEach((option) => optionSelect.add(new Option(`${option.size} · ${option.style} · ${option.thickness} inch`, option.id)));
      optionSelect.add(new Option("Custom size / type", ""));
      optionSelect.value = item.optionId;
      customSizeButton.hidden = false;
      customSizeButton.textContent = item.optionId ? "+ Use custom size" : "Choose catalogue size";
      if (!item.optionId) {
        customSizeInput.hidden = false;
        customSizeInput.value = item.customSize || "";
      }
    } else {
      row.querySelector(".item-field-custom-name").hidden = false;
      customNameInput.value = item.customName || item.name || "";
      optionSelect.hidden = true;
      optionSelect.disabled = true;
      customSizeInput.hidden = false;
      customSizeInput.value = item.customSize || "";
    }

    row.querySelector(".item-qty").value = item.qty;
    row.querySelector(".item-mrp").value = item.mrp;
    row.querySelector(".item-mrp").readOnly = Boolean(selectedProduct && item.optionId);
    priceInput.value = item.price;
    row.querySelector(".remove-item").disabled = state.items.length === 1;

    productSelect.addEventListener("change", () => {
      const current = state.items.find((candidate) => candidate.id === item.id);
      const product = findCatalogProduct(productSelect.value);
      if (!current) return;
      if (product) {
        applyCatalogOption(current, product, product.options[0]);
      } else {
        Object.assign(current, { catalogId: "", optionId: "", name: "", customName: "", customSize: "", mrp: 0 });
      }
      renderAll();
      elements.itemEditor.children[index]
        .querySelector(product ? ".item-product" : ".item-custom-name").focus();
      scheduleSave();
    });

    optionSelect.addEventListener("change", () => {
      const current = state.items.find((candidate) => candidate.id === item.id);
      const product = findCatalogProduct(current?.catalogId);
      const option = findCatalogOption(product, optionSelect.value);
      if (!current || !product) return;
      if (option) {
        applyCatalogOption(current, product, option);
      } else {
        applyCustomCatalogSize(current, product);
      }
      renderAll();
      elements.itemEditor.children[index]
        .querySelector(option ? ".item-option" : ".item-custom-size").focus();
      scheduleSave();
    });

    customSizeButton.addEventListener("click", () => {
      const current = state.items.find((candidate) => candidate.id === item.id);
      const product = findCatalogProduct(current?.catalogId);
      if (!current || !product) return;
      if (current.optionId) applyCustomCatalogSize(current, product);
      else applyCatalogOption(current, product, product.options[0]);
      renderAll();
      elements.itemEditor.children[index]
        .querySelector(current.optionId ? ".item-option" : ".item-custom-size").focus();
      scheduleSave();
    });

    row.addEventListener("input", (event) => {
      const target = event.target;
      const current = state.items.find((candidate) => candidate.id === item.id);
      if (!current) return;
      if (target.classList.contains("item-custom-name")) current.customName = target.value;
      if (target.classList.contains("item-custom-size")) current.customSize = target.value;
      if (target.classList.contains("item-qty")) current.qty = numberValue(target.value);
      if (target.classList.contains("item-mrp") && !current.optionId) current.mrp = numberValue(target.value);
      if (target === priceInput) current.price = Math.round(numberValue(target.value));
      renderPreview();
      scheduleSave();
    });

    priceInput.addEventListener("change", () => {
      priceInput.value = item.price;
    });

    row.querySelector(".remove-item").addEventListener("click", () => {
      if (state.items.length === 1) return;
      state.items = state.items.filter((candidate) => candidate.id !== item.id);
      renderAll();
      elements.itemEditor.children[Math.min(index, state.items.length - 1)]
        .querySelector(".item-product").focus();
      scheduleSave();
    });

    elements.itemEditor.append(row);
  });
}

function renderPreviewRows() {
  elements.previewItems.replaceChildren();
  state.items.forEach((item, index) => {
    const row = document.createElement("tr");
    const values = [
      String(index + 1),
      itemDisplayName(item),
      formatNumber(numberValue(item.qty)),
      formatInr(numberValue(item.mrp)),
      formatInr(numberValue(item.price)),
    ];
    values.forEach((value) => {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    });
    elements.previewItems.append(row);
  });
}

function renderPreview() {
  const current = totals();
  const savings = current.mrp - current.sale;
  const discount = current.mrp > 0 ? (savings / current.mrp) * 100 : 0;
  const qtyLabel = `${formatNumber(current.qty)} ${current.qty === 1 ? "Pc" : "Pcs"}`;
  const itemLabel = `${state.items.length} ${state.items.length === 1 ? "item" : "items"}`;

  renderPreviewRows();
  setText("#previewCustomer", state.customer.trim() || "Customer");
  setText("#previewPriceNote", state.priceNote.trim() || "Customer-specific sale prices shown below");
  setText("#previewNumber", state.quoteNumber.trim() || "Quotation");
  setText("#previewDate", formatDate(state.quoteDate));
  setText("#previewQty", qtyLabel);
  setText("#tableTotalQty", qtyLabel);
  setText("#tableTotalMrp", formatInr(current.mrp));
  setText("#tableTotalSale", formatInr(current.sale));
  setText("#summaryMrp", formatInr(current.mrp));
  setText("#summarySavings", formatInr(savings));
  setText("#summarySale", formatInr(current.sale));
  setText("#quotedTotalLabel", state.taxInclusive ? "TAX-INCLUSIVE TOTAL" : "QUOTED TOTAL");
  setText("#amountWords", `Rupees ${numberToWordsIndian(Math.round(current.sale))} Only`);
  setText("#discountText", `Overall saving against MRP: ${discount.toFixed(2)}%`);
  setText("#footerNumber", `Quotation ${state.quoteNumber.trim() || ""}`.trim());
  setText("#footerDate", `Issued ${formatDate(state.quoteDate)}`.trim());
  setText("#itemCountLabel", itemLabel);
  setText("#editorMrp", formatInr(current.mrp, true));
  setText("#editorSale", formatInr(current.sale, true));
  setText("#editorSavings", formatInr(savings, true));

  document.querySelector("#taxDeclarationRow").hidden = !state.taxInclusive;
  requestAnimationFrame(fitPreview);
}

function renderAll() {
  renderEditor();
  renderPreview();
}

function bindDetails() {
  const bindings = [
    [elements.quoteNumber, "quoteNumber"],
    [elements.quoteDate, "quoteDate"],
    [elements.customer, "customer"],
    [elements.priceNote, "priceNote"],
  ];
  bindings.forEach(([element, key]) => {
    element.addEventListener("input", () => {
      state[key] = element.value;
      renderPreview();
      scheduleSave();
    });
  });

  elements.taxInclusive.addEventListener("change", () => {
    state.taxInclusive = elements.taxInclusive.checked;
    renderPreview();
    scheduleSave();
  });
}

function setMobileView(view) {
  document.body.dataset.mobileView = view;
  elements.mobileViewButtons.forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.mobileView === view));
  });
  window.scrollTo({ top: 0 });
  requestAnimationFrame(fitPreview);
}

function fitPreview() {
  const availableWidth = elements.previewScroll.clientWidth;
  if (!availableWidth) return;
  const paperWidth = elements.quotationPaper.offsetWidth;
  const needsScaling = availableWidth < paperWidth;
  const fullSize = needsScaling && previewFullSize;
  const scale = fullSize ? 1 : Math.min(1, availableWidth / paperWidth);

  elements.quotationPaper.style.transform = `scale(${scale})`;
  elements.previewStage.style.width = `${paperWidth * scale}px`;
  elements.previewStage.style.height = `${elements.quotationPaper.offsetHeight * scale}px`;
  elements.previewScroll.tabIndex = fullSize ? 0 : -1;
  if (!fullSize) elements.previewScroll.scrollLeft = 0;
  elements.previewZoomButton.hidden = !needsScaling;
  elements.previewZoomButton.textContent = fullSize ? "Fit screen" : "Full size";
}

elements.mobileViewButtons.forEach((button) => {
  button.addEventListener("click", () => setMobileView(button.dataset.mobileView));
});

elements.previewZoomButton.addEventListener("click", () => {
  previewFullSize = !previewFullSize;
  fitPreview();
});

new ResizeObserver(fitPreview).observe(elements.previewShell);

document.addEventListener("wheel", (event) => {
  if (event.target === document.activeElement && event.target.matches('input[type="number"]')) {
    event.preventDefault();
  }
}, { passive: false });

document.querySelector("#addItemButton").addEventListener("click", () => {
  state.items.push(makeCatalogItem());
  renderAll();
  scheduleSave();
  elements.itemEditor.lastElementChild?.querySelector(".item-product")?.focus();
});

document.querySelector("#saveButton").addEventListener("click", saveDraft);

function prepareQuotationPrint() {
  if (document.body.classList.contains("is-locked") || document.body.dataset.appView === "order") return;

  document.querySelector(".quotation-print-copy")?.remove();
  const paper = elements.quotationPaper.cloneNode(true);
  paper.classList.add("quotation-print-copy");
  paper.removeAttribute("id");
  paper.querySelectorAll("[id]").forEach((element) => element.removeAttribute("id"));

  const table = paper.querySelector(".quotation-table");
  const itemRows = Array.from(table.tBodies[0].rows);

  // Keep the last few items with the totals and sign-off on the final page.
  const lastRows = table.createTBody();
  lastRows.className = "quotation-print-tail";
  lastRows.append(...itemRows.slice(-5), table.tFoot.rows[0]);
  table.tFoot.remove();

  const closingRow = lastRows.insertRow();
  closingRow.className = "quotation-print-closing";
  const closingCell = closingRow.insertCell();
  closingCell.colSpan = table.tHead.rows[0].cells.length;
  for (const selector of [".total-band", ".quotation-notes", ".signature-block", ".quotation-footer"]) {
    closingCell.append(paper.querySelector(selector));
  }

  document.body.append(paper);
}

window.addEventListener("beforeprint", prepareQuotationPrint);
window.addEventListener("afterprint", () => document.querySelector(".quotation-print-copy")?.remove());
document.querySelector("#printButton").addEventListener("click", () => window.print());
document.querySelector("#resetButton").addEventListener("click", () => {
  if (!window.confirm("Reset the quotation to the Sleepcare catalogue template?")) return;
  state = cloneDefaultState();
  localStorage.removeItem(STORAGE_KEY);
  renderAll();
  saveDraft();
});

function numberToWordsIndian(value) {
  if (!Number.isFinite(value) || value <= 0) return "Zero";
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  const belowHundred = (number) => {
    if (number < 20) return ones[number];
    return `${tens[Math.floor(number / 10)]}${number % 10 ? ` ${ones[number % 10]}` : ""}`;
  };

  const belowThousand = (number) => {
    if (number < 100) return belowHundred(number);
    return `${ones[Math.floor(number / 100)]} Hundred${number % 100 ? ` ${belowHundred(number % 100)}` : ""}`;
  };

  let number = Math.floor(value);
  const parts = [];
  const crore = Math.floor(number / 10000000);
  if (crore) {
    parts.push(`${belowThousand(crore)} Crore`);
    number %= 10000000;
  }
  const lakh = Math.floor(number / 100000);
  if (lakh) {
    parts.push(`${belowHundred(lakh)} Lakh`);
    number %= 100000;
  }
  const thousand = Math.floor(number / 1000);
  if (thousand) {
    parts.push(`${belowHundred(thousand)} Thousand`);
    number %= 1000;
  }
  if (number) parts.push(belowThousand(number));
  return parts.join(" ");
}

bindDetails();
renderAll();
