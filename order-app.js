(function initialiseOrderBuilder() {
  "use strict";

  const Core = window.BarzaOrderCore;
  if (!Core) return;

  const WORKSPACE_KEY = "barza-order-workspace-v1";
  const TOKEN_KEY = "barza-order-session-v1";
  const DIRTY_KEY = "barza-order-dirty-v1";
  localStorage.removeItem("barza-order-shared-code-v1");
  const API_URL = String(window.BARZA_ORDER_API_URL || "").replace(/\/$/, "");
  const basePriceFormat = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    trailingZeroDisplay: "stripIfInteger",
  });
  let workspace = loadWorkspace();
  let dirty = localStorage.getItem(DIRTY_KEY) === "true";
  let syncTimer;
  let syncInProgress = false;
  let localEditVersion = 0;
  let conflict = null;
  let editingCatalogId = null;
  let draftToReset = null;
  const collapsedSizes = new WeakSet();
  const expandedModelSpecs = new WeakSet();
  let positionOpenModelList;

  const el = {
    appTitle: document.querySelector("#appTitle"),
    appButtons: document.querySelectorAll("[data-app-view]"),
    quotationActions: document.querySelector("#quotationHeaderActions"),
    quotationMobileSwitch: document.querySelector("#quotationMobileSwitch"),
    quotationWorkspace: document.querySelector("#quotationWorkspace"),
    orderWorkspace: document.querySelector("#orderWorkspace"),
    greeting: document.querySelector("#orderGreeting"),
    intro: document.querySelector("#orderIntro"),
    orderName: document.querySelector("#orderName"),
    pieceCount: document.querySelector("#orderPieceCount"),
    models: document.querySelector("#orderModels"),
    modelsEmpty: document.querySelector("#orderModelsEmpty"),
    modelTemplate: document.querySelector("#orderModelTemplate"),
    sizeTemplate: document.querySelector("#sizeRowTemplate"),
    nextSizeTemplate: document.querySelector("#nextSizeTemplate"),
    catalogTemplate: document.querySelector("#catalogRowTemplate"),
    message: document.querySelector("#orderMessage"),
    syncStatus: document.querySelector("#syncStatus"),
    pinGate: document.querySelector("#pinGate"),
    pinForm: document.querySelector("#pinForm"),
    pinInput: document.querySelector("#pinInput"),
    pinSubmit: document.querySelector("#pinSubmit"),
    pinError: document.querySelector("#pinError"),
    conflictPanel: document.querySelector("#conflictPanel"),
    catalogEditor: document.querySelector("#catalogEditor"),
    savedOrders: document.querySelector("#savedOrders"),
    savedOrdersEmpty: document.querySelector("#savedOrdersEmpty"),
    savedOrderCount: document.querySelector("#savedOrderCount"),
    newOrderDialog: document.querySelector("#newOrderDialog"),
    newOrderError: document.querySelector("#newOrderError"),
  };

  function validWorkspace(value) {
    return value && Array.isArray(value.catalog) && value.draft && Array.isArray(value.draft.models) && Array.isArray(value.orders);
  }

  function loadWorkspace() {
    try {
      const saved = JSON.parse(localStorage.getItem(WORKSPACE_KEY));
      if (validWorkspace(saved)) return saved;
    } catch {
      // A corrupt local draft falls back to the safe defaults below.
    }
    return Core.createWorkspace();
  }

  function saveLocal(nextWorkspace = workspace, nextDirty = dirty) {
    localStorage.setItem(DIRTY_KEY, String(nextDirty));
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify(nextWorkspace));
  }

  function setStatus(message, kind = "") {
    el.syncStatus.textContent = message;
    el.syncStatus.dataset.kind = kind;
  }

  function sessionToken() {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  }

  function lockApp(message = "") {
    if (el.newOrderDialog.open) el.newOrderDialog.close();
    sessionStorage.removeItem(TOKEN_KEY);
    document.body.classList.add("is-locked");
    el.pinGate.hidden = false;
    el.pinInput.value = "";
    el.pinError.textContent = message;
    el.pinSubmit.disabled = false;
    el.pinSubmit.textContent = "Open workspace";
    requestAnimationFrame(() => el.pinInput.focus());
  }

  function unlockApp() {
    document.body.classList.remove("is-locked");
    el.pinGate.hidden = true;
  }

  function setView(view) {
    const order = view === "order";
    el.quotationWorkspace.hidden = order;
    el.quotationActions.hidden = order;
    el.quotationMobileSwitch.hidden = order;
    el.orderWorkspace.hidden = !order;
    el.appTitle.textContent = order ? "Order Request Builder" : "Quotation Builder";
    document.body.dataset.appView = view;
    el.appButtons.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.appView === view)));
    window.scrollTo(0, 0);
  }

  let activeOrderFrame = "draft";

  function updateOrderFrames() {
    el.orderWorkspace.dataset.activeOrderFrame = activeOrderFrame;
    el.orderWorkspace.querySelectorAll("[data-order-frame]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.orderFrame === activeOrderFrame));
    });
    el.orderWorkspace.querySelectorAll("[data-order-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.orderPanel !== activeOrderFrame;
    });
  }

  function setOrderFrame(frame, moveFocus = false) {
    activeOrderFrame = frame;
    updateOrderFrames();
    if (moveFocus) {
      const heading = el.orderWorkspace.querySelector(`[data-order-panel="${activeOrderFrame}"] h2`);
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    window.scrollTo(0, 0);
  }

  function renderMessage() {
    const total = Core.totalPieces(workspace.draft);
    el.pieceCount.textContent = `${total} ${total === 1 ? "Pc" : "Pcs"}`;
    el.message.value = Core.formatMessage(workspace.draft);
  }

  function scheduleChange(nextWorkspace = workspace) {
    nextWorkspace.draft.updatedAt = new Date().toISOString();
    saveLocal(nextWorkspace, true);
    workspace = nextWorkspace;
    localEditVersion += 1;
    dirty = true;
    renderMessage();
    if (!sessionToken()) {
      setStatus("Saved on this device", "local");
      return;
    }
    if (!API_URL) {
      setStatus("Saved on this device · shared backend not configured", "warning");
      return;
    }
    setStatus("Saved on this device · syncing…", "working");
    clearTimeout(syncTimer);
    syncTimer = setTimeout(pushRemote, 700);
  }

  function bindBasePriceFields(container, model, onChange) {
    const price = container.querySelector(".base-price");
    const hint = container.querySelector(".base-price-hint");
    function updateHint() {
      const namedThickness = Core.expectedThickness(model.name);
      if (namedThickness === null) {
        hint.textContent = "Include the thickness in the model name, e.g. 5 in.";
      } else if (model.basePrice && Core.basePriceThickness(model) === null) {
        hint.textContent = `Re-enter the base price for the ${namedThickness} in model.`;
      } else {
        hint.textContent = "";
      }
      hint.hidden = !hint.textContent;
    }
    price.value = model.basePrice ?? "";
    updateHint();
    price.addEventListener("input", () => {
      model.basePrice = price.value;
      model.baseThickness = Core.expectedThickness(model.name);
      updateHint();
      onChange();
    });
    return updateHint;
  }

  function updateSizeSummary(row, model, size) {
    const warning = row.querySelector(".size-warning");
    warning.textContent = Core.thicknessWarning(model.name, size.thickness);
    warning.hidden = !warning.textContent;
    row.querySelector(".size-price-value").textContent = Core.sizePriceLabel(model, size) || "—";
  }

  function renderSize(model, size, container) {
    const row = el.sizeTemplate.content.firstElementChild.cloneNode(true);
    row.dataset.id = size.id;
    const fields = {
      length: row.querySelector(".size-length"),
      width: row.querySelector(".size-width"),
      thickness: row.querySelector(".size-thickness"),
      qty: row.querySelector(".size-qty"),
      colour: row.querySelector(".size-colour"),
      note: row.querySelector(".size-note"),
    };
    const catalogDepth = model.catalogId ? Core.expectedThickness(model.name) : null;
    if (catalogDepth && (size.thickness === "" || size.thickness == null)) size.thickness = catalogDepth;
    const usesCatalogDepth = catalogDepth !== null && Number(size.thickness) === catalogDepth;
    fields.thickness.closest("label").hidden = usesCatalogDepth;
    row.classList.toggle("uses-catalog-depth", usesCatalogDepth);
    Object.entries(fields).forEach(([key, input]) => {
      input.value = size[key];
      input.addEventListener("input", () => {
        size[key] = input.value;
        updateSizeSummary(row, model, size);
        scheduleChange();
      });
    });
    row.querySelector(".remove-size").addEventListener("click", () => {
      model.sizes = model.sizes.filter((candidate) => candidate.id !== size.id);
      renderModels();
      scheduleChange();
    });
    updateSizeSummary(row, model, size);
    container.append(row);
    return row;
  }

  function modelSearch(placeholder, model, choose, previousSize) {
    const heading = placeholder.closest(".model-card-heading");
    const picker = document.createElement("input");
    picker.type = "text";
    picker.className = "model-picker";
    picker.autocomplete = "off";
    picker.enterKeyHint = "next";
    picker.setAttribute("role", "combobox");
    picker.setAttribute("aria-autocomplete", "list");
    const list = document.createElement("div");
    list.className = "model-options";
    list.id = Core.makeId("model-options");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Available mattress models");
    picker.setAttribute("aria-controls", list.id);
    placeholder.replaceWith(picker);
    heading.append(list);

    let matches = [];
    let active = -1;
    const selectedName = () => model.name || "Custom / unsaved model";
    function positionList() {
      if (!picker.isConnected) {
        if (positionOpenModelList === positionList) positionOpenModelList = undefined;
        return;
      }
      const input = picker.getBoundingClientRect();
      const cardHeader = heading.getBoundingClientRect();
      const draft = heading.closest(".order-draft-entries").getBoundingClientRect();
      const viewportTop = window.visualViewport?.offsetTop ?? 0;
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      const viewportBottom = viewportTop + viewportHeight;
      const side = window.matchMedia("(min-width: 801px)").matches;
      const width = side ? Math.min(320, cardHeader.width * 0.36) : cardHeader.width;
      const below = viewportBottom - input.bottom - 12;
      const above = input.top - viewportTop - 12;
      const placeAbove = !side && below < 140 && above > below;
      const height = Math.min(248, side ? viewportHeight - 16 : Math.max(0, placeAbove ? above : below));

      list.style.width = `${width}px`;
      list.style.left = `${side ? cardHeader.right - width : cardHeader.left}px`;
      list.style.maxHeight = `${height}px`;
      const top = side
        ? Math.max(viewportTop + 8, Math.min(input.top, viewportBottom - list.offsetHeight - 8))
        : placeAbove ? input.top - list.offsetHeight - 6 : input.bottom + 6;
      list.style.top = `${top}px`;
      list.style.visibility = input.bottom <= Math.max(draft.top, viewportTop)
        || input.top >= Math.min(draft.bottom, viewportBottom) ? "hidden" : "";
    }
    function close() {
      list.hidden = true;
      if (positionOpenModelList === positionList) positionOpenModelList = undefined;
      picker.value = selectedName();
      picker.setAttribute("aria-expanded", "false");
      picker.removeAttribute("aria-activedescendant");
    }
    function highlight(index, scroll = false) {
      active = index;
      list.querySelectorAll('[role="option"]').forEach((option, i) => {
        option.setAttribute("aria-selected", String(i === active));
      });
      const option = list.children[active];
      if (option) {
        picker.setAttribute("aria-activedescendant", option.id);
        if (scroll) {
          const bounds = list.getBoundingClientRect();
          const row = option.getBoundingClientRect();
          if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
          if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
        }
      } else {
        picker.removeAttribute("aria-activedescendant");
      }
    }
    function search(preferCurrent = false) {
      const query = picker.value.trim().toLowerCase().replace(/\s+/g, " ");
      const options = [...workspace.catalog, { id: "", name: "Custom / unsaved model" }];
      matches = options.filter((option) => {
        const name = (option.name || "Unnamed model").toLowerCase().replace(/\s+/g, " ");
        return name.startsWith(query) || name.includes(` ${query}`);
      });
      list.replaceChildren();
      matches.forEach((option, i) => {
        const row = document.createElement("div");
        row.id = `${list.id}-${i}`;
        row.setAttribute("role", "option");
        row.textContent = option.name || "Unnamed model";
        row.addEventListener("mousedown", (event) => event.preventDefault());
        row.addEventListener("click", () => select(option));
        list.append(row);
      });
      if (!matches.length) {
        const empty = document.createElement("div");
        empty.className = "model-options-empty";
        empty.setAttribute("role", "status");
        empty.textContent = "No matching models";
        list.append(empty);
      }
      list.hidden = false;
      positionOpenModelList = positionList;
      positionList();
      picker.setAttribute("aria-expanded", "true");
      const current = preferCurrent ? matches.findIndex((option) => option.id === model.catalogId) : -1;
      highlight(matches.length ? Math.max(0, current) : -1, preferCurrent && current > 0);
    }
    function open() {
      picker.placeholder = selectedName();
      picker.value = "";
      search(true);
    }
    function select(option) {
      close();
      choose(option);
    }
    close();
    picker.addEventListener("focus", open);
    picker.addEventListener("click", () => { if (list.hidden) open(); });
    picker.addEventListener("blur", close);
    picker.addEventListener("input", () => search());
    picker.addEventListener("keydown", (event) => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const { key } = event;
      if (event.shiftKey ? key !== "ArrowUp" : !["ArrowUp", "ArrowDown", "Enter", "Escape", "Backspace"].includes(key)) return;
      if (key === "Backspace") {
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey || key === "Escape") {
        close();
        if (event.shiftKey) previousSize();
      } else if (key === "Enter") {
        if (list.hidden) open();
        if (!event.repeat && matches[active]) select(matches[active]);
      } else if (list.hidden) {
        open();
      } else if (matches.length && !(event.repeat && arrowReachedModel)) {
        if (!event.repeat) arrowReachedModel = false;
        highlight(Math.max(0, Math.min(matches.length - 1, active + (key === "ArrowDown" ? 1 : -1))), true);
      }
    });
    return picker;
  }

  window.addEventListener("scroll", (event) => {
    if (!event.target.classList?.contains("model-options")) positionOpenModelList?.();
  }, true);
  window.addEventListener("resize", () => positionOpenModelList?.());
  window.visualViewport?.addEventListener("resize", () => positionOpenModelList?.());
  window.visualViewport?.addEventListener("scroll", () => positionOpenModelList?.());

  function renderModels() {
    const cards = document.createDocumentFragment();
    for (const model of workspace.draft.models) {
      const card = el.modelTemplate.content.firstElementChild.cloneNode(true);
      card.dataset.id = model.id;
      const name = card.querySelector(".order-model-name");
      const description = card.querySelector(".order-model-description");
      const specs = card.querySelector(".order-model-specs");
      const specsToggle = card.querySelector(".model-specs-toggle");
      const basePriceSummary = card.querySelector(".model-base-price-summary strong");
      function updateBasePriceSummary() {
        const price = ["string", "number"].includes(typeof model.basePrice) ? Number(model.basePrice) : NaN;
        basePriceSummary.textContent = Number.isFinite(price) && price > 0 ? basePriceFormat.format(price) : "—";
      }
      updateBasePriceSummary();
      specs.id = Core.makeId("model-specs");
      specsToggle.setAttribute("aria-controls", specs.id);
      function showSpecs(expanded) {
        specs.hidden = !expanded;
        specsToggle.setAttribute("aria-expanded", String(expanded));
        if (expanded) expandedModelSpecs.add(model);
        else expandedModelSpecs.delete(model);
      }
      showSpecs(expandedModelSpecs.has(model));
      specsToggle.addEventListener("click", () => showSpecs(specs.hidden));
      specs.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || event.isComposing) return;
        event.preventDefault();
        showSpecs(false);
        specsToggle.focus();
      });
      const sizes = card.querySelector(".size-rows");
      let sizeToggle = card.querySelector(".size-toggle");
      // Older cached pages have a size pager in this position.
      if (!sizeToggle) {
        sizeToggle = document.createElement("button");
        sizeToggle.type = "button";
        sizeToggle.className = "size-toggle";
        card.querySelector(".size-pager")?.remove();
        card.querySelector(".size-heading").prepend(sizeToggle);
      }
      sizes.id = Core.makeId("size-list");
      sizeToggle.setAttribute("aria-controls", sizes.id);
      function showSizes(expanded) {
        sizes.hidden = !expanded;
        sizeToggle.setAttribute("aria-expanded", String(expanded));
        sizeToggle.textContent = `Sizes (${model.sizes.length})`;
      }
      showSizes(!collapsedSizes.has(model));
      sizeToggle.addEventListener("click", () => {
        if (sizes.hidden) collapsedSizes.delete(model);
        else collapsedSizes.add(model);
        showSizes(sizes.hidden);
      });
      card.querySelector(".order-model-name-field").hidden = workspace.catalog.some((option) => option.id === model.catalogId);
      name.value = model.name;
      description.value = model.description;
      function updateSizeSummaries() {
        [...sizes.children].forEach((row, index) => updateSizeSummary(row, model, model.sizes[index]));
      }
      const updatePriceHint = bindBasePriceFields(card, model, () => {
        updateBasePriceSummary();
        updateSizeSummaries();
        scheduleChange();
      });

      const picker = modelSearch(card.querySelector(".model-picker"), model, (selected) => {
        const changed = model.catalogId !== selected.id;
        const previousDepth = model.catalogId ? Core.expectedThickness(model.name) : null;
        model.catalogId = selected.id;
        if (changed) {
          model.basePrice = selected.basePrice ?? "";
          model.baseThickness = selected.baseThickness;
        }
        if (changed && selected.id) {
          model.name = selected.name;
          model.description = selected.description;
          model.referencePrice = selected.referencePrice;
          const depth = Core.expectedThickness(model.name);
          if (depth && previousDepth) {
            for (const size of model.sizes) {
              if (Number(size.thickness) === previousDepth) size.thickness = depth;
            }
          }
        }
        let updated = card;
        if (changed) {
          collapsedSizes.delete(model);
          renderModels();
          scheduleChange();
          updated = [...el.models.children].find((entry) => entry.dataset.id === model.id);
        } else if (sizes.hidden) {
          sizeToggle.click();
        }
        const target = selected.id
          ? updated?.querySelector(".size-length") || updated?.querySelector(".add-size-button")
          : updated?.querySelector(".order-model-name");
        target?.focus();
      }, () => {
        const previous = card.previousElementSibling;
        if (!previous) return;
        if (previous.querySelector(".size-rows").hidden) previous.querySelector(".size-toggle").click();
        (previous.querySelector(".size-row:last-child .size-length") || previous.querySelector(".model-picker")).focus();
      });
      [
        [name, "name"],
        [description, "description"],
      ].forEach(([input, key]) => input.addEventListener("input", () => {
        model[key] = input.value;
        if (key === "name") {
          model.catalogId = "";
          picker.value = model.name || "Custom / unsaved model";
          updatePriceHint();
          updateSizeSummaries();
        }
        scheduleChange();
      }));
      card.querySelector(".remove-order-model").addEventListener("click", () => {
        workspace.draft.models = workspace.draft.models.filter((candidate) => candidate.id !== model.id);
        renderModels();
        scheduleChange();
        if (!workspace.draft.models.length) focusAddOrderModel();
      });
      function addSize(length = "") {
        card.querySelector(".next-size-prompt")?.remove();
        const expected = Core.expectedThickness(model.name);
        const size = Core.createSize({ length, thickness: expected || "" });
        model.sizes.push(size);
        collapsedSizes.delete(model);
        showSizes(true);
        const row = renderSize(model, size, sizes);
        scheduleChange();
        row.querySelector(length ? ".size-width" : ".size-length").focus();
      }
      card.querySelector(".add-size-button").addEventListener("click", () => {
        const pendingLength = card.querySelector(".next-size-length");
        if (pendingLength && !pendingLength.reportValidity()) {
          pendingLength.focus();
          return;
        }
        addSize(pendingLength?.value);
      });

      card.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const field = event.target;
        if (!field.matches(".size-note") || field.closest(".size-row").nextElementSibling) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;

        const existing = card.querySelector(".next-size-length");
        if (existing) {
          existing.focus();
          return;
        }
        const prompt = el.nextSizeTemplate.content.firstElementChild.cloneNode(true);
        const length = prompt.querySelector(".next-size-length");
        const hint = prompt.querySelector(".next-size-help");
        hint.id = `${sizes.id}-next-hint`;
        length.setAttribute("aria-describedby", hint.id);
        sizes.after(prompt);
        length.focus();
        length.addEventListener("keydown", (keyEvent) => {
          if (keyEvent.isComposing || !["Enter", "Escape"].includes(keyEvent.key)) return;
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          if (keyEvent.key === "Escape") {
            prompt.remove();
            field.focus();
            return;
          }
          if (keyEvent.repeat || !length.reportValidity()) return;
          const value = length.value;
          prompt.remove();
          if (value) {
            addSize(value);
          } else {
            const nextPicker = card.nextElementSibling?.querySelector(".model-picker");
            (nextPicker || document.querySelector("#addOrderModelButton")).focus();
          }
        });
      });
      model.sizes.forEach((size) => renderSize(model, size, sizes));
      cards.append(card);
    }
    el.models.replaceChildren(cards);
    el.modelsEmpty.hidden = workspace.draft.models.length > 0;
    document.querySelector("#orderModelPager")?.remove();
    renderMessage();
  }

  function renderCatalog() {
    el.catalogEditor.replaceChildren();
    const rows = document.querySelector("#orderCatalogRows");
    rows.replaceChildren();
    document.querySelector("#orderCatalogTable").hidden = !workspace.catalog.length;
    document.querySelector("#orderCatalogEmpty").hidden = workspace.catalog.length > 0;
    const priceTemplate = el.catalogTemplate.content.querySelector(".base-price");
    const hintTemplate = el.catalogTemplate.content.querySelector(".base-price-hint");
    for (const model of workspace.catalog) {
      const row = rows.insertRow();
      const edit = document.createElement("button");
      edit.type = "button";
      edit.dataset.catalogId = model.id;
      edit.textContent = model.name || "Unnamed model";
      edit.addEventListener("click", () => {
        editingCatalogId = model.id;
        renderCatalog();
        el.catalogEditor.querySelector(".catalog-name").focus();
      });
      row.insertCell().append(edit);
      const price = priceTemplate.cloneNode();
      price.setAttribute("aria-label", `72 × 36 base price (₹) for ${edit.textContent}`);
      const priceField = document.createElement("div");
      priceField.className = "field";
      priceField.append(price, hintTemplate.cloneNode());
      row.insertCell().append(priceField);
      bindBasePriceFields(priceField, model, scheduleChange);
    }

    const model = workspace.catalog.find((entry) => entry.id === editingCatalogId);
    document.querySelector("#orderCatalogList").hidden = Boolean(model);
    document.querySelector("#orderCatalogDetail").hidden = !model;
    if (!model) return;

    const editor = el.catalogTemplate.content.firstElementChild.cloneNode(true);
    const title = editor.querySelector(".catalog-row-title");
    title.textContent = model.name || "Unnamed model";
    const updatePriceHint = bindBasePriceFields(editor, model, scheduleChange);
    for (const [selector, key] of [
      [".catalog-name", "name"],
      [".catalog-description", "description"],
    ]) {
      const input = editor.querySelector(selector);
      input.value = model[key] || "";
      input.addEventListener("input", () => {
        model[key] = input.value;
        if (key === "name") {
          title.textContent = input.value || "Unnamed model";
          updatePriceHint();
          renderModels();
        }
        scheduleChange();
      });
    }
    editor.querySelector(".remove-catalog-model").addEventListener("click", () => {
      if (!window.confirm(`Delete ${model.name || "this model"} from the saved catalog? Existing orders keep their copy.`)) return;
      workspace.catalog = workspace.catalog.filter((entry) => entry.id !== model.id);
      editingCatalogId = null;
      renderCatalog();
      renderModels();
      scheduleChange();
      document.querySelector("#addCatalogModelButton").focus();
    });
    el.catalogEditor.append(editor);
  }

  function orderTitle(order) {
    return order.name || `Order ${new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" }).format(new Date(order.savedAt))}`;
  }

  function savedOrderFromDraft() {
    const now = new Date().toISOString();
    return {
      id: Core.makeId("order"),
      name: (workspace.draft.name || "").trim(),
      savedAt: now,
      draft: Core.clone({ ...workspace.draft, updatedAt: now }),
    };
  }

  function focusAddOrderModel() {
    const firstModelButton = document.querySelector("#addFirstOrderModelButton");
    (firstModelButton?.getClientRects().length ? firstModelButton : document.querySelector("#addOrderModelButton")).focus();
  }

  function startNewOrder(saveCopy = false) {
    try {
      scheduleChange({
        ...workspace,
        draft: Core.createDraft(),
        orders: saveCopy ? [...workspace.orders, savedOrderFromDraft()] : workspace.orders,
      });
    } catch {
      const message = "The new order could not be saved on this device. Your current draft is still open.";
      if (el.newOrderDialog.open) {
        el.newOrderError.textContent = message;
        el.newOrderError.hidden = false;
      } else {
        setStatus(message, "error");
      }
      return;
    }

    if (el.newOrderDialog.open) el.newOrderDialog.close();
    renderAll();
    focusAddOrderModel();
  }

  function renderSavedOrders() {
    el.savedOrders.replaceChildren();
    el.savedOrdersEmpty.hidden = workspace.orders.length > 0;
    el.savedOrderCount.textContent = `${workspace.orders.length} saved`;
    [...workspace.orders].sort((a, b) => b.savedAt.localeCompare(a.savedAt)).forEach((order) => {
      const row = document.createElement("li");
      row.className = "saved-order-row";
      const info = document.createElement("div");
      const title = document.createElement("strong");
      const meta = document.createElement("span");
      title.textContent = orderTitle(order);
      meta.textContent = `${Core.totalPieces(order.draft)} Pcs · ${new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" }).format(new Date(order.savedAt))}`;
      info.append(title, meta);
      const actions = document.createElement("div");
      const load = document.createElement("button");
      const remove = document.createElement("button");
      load.className = "button button-add";
      load.type = "button";
      load.textContent = "Load copy";
      remove.className = "button button-danger-quiet";
      remove.type = "button";
      remove.textContent = "Delete";
      load.addEventListener("click", () => {
        workspace.draft = Core.clone(order.draft);
        workspace.draft.name = `${orderTitle(order)} copy`;
        workspace.draft.updatedAt = new Date().toISOString();
        renderAll();
        scheduleChange();
        setOrderFrame("draft", true);
      });
      remove.addEventListener("click", () => {
        if (!window.confirm(`Delete the saved order “${orderTitle(order)}”?`)) return;
        workspace.orders = workspace.orders.filter((candidate) => candidate.id !== order.id);
        renderSavedOrders();
        scheduleChange();
      });
      actions.append(load, remove);
      row.append(info, actions);
      el.savedOrders.append(row);
    });
  }

  function renderAll() {
    el.greeting.value = workspace.draft.greeting || "";
    el.intro.value = workspace.draft.intro || "";
    el.orderName.value = workspace.draft.name || "";
    renderModels();
    renderCatalog();
    renderSavedOrders();
    el.conflictPanel.hidden = !conflict;
  }

  function authHeaders() {
    return { Authorization: `Bearer ${sessionToken()}`, "Content-Type": "application/json" };
  }

  async function unlockWithPin(pin) {
    if (!API_URL) {
      el.pinError.textContent = "The shared service is not configured.";
      return;
    }
    el.pinSubmit.disabled = true;
    el.pinSubmit.textContent = "Checking…";
    el.pinError.textContent = "";
    try {
      const response = await fetch(`${API_URL}/api/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin }),
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 429) {
        el.pinError.textContent = "Too many attempts. Try again in 15 minutes.";
        return;
      }
      if (!response.ok || !result.token) {
        el.pinError.textContent = "That PIN is incorrect.";
        el.pinInput.select();
        return;
      }
      sessionStorage.setItem(TOKEN_KEY, result.token);
      unlockApp();
      await pullRemote();
    } catch {
      el.pinError.textContent = "Unable to connect. Check your internet and try again.";
    } finally {
      el.pinSubmit.disabled = false;
      el.pinSubmit.textContent = "Open workspace";
    }
  }

  async function pullRemote() {
    if (!API_URL) {
      setStatus("Saved on this device · add the Worker URL in config.js to share", "warning");
      return;
    }
    setStatus("Loading shared workspace…", "working");
    try {
      const response = await fetch(`${API_URL}/api/workspace`, { headers: authHeaders() });
      if (response.status === 401) {
        lockApp("Your session expired. Enter the PIN again.");
        return;
      }
      if (!response.ok) throw new Error("Shared workspace could not be loaded");
      const remote = await response.json();
      if (!remote.workspace) {
        await pushRemote();
        return;
      }
      if (dirty) {
        if (Number(remote.revision) !== Number(workspace.revision)) {
          conflict = remote;
          el.conflictPanel.hidden = false;
          setStatus("Choose which version to keep", "warning");
          return;
        }
        await pushRemote();
        return;
      }
      workspace = { ...remote.workspace, revision: remote.revision };
      dirty = false;
      conflict = null;
      saveLocal();
    } catch {
      setStatus("Offline · changes remain saved on this device", "warning");
      return;
    }
    try {
      renderAll();
      setStatus("Shared workspace is up to date", "success");
    } catch (error) {
      console.error("Shared workspace loaded but could not be displayed", error);
      setStatus("Shared data loaded · refresh to reopen the editor", "error");
    }
  }

  async function pushRemote() {
    if (!sessionToken() || !API_URL || conflict || syncInProgress) return;
    syncInProgress = true;
    const sentVersion = localEditVersion;
    try {
      const payload = {
        revision: Number(workspace.revision) || 0,
        workspace: { catalog: workspace.catalog, draft: workspace.draft, orders: workspace.orders },
      };
      const response = await fetch(`${API_URL}/api/workspace`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      if (response.status === 401) {
        lockApp("Your session expired. Enter the PIN again.");
        return;
      }
      if (response.status === 409) {
        conflict = await response.json();
        el.conflictPanel.hidden = false;
        setStatus("A newer shared version needs your choice", "warning");
        return;
      }
      if (!response.ok) throw new Error("Sync failed");
      const saved = await response.json();
      workspace.revision = saved.revision;
      dirty = sentVersion !== localEditVersion;
      saveLocal();
      if (dirty) {
        clearTimeout(syncTimer);
        syncTimer = setTimeout(pushRemote, 700);
      } else {
        setStatus("Saved to shared workspace", "success");
      }
    } catch {
      setStatus("Offline · changes remain saved on this device", "warning");
    } finally {
      syncInProgress = false;
    }
  }

  function canUseDraft() {
    const errors = Core.validateDraft(workspace.draft);
    if (!errors.length) return true;
    const modelIndex = workspace.draft.models.findIndex((model) => Core.validateDraft({ models: [model] }).length);
    let sizeIndex = -1;
    if (modelIndex >= 0) {
      const model = workspace.draft.models[modelIndex];
      sizeIndex = model.sizes.findIndex((size) => Core.validateDraft({ models: [{ ...model, sizes: [size] }] }).length);
      collapsedSizes.delete(model);
      renderModels();
    }
    setStatus(errors[0], "error");
    setOrderFrame("draft", true);
    const card = el.models.children[modelIndex];
    if (sizeIndex >= 0) card?.querySelectorAll(".size-length")[sizeIndex]?.focus();
    else card?.querySelector(".model-picker")?.focus();
    return false;
  }

  async function copyMessage(button) {
    if (!canUseDraft()) return;
    const original = button.textContent;
    try {
      await navigator.clipboard.writeText(el.message.value);
      button.textContent = "Copied";
      setStatus("Order message copied", "success");
    } catch {
      setOrderFrame("message");
      el.message.focus();
      el.message.select();
      setStatus("Text selected · choose Copy on your device", "warning");
    }
    setTimeout(() => { button.textContent = original; }, 1400);
  }

  el.appButtons.forEach((button) => button.addEventListener("click", () => setView(button.dataset.appView)));
  el.orderWorkspace.querySelectorAll("[data-order-frame]").forEach((button) => {
    button.addEventListener("click", () => setOrderFrame(button.dataset.orderFrame));
  });
  [
    [el.greeting, "greeting"],
    [el.intro, "intro"],
    [el.orderName, "name"],
  ].forEach(([input, key]) => input.addEventListener("input", () => {
    workspace.draft[key] = input.value;
    scheduleChange();
  }));

  const draftPanel = document.querySelector("#orderDraftFrame");
  const newOrderButton = document.querySelector("#newOrderButton");
  const entryFieldSelector = 'input[type="text"]:not([readonly]):not(:disabled), input[type="number"]:not([readonly]):not(:disabled)';
  let backspaceMoved = false;
  let arrowReachedModel = false;
  draftPanel.addEventListener("keydown", (event) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const field = event.target;
    const card = field.closest(".order-model-card");
    const isVerticalArrow = event.key === "ArrowUp" || event.key === "ArrowDown";
    if (isVerticalArrow) {
      if (!event.repeat) arrowReachedModel = false;
      if (arrowReachedModel) {
        event.preventDefault();
        return;
      }
      const row = field.closest(".size-row");
      if (row && field.matches(entryFieldSelector)) {
        event.preventDefault();
        const up = event.key === "ArrowUp";
        const adjacent = up ? row.previousElementSibling : row.nextElementSibling;
        if (adjacent?.matches(".size-row")) {
          const column = [...row.querySelectorAll("input")].indexOf(field);
          const target = adjacent.querySelectorAll("input")[column];
          (target?.closest("[hidden]") ? adjacent.querySelector(".size-width") : target)?.focus();
        } else {
          arrowReachedModel = true;
          const model = up ? card : card.nextElementSibling;
          (model?.querySelector(".model-picker") || draftPanel.querySelector("#addOrderModelButton")).focus();
        }
        return;
      }
    }
    if (event.key === "Backspace" && field.matches(entryFieldSelector)) {
      if (!event.repeat) backspaceMoved = false;
      if (backspaceMoved) {
        event.preventDefault();
        return;
      }
      if (field.value || field.validity.badInput) return;
      event.preventDefault();
      if (event.repeat) return;

      if (field.matches(".next-size-length")) {
        field.closest(".next-size-prompt").remove();
        card.querySelector(".size-row:last-child .size-note").focus();
        backspaceMoved = true;
        return;
      }

      const fields = visibleDraftFields(`${entryFieldSelector}, .model-picker`);
      const previous = fields[fields.indexOf(field) - 1];
      if (previous) {
        previous.focus();
        backspaceMoved = true;
      }
      return;
    }
    if (event.key !== "Enter") return;
    if (event.repeat && field.matches(".add-size-button, #addOrderModelButton, #addFirstOrderModelButton, #newOrderButton")) {
      event.preventDefault();
      return;
    }
    if (!field.matches(entryFieldSelector)) return;
    event.preventDefault();
    if (event.repeat) return;

    const fields = visibleDraftFields(entryFieldSelector);
    const next = fields[fields.indexOf(field) + 1];
    const addSize = card?.querySelector(".add-size-button");
    (next || addSize || draftPanel.querySelector("#addOrderModelButton"))?.focus();
    if (next?.matches(".size-qty")) next.select();
  });

  function visibleDraftFields(selector) {
    return [...draftPanel.querySelectorAll(selector)].filter((field) =>
      !field.closest("[hidden], details:not([open]), .next-size-prompt") && field.getClientRects().length > 0,
    );
  }

  function addOrderModel() {
    const model = Core.modelFromCatalog(workspace.catalog[0]);
    model.sizes.push(Core.createSize({ thickness: Core.expectedThickness(model.name) || "" }));
    workspace.draft.models.push(model);
    renderModels();
    scheduleChange();
    el.models.lastElementChild?.querySelector(".model-picker")?.focus();
  }

  document.querySelector("#addOrderModelButton").addEventListener("click", addOrderModel);
  document.querySelector("#addFirstOrderModelButton")?.addEventListener("click", addOrderModel);
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.shiftKey ? event.key !== "F2" : !["F2", "F8"].includes(event.key)) return;
    if (el.orderWorkspace.hidden || draftPanel.hidden || el.newOrderDialog.open || document.body.classList.contains("is-locked")) return;

    event.preventDefault();
    if (event.repeat) return;
    if (event.shiftKey) {
      newOrderButton.click();
      return;
    }
    const modelCard = event.target.closest?.(".order-model-card") || el.models.lastElementChild;
    if (event.key === "F8" && modelCard) {
      modelCard.querySelector(".add-size-button").click();
    } else {
      addOrderModel();
    }
  });
  document.querySelector("#addCatalogModelButton").addEventListener("click", () => {
    const model = { id: Core.makeId("catalog"), name: "New mattress model", description: "", referencePrice: "" };
    workspace.catalog.push(model);
    editingCatalogId = model.id;
    renderCatalog();
    renderModels();
    scheduleChange();
    el.catalogEditor.querySelector(".catalog-name").focus();
  });
  document.querySelector("#backToCatalogButton").addEventListener("click", () => {
    const previousId = editingCatalogId;
    editingCatalogId = null;
    renderCatalog();
    const modelButton = [...document.querySelectorAll("#orderCatalogRows button")].find((button) => button.dataset.catalogId === previousId);
    (modelButton || document.querySelector("#addCatalogModelButton")).focus();
  });
  document.querySelector("#saveOrderButton").addEventListener("click", () => {
    if (!canUseDraft()) return;
    workspace.orders.push(savedOrderFromDraft());
    renderSavedOrders();
    scheduleChange();
    setStatus("Order saved as a reusable snapshot", "success");
  });
  newOrderButton.addEventListener("click", () => {
    const current = Core.draftContent(workspace.draft);
    if (current === Core.draftContent(Core.createDraft())) {
      focusAddOrderModel();
    } else if (workspace.orders.some((order) => order?.draft && Core.draftContent(order.draft) === current)) {
      startNewOrder();
    } else {
      el.newOrderError.hidden = true;
      draftToReset = workspace.draft;
      el.newOrderDialog.showModal();
    }
  });
  el.newOrderDialog.addEventListener("close", () => {
    if (!el.newOrderDialog.open) draftToReset = null;
  });
  el.newOrderDialog.querySelector("form").addEventListener("submit", (event) => {
    const choice = event.submitter?.value;
    if (choice !== "save" && choice !== "discard") return;
    event.preventDefault();
    if (workspace.draft !== draftToReset) {
      el.newOrderDialog.close();
      setStatus("The shared draft changed. Review it before starting a new order.", "warning");
      return;
    }
    startNewOrder(choice === "save");
  });
  document.querySelector("#copyOrderButton").addEventListener("click", (event) => copyMessage(event.currentTarget));
  document.querySelector("#copyPreviewButton").addEventListener("click", (event) => copyMessage(event.currentTarget));

  el.pinInput.addEventListener("input", () => {
    el.pinInput.value = el.pinInput.value.replace(/\D/g, "").slice(0, 4);
    el.pinError.textContent = "";
  });
  el.pinForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!/^\d{4}$/.test(el.pinInput.value)) {
      el.pinError.textContent = "Enter all four digits.";
      el.pinInput.focus();
      return;
    }
    await unlockWithPin(el.pinInput.value);
  });
  document.querySelector("#useServerButton").addEventListener("click", () => {
    if (!conflict?.workspace) return;
    const recovery = {
      id: Core.makeId("recovery"),
      name: `Recovered local draft ${new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(new Date())}`,
      savedAt: new Date().toISOString(),
      draft: Core.clone(workspace.draft),
    };
    workspace = { ...conflict.workspace, revision: conflict.revision };
    workspace.orders.push(recovery);
    dirty = true;
    conflict = null;
    saveLocal();
    renderAll();
    setStatus("Loaded shared version · previous draft saved under Saved orders", "success");
    clearTimeout(syncTimer);
    syncTimer = setTimeout(pushRemote, 700);
  });
  document.querySelector("#keepLocalButton").addEventListener("click", async () => {
    if (!conflict) return;
    workspace.revision = conflict.revision;
    conflict = null;
    el.conflictPanel.hidden = true;
    await pushRemote();
  });

  updateOrderFrames();
  renderAll();
  setView("quotation");
  if (sessionToken()) {
    unlockApp();
    pullRemote();
  } else {
    lockApp();
  }
})();
