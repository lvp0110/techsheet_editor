const app = document.querySelector("#app");
const exportSheet = new URLSearchParams(location.search).get("export") === "1";
const published = window.SITE_STATIC === true;
if (published) localStorage.removeItem("github-token");
if (exportSheet) document.documentElement.classList.add("is-export");

const state = {
  library: null,
  doc: null,
  mode: "read",
  query: "",
  error: "",
  busy: false,
  task: "",
  sorts: {},
  focusBlock: null,
};

let shellFor = null;
let observer = null;
let sheetObservers = [];

window.addEventListener("hashchange", route);
route();

async function route() {
  const id = location.hash.startsWith("#/doc/")
    ? decodeURIComponent(location.hash.slice(6))
    : "";
  if (!id) {
    state.doc = null;
    shellFor = null;
    await showHome();
    return;
  }
  if (!state.doc || state.doc.id !== id) {
    await openDoc(id);
    return;
  }
  render();
}

async function showHome() {
  state.error = "";
  try {
    state.library = await getJSON(published ? siteUrl("library.json") : "/api/library");
  } catch (error) {
    state.error = error.message;
  }
  render();
}

async function openDoc(id) {
  state.error = "";
  state.sorts = {};
  state.query = "";
  try {
    const url = published
      ? siteUrl("data/" + encodeURIComponent(id) + "/document.json")
      : "/api/docs/" + encodeURIComponent(id);
    state.doc = (published && readDraft(id)) || await getJSON(url);
    state.mode = "sheet";
    shellFor = null;
  } catch (error) {
    state.doc = null;
    state.error = error.message;
    shellFor = null;
    if (!published) state.library = await getJSON("/api/library").catch(() => state.library);
  }
  render();
}

function render() {
  if (!state.doc) {
    app.replaceChildren(homeView());
    return;
  }
  if (shellFor !== state.doc.id) {
    shellFor = state.doc.id;
    app.replaceChildren(shell());
  }
  paint();
}

function homeView() {
  const library = state.library || { documents: [], files: [] };
  if (published) {
    const root = h("main", { class: "home" }, [
      h("h1", null, ["Технические листы"]),
      h("p", { class: "lede" }, [
        "Откройте лист и правьте его слева в «Тексте». Готовый лист сохраняется кнопкой «В PDF».",
      ]),
    ]);
    if (state.error) root.append(h("div", { class: "banner" }, [state.error]));
    root.append(h("p", null, [
      h("button", {
        class: "btn",
        type: "button",
        disabled: state.busy ? "true" : null,
        onclick: () => createTemplate(),
      }, [state.task === "template" ? "Создаём…" : "Пустой техлист"]),
    ]));
    root.append(filePanel("Листы", library.documents, (doc) => {
      return h("div", { class: "row" }, [
        h("div", null, [
          h("b", null, [doc.title || doc.sourceName]),
          h("span", null, [`${doc.sourceName} · ${doc.pageCount} стр.`]),
        ]),
        h("a", { class: "btn ghost", href: "#/doc/" + encodeURIComponent(doc.id) }, ["Открыть"]),
      ]);
    }, "Пока ничего не собрано."));
    return root;
  }
  const root = h("main", { class: "home" }, [
    h("h1", null, ["Интерактив из PDF"]),
    h("p", { class: "lede" }, [
      "Загрузите PDF. Слева в «Тексте» правятся формулировки и картинки, справа на «Листе» это видно сразу. На листе меняется только размер блоков.",
    ]),
  ]);
  if (state.error) root.append(h("div", { class: "banner" }, [state.error]));
  root.append(h("p", null, [
    h("button", {
      class: "btn",
      type: "button",
      disabled: state.busy ? "true" : null,
      onclick: () => createTemplate(),
    }, [state.task === "template" ? "Создаём…" : "Пустой техлист"]),
  ]));

  const input = h("input", { type: "file", accept: "application/pdf" });
  input.addEventListener("change", () => {
    if (input.files[0]) convertFile(input.files[0]);
  });
  const drop = h("div", { class: "drop" }, [
    h("p", null, ["Перетащите PDF сюда или выберите файл с компьютера."]),
    h("button", { class: "btn", type: "button", onclick: () => input.click() }, ["Выбрать PDF"]),
    input,
  ]);
  drop.addEventListener("dragover", (event) => {
    event.preventDefault();
    drop.classList.add("is-over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("is-over");
    const file = event.dataTransfer.files[0];
    if (file) convertFile(file);
  });
  root.append(drop);

  root.append(filePanel("Файлы в папке", library.files, (file) => {
    const button = h("button", {
      class: "btn",
      type: "button",
      disabled: state.busy ? "true" : null,
      onclick: () => convertLocal(file.name),
    }, [state.task === "convert" ? "Собираем…" : "Сделать интерактив"]);
    return h("div", { class: "row" }, [
      h("div", null, [h("b", null, [file.name]), h("span", null, [formatSize(file.size)])]),
      button,
    ]);
  }, "В папке проекта нет PDF."));

  root.append(filePanel("Готовые интерактивы", library.documents, (doc) => {
    const name = doc.title || doc.sourceName || doc.id;
    return h("div", { class: "row" }, [
      h("div", null, [
        h("b", null, [name]),
        h("span", null, [`${doc.sourceName} · ${doc.pageCount} стр.`]),
      ]),
      h("div", { class: "row-actions" }, [
        h("a", { class: "btn ghost", href: "#/doc/" + encodeURIComponent(doc.id) }, ["Открыть"]),
        h("button", {
          class: "btn danger",
          type: "button",
          disabled: state.busy ? "true" : null,
          onclick: () => deleteDoc(doc),
        }, ["Удалить"]),
      ]),
    ]);
  }, "Пока ничего не собрано."));
  return root;
}

function filePanel(title, items, row, empty) {
  const panel = h("section", { class: "panel" }, [h("h2", null, [title])]);
  if (!items.length) panel.append(h("p", { class: "empty" }, [empty]));
  items.forEach((item) => panel.append(row(item)));
  return panel;
}

async function deleteDoc(doc) {
  const name = doc.title || doc.sourceName || doc.id;
  if (!window.confirm("Удалить «" + name + "»?")) return;
  state.busy = true;
  state.task = "delete";
  state.error = "";
  render();
  try {
    await getJSON("/api/docs/" + encodeURIComponent(doc.id), { method: "DELETE" });
    state.library = await getJSON("/api/library");
  } catch (error) {
    state.error = error.message;
  }
  state.busy = false;
  state.task = "";
  render();
}

function shell() {
  const doc = state.doc;
  const back = h("a", { class: "btn ghost", href: "#/" }, ["К файлам"]);
  const search = h("input", {
    type: "search",
    placeholder: "Поиск по тексту",
    value: state.query,
    "aria-label": "Поиск по тексту",
  });
  search.addEventListener("input", () => {
    state.query = search.value.trim();
    paint();
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      search.value = "";
      state.query = "";
      paint();
    }
  });
  const download = h("button", {
    id: "export-pdf",
    class: "btn",
    type: "button",
    onclick: () => exportPdf(),
  }, ["В PDF"]);
  return h("div", { class: "shell" }, [
    h("header", { class: "appbar" }, [
      back,
      h("h1", null, [doc.title || doc.sourceName]),
      h("span", { id: "save-state", class: "save-state" }, [published ? "Сохранено в браузере" : "Сохранено"]),
      h("label", { class: "search" }, [search]),
      download,
    ]),
    h("div", { class: "layout" }, [
      h("nav", { id: "nav", "aria-label": "Содержание" }),
      h("main", { id: "main", class: "main" }),
    ]),
  ]);
}

function appendNavGroup(nav, label, buttons) {
  if (!buttons.length) return;
  if (label) nav.append(h("div", { class: "group" }, [label]));
  const list = h("ul", { class: "nav-list" });
  buttons.forEach((button) => list.append(h("li", null, [button])));
  nav.append(list);
}

function paint() {
  sheetObservers.forEach((item) => item.disconnect());
  sheetObservers = [];
  const doc = state.doc;
  const textScroll = document.querySelector("#pane-text")?.scrollTop || 0;
  const sheetPaneEl = document.querySelector("#pane-sheet");
  const sheetScroll = {
    top: sheetPaneEl?.scrollTop || 0,
    left: sheetPaneEl?.scrollLeft || 0,
  };
  const colScrolls = {};
  sheetPaneEl?.querySelectorAll(".sheet").forEach((sheet) => {
    sheet.querySelectorAll(".sheet-col-body").forEach((body, index) => {
      colScrolls[sheet.id + ":" + index] = body.scrollTop;
    });
  });
  const nav = document.querySelector("#nav");
  const main = document.querySelector("#main");
  if (!nav || !main) return;
  applyDocFonts(doc);
  nav.replaceChildren();
  main.replaceChildren();
  main.classList.toggle("is-split", !!doc.textAvailable);

  if (doc.notice) main.append(h("div", { class: "banner" }, [doc.notice]));

  const sheetPane = doc.textAvailable ? h("div", { id: "pane-sheet", class: "pane pane-sheet" }) : main;
  const textPane = doc.textAvailable ? h("div", { id: "pane-text", class: "pane pane-text" }) : null;
  if (textPane) {
    textPane.append(h("div", { class: "pane-name pane-tools" }, [
      h("span", null, ["Текст"]),
      h("button", {
        class: "text-btn",
        type: "button",
        onclick: () => addSection(pageInView(doc)),
      }, ["Добавить раздел"]),
    ]));
    sheetPane.append(sheetToolbar(doc));
    main.append(textPane, sheetPane);
  } else {
    sheetPane.append(sheetToolbar(doc));
  }

  const sheetButtons = doc.pages.map((page, index) => h("button", {
    type: "button",
    title: "Лист " + (index + 1),
    onclick: () => document.getElementById("sheet-" + page.number)?.scrollIntoView({ behavior: "smooth", block: "start" }),
  }, ["Лист " + (index + 1)]));
  if (!doc.pages.length) sheetPane.append(h("p", { class: "empty" }, ["Листов нет. Добавьте шаблон листа."]));
  doc.pages.forEach((page) => syncRegions(page));
  doc.pages.forEach((page) => sheetPane.append(sheetPage(doc, page)));
  if (exportSheet) markExportRules();
  const jump = state.scrollSheet;
  const sectionJump = state.scrollSection;
  state.scrollSheet = null;
  state.scrollSection = null;
  if (jump) requestAnimationFrame(() => document.getElementById("sheet-" + jump)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  if (sectionJump) requestAnimationFrame(() => document.getElementById(sectionJump)?.scrollIntoView({ behavior: "smooth", block: "start" }));

  if (!textPane) {
    appendNavGroup(nav, "Листы", sheetButtons);
    return;
  }

  let visible = 0;
  doc.pages.forEach((page, index) => {
    const sections = page.sections.filter((section) => sectionMatches(section, state.query));
    if (!sections.length && !leadMatches(page, state.query) && !figureMatches(page)) return;
    visible += 1;
    appendNavGroup(
      nav,
      doc.pages.length > 1 ? "Стр. " + (index + 1) : "Текст",
      sections.map((section) => h("button", {
        type: "button",
        title: section.title || "Новый раздел",
        "data-target": section.id,
        onclick: () => document.getElementById(section.id)?.scrollIntoView({ behavior: "smooth", block: "start" }),
      }, [section.title || "Новый раздел"])),
    );
  });
  appendNavGroup(nav, "Листы", sheetButtons);

  textPane.append(hero(doc));
  doc.pages.forEach((page, index) => {
    if (doc.pages.length > 1) {
      textPane.append(h("h2", { class: "page-label", "data-page": String(page.number) }, ["Лист " + (index + 1)]));
    }
    if (index > 0) {
      const head = continuedHeadBlock(doc, page);
      if (head) textPane.append(head);
    }
    page.sections.forEach((section) => {
      if (!sectionMatches(section, state.query)) return;
      textPane.append(sectionCard(doc, section, page));
    });
    if (!state.query) textPane.append(addSectionBar(page));
  });
  if (state.query && !visible && !textPane.querySelector(".card")) {
    textPane.append(h("p", { class: "miss" }, ["Ничего не найдено."]));
  }
  textPane.append(footBlock(doc));
  watchSections();
  if (!sectionJump) {
    const restoreTextScroll = () => {
      if (textPane.isConnected) textPane.scrollTop = textScroll;
    };
    restoreTextScroll();
    requestAnimationFrame(restoreTextScroll);
  }
  if (!jump) {
    const restoreSheetScroll = () => {
      if (!sheetPane.isConnected) return;
      sheetPane.scrollTop = sheetScroll.top;
      sheetPane.scrollLeft = sheetScroll.left;
      Object.keys(colScrolls).forEach((key) => {
        const sep = key.lastIndexOf(":");
        const id = key.slice(0, sep);
        const index = Number(key.slice(sep + 1));
        const bodies = document.querySelectorAll("#" + CSS.escape(id) + " .sheet-col-body");
        if (bodies[index]) bodies[index].scrollTop = colScrolls[key];
      });
    };
    restoreSheetScroll();
    requestAnimationFrame(restoreSheetScroll);
  }
  const focus = document.querySelector("[data-focus='1']");
  if (focus) focus.focus({ preventScroll: true });
}

function sheetToolbar(doc) {
  return h("div", { class: "pane-name pane-tools" }, [
    h("span", null, ["Лист"]),
    h("button", { class: "text-btn", type: "button", onclick: () => addSheet(doc) }, ["Добавить лист"]),
  ]);
}

function addSheet(doc) {
  const page = blankSheet(doc);
  doc.pages.push(page);
  state.scrollSheet = page.number;
  paint();
  scheduleSave();
}

function removeSheet(doc, page) {
  const index = doc.pages.indexOf(page);
  if (index < 0) return;
  doc.pages.splice(index, 1);
  paint();
  scheduleSave();
}

function blankSheet(doc) {
  const pages = doc.pages || [];
  const sample = pages[0] || { width: 594.96, height: 842.04 };
  const number = pages.reduce((max, page) => Math.max(max, page.number || 0), 0) + 1;
  const qr = templateQr(doc) || emptyQr();
  const left = "p" + number + "-s1";
  const right = "p" + number + "-s2";
  return {
    number,
    width: sample.width,
    height: sample.height,
    links: [],
    figures: [emptyHero(), qr],
    lead: [],
    sections: [
      { id: left, title: "", blocks: [], column: "left", slot: true },
      { id: right, title: "", blocks: [], column: "right", slot: true },
    ],
    layout: [],
    regions: [],
    split: 0.42,
  };
}

function emptyHero() {
  return { role: "hero", src: "", x: 340, y: 66, w: 220, h: 150 };
}

function emptyQr() {
  return { role: "qr", src: "", href: "", x: 18, y: 760, w: 52, h: 52 };
}

function templateDocument(id) {
  return {
    id,
    sourceName: "Шаблон",
    title: "",
    subtitle: "",
    meta: ["ТУ", "Технический лист № Версия от"],
    labels: ["", ""],
    logo: "images/logo.png",
    navBrand: "images/nav-brand.png",
    navWidth: 64.8,
    navBar: 317.8,
    navQr: 61.2,
    contacts: {
      phone: "8 (800) 222-08-77",
      phoneHref: "tel:+78002220877",
      email: "support@acoustic.ru",
      site: "www.acoustic.ru",
      siteHref: "https://www.acoustic.ru",
      disclaimer: "Группа компаний «Акустик Групп» оставляет за собой право вносить изменения без уведомления Техническая поддержка",
    },
    textAvailable: true,
    notice: "",
    pageCount: 1,
    template: true,
    pages: [blankSheet({ pages: [] })],
  };
}

async function createTemplate() {
  if (state.busy) return;
  const id = "list-" + Date.now().toString(36);
  const doc = templateDocument(id);
  if (published) {
    try {
      doc.navBrand = await assetDataUrl("nav-brand.png", "Не удалось открыть картинку плашки.");
      doc.logo = await assetDataUrl("logo.png", "Не удалось открыть логотип.");
    } catch (error) {
      state.error = error.message;
      render();
      return;
    }
    state.doc = doc;
    try {
      localStorage.setItem(draftKey(id), JSON.stringify(doc));
    } catch (error) {
      state.error = "Не удалось сохранить шаблон в браузере.";
      render();
      return;
    }
    location.hash = "#/doc/" + encodeURIComponent(id);
    return;
  }
  state.busy = true;
  state.task = "template";
  state.error = "";
  render();
  try {
    const result = await getJSON("/api/template", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(doc),
    });
    state.busy = false;
    state.task = "";
    location.hash = "#/doc/" + encodeURIComponent(result.id);
  } catch (error) {
    state.error = error.message;
    state.busy = false;
    state.task = "";
    render();
  }
}

async function assetDataUrl(name, message) {
  const response = await fetch((published ? siteUrl("assets/") : "/assets/") + name);
  if (!response.ok) throw new Error(message);
  const blob = await response.blob();
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(message));
    reader.readAsDataURL(blob);
  });
}

function templateQr(doc) {
  for (const page of doc.pages || []) {
    const qr = (page.figures || []).find(isQr);
    if (!qr) continue;
    return {
      src: qr.src,
      originalSrc: qr.originalSrc || qr.src,
      x: qr.x,
      y: qr.y,
      w: qr.w,
      h: qr.h,
      role: "qr",
      href: qr.href || "",
    };
  }
  return null;
}

function hero(doc) {
  const node = h("header", { class: "hero" });
  const page = doc.pages[0];
  const rail = navBlock(doc, page);
  if (rail) node.append(rail);
  node.append(headBlock(doc, page));
  return node;
}

function headBlock(doc, page) {
  const block = h("section", { class: "head-block" });
  if (doc.logo) block.append(figureFrame(doc, { src: doc.logo }, "logo", (src) => {
    const previous = doc.logo;
    doc.logo = src;
    doc.pages.forEach((item) => syncSheetImage(item, previous, src));
  }));
  else block.append(h("button", {
    class: "text-btn",
    type: "button",
    onclick: () => pickImage((src) => { doc.logo = src; paint(); scheduleSave(); }),
  }, ["Добавить логотип"]));
  block.append(editable("h2", null, () => doc.title, (value) => {
    doc.title = value;
    const heading = document.querySelector(".appbar h1");
    if (heading) heading.textContent = value || doc.sourceName;
  }, "Заголовок", null, page, null, null, "title", "head"));
  block.append(editable("p", "subtitle", () => doc.subtitle, (value) => { doc.subtitle = value; }, "Описание", null, page, null, null, "subtitle", "head"));
  const order = metaOrder(doc);
  const tuIndexes = order.filter((index) => isTu(doc.meta[index]));
  tuIndexes.forEach((index, position) => block.append(tuField(doc, index, position === tuIndexes.length - 1)));
  if (page && (!state.query || leadMatches(page, state.query))) {
    page.lead.forEach((item, index) => block.append(leadEditor(page, item, index)));
    block.append(addBar(page.lead));
  }
  const tail = h("div", { class: "head-tail" });
  order.filter((index) => !isTu(doc.meta[index])).forEach((index) => {
    if (isDocName(doc.meta[index])) tail.append(docNameField(doc, index));
    else block.append(editable(
      "span",
      "meta-line",
      () => doc.meta[index],
      (value) => { doc.meta[index] = value; },
      "Поле",
      null,
      page,
      null,
      null,
      "meta-" + index,
      "head",
    ));
  });
  if (page) {
    (page.figures || []).forEach((figure) => {
      if (isQr(figure)) return;
      tail.append(figure.src ? figureFrame(doc, figure, null, null, page) : heroSlotButton(page, figure));
    });
  }
  if (tail.childElementCount) block.append(tail);
  return block;
}

function continuedHeadBlock(doc, page) {
  const showImage = !state.query;
  const showLead = !state.query || leadMatches(page, state.query);
  if (!showImage && !showLead) return null;
  const block = h("section", { class: "head-block" });
  if (showImage) {
    const photos = (page.figures || []).filter((figure) => !isQr(figure));
    photos.forEach((figure) => {
      block.append(figure.src ? figureFrame(doc, figure, null, null, page) : heroSlotButton(page, figure));
    });
    if (!photos.length) block.append(heroSlotButton(page));
  }
  if (showLead) {
    page.lead.forEach((item, index) => block.append(leadEditor(page, item, index)));
    if (!state.query) block.append(addBar(page.lead));
  }
  return block.childElementCount ? block : null;
}

function leadEditor(page, block, index) {
  if (block.type === "table") {
    return tableBlock(`p${page.number}-lead-${index}`, block, page, null, page.lead, index, { id: "head" });
  }
  return editableBlock(page.lead, index, page);
}

function isTu(value) {
  return /^\s*ТУ(?:\s|$)/.test(value || "");
}

function tuNumber(value) {
  return String(value || "").replace(/^\s*ТУ\s*/, "").trim();
}

function tuLabel(number) {
  const value = tuNumber(number);
  return value ? "ТУ " + value : "ТУ";
}

function tuField(doc, index, showAdd) {
  const row = h("div", { class: "tu-line" });
  row.append(h("span", { class: "tu-prefix" }, ["ТУ"]));
  const number = editable(
    "span",
    "meta-line tu-number",
    () => tuNumber(doc.meta[index]),
    (value) => {
      doc.meta[index] = tuLabel(value);
      reflectSheet("meta-" + index, tuNumber(value) ? doc.meta[index] : (doc.template ? "ТУ" : ""));
    },
    "Номер",
    null,
    null,
    [],
    null,
    null,
    "head",
  );
  if (doc._focusTu === index) {
    number.dataset.focus = "1";
    delete doc._focusTu;
  }
  row.append(number);
  const tus = (doc.meta || []).filter(isTu).length;
  if (tus > 1) {
    row.append(h("button", {
      class: "text-btn",
      type: "button",
      title: "Удалить ТУ",
      onclick: () => {
        doc.meta.splice(index, 1);
        paint();
        scheduleSave();
      },
    }, ["×"]));
  }
  if (showAdd) {
    row.append(h("button", {
      class: "text-btn tu-add",
      type: "button",
      title: "Добавить ТУ",
      onclick: () => addTu(doc),
    }, ["+"]));
  }
  return row;
}

function addTu(doc) {
  if (!doc.meta) doc.meta = [];
  let at = doc.meta.length;
  doc.meta.forEach((item, index) => {
    if (isTu(item)) at = index + 1;
  });
  doc.meta.splice(at, 0, "ТУ");
  doc._focusTu = at;
  paint();
  scheduleSave();
}

function isDocName(value) {
  return /техническ/i.test(value || "");
}

function docNameParts(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  const match = text.match(/^Технический лист №\s*(.*?)\s*Версия от\s*(.*)$/i);
  if (match) return { number: match[1].trim(), version: match[2].trim() };
  const sheet = text.match(/^Технический лист №\s*(.*)$/i);
  if (sheet) return { number: sheet[1].trim(), version: "" };
  return { number: text, version: "" };
}

function docNameLabel(number, version) {
  const num = String(number || "").replace(/\s+/g, " ").trim();
  const ver = String(version || "").replace(/\s+/g, " ").trim();
  return `Технический лист №${num ? " " + num : ""} Версия от${ver ? " " + ver : ""}`;
}

function docNameField(doc, index) {
  const row = h("div", { class: "doc-line" });
  const write = (number, version) => {
    doc.meta[index] = docNameLabel(number, version);
    reflectSheet("meta-" + index, doc.meta[index]);
  };
  row.append(docPart("Технический лист №", () => docNameParts(doc.meta[index]).number, (value) => {
    write(value, docNameParts(doc.meta[index]).version);
  }, "Номер", false));
  row.append(docPart("Версия от", () => docNameParts(doc.meta[index]).version, (value) => {
    write(docNameParts(doc.meta[index]).number, value);
  }, "Дата", true));
  return row;
}

function docPart(label, get, set, placeholder, wide) {
  const part = h("span", { class: "doc-part" });
  part.append(h("span", { class: "tu-prefix" }, [label]));
  part.append(editable(
    "span",
    "meta-line doc-value" + (wide ? " is-wide" : ""),
    get,
    set,
    placeholder,
    null,
    null,
    [],
    null,
    null,
    "head",
  ));
  return part;
}

function metaOrder(doc) {
  const items = doc.meta || [];
  const tu = items.findIndex((item) => /^\s*ТУ(?:\s|$)/.test(item || ""));
  const name = items.findIndex((item) => /техническ/i.test(item || ""));
  const order = [];
  if (tu >= 0) order.push(tu);
  if (name >= 0 && name !== tu) order.push(name);
  items.forEach((_, index) => {
    if (!order.includes(index)) order.push(index);
  });
  return order;
}

function navBlock(doc, page) {
  const labels = doc.labels || [];
  const codes = qrEntries(doc);
  if (!labels.length && !codes.length && !doc.template) return null;
  const block = h("section", { class: "nav-block" });
  block.append(navBrandField(doc));
  if (labels.length) block.append(kickerRow(doc, page));
  codes.forEach((entries) => block.append(qrField(doc, entries)));
  return block;
}

function navBrandField(doc) {
  const row = h("div", { class: "nav-brand-field" });
  if (doc.navBrand) row.append(h("img", { src: media(doc, doc.navBrand), alt: "" }));
  row.append(h("button", {
    class: "text-btn",
    type: "button",
    onclick: () => pickImage((src) => {
      doc.navBrand = src;
      paint();
      scheduleSave();
    }),
  }, [doc.navBrand ? "Заменить картинку плашки" : "Картинка плашки"]));
  return row;
}

function kickerRow(doc, page) {
  const row = h("div", { class: "kicker" });
  const fieldGrown = (field) => {
    if (String(field.innerText || "").includes("\n")) return true;
    return field.scrollWidth > field.clientWidth + 1
      || field.scrollHeight > field.clientHeight + 1;
  };
  const syncStack = () => {
    const byNewline = (doc.labels || []).some((label) => String(label || "").includes("\n"));
    if (byNewline) {
      row.classList.add("is-stack");
      return;
    }
    requestAnimationFrame(() => {
      const fields = [...row.querySelectorAll(".kicker-field")];
      if (!fields.length) return;
      if (!row.classList.contains("is-stack")) {
        row.classList.toggle("is-stack", fields.some(fieldGrown));
        return;
      }
      row.classList.remove("is-stack");
      requestAnimationFrame(() => {
        if (fields.some(fieldGrown)) row.classList.add("is-stack");
      });
    });
  };
  doc.labels.forEach((label, index) => {
    const tone = labelTone(doc, index);
    const field = editable(
      "div",
      "kicker-field",
      () => doc.labels[index],
      (value) => { doc.labels[index] = value; },
      "Подпись",
      null,
      page,
      labelBindings(doc, index),
      null,
      "label-" + index,
      index < 2 ? "nav" : null,
      true,
    );
    field.style.background = tone.bg;
    field.style.color = tone.color;
    field.style.fontWeight = tone.bold ? "700" : "400";
    if (!lightColor(tone.bg)) field.classList.add("is-on-dark");
    field.addEventListener("input", syncStack);
    const item = h("div", { class: "kicker-item" });
    item.append(field, kickerStyle(doc, index));
    row.append(item);
  });
  syncStack();
  return row;
}

function applyLabelStyle(node, style) {
  node.style.fontSize = style.size + "px";
  node.style.fontWeight = String(style.weight);
}

function labelStyle(doc, index) {
  const saved = doc.labelStyles && doc.labelStyles[index];
  if (saved && Number(saved.size) > 0 && Number(saved.weight) > 0) {
    return { size: Number(saved.size), weight: Number(saved.weight) };
  }
  if (index === 0) return { size: 15, weight: 700 };
  if (index === 1) return { size: 20, weight: 400 };
  return { size: 15, weight: 400 };
}

function labelBlocks(doc, index) {
  const blocks = [];
  (doc.pages || []).forEach((page) => {
    const verticals = (page.layout || [])
      .filter((block) => block.type === "text" && block.vertical)
      .sort((a, b) => a.x - b.x || a.y - b.y);
    if (verticals[index]) blocks.push(verticals[index]);
  });
  return blocks;
}

function setLabelStyle(doc, index, patch) {
  const next = Object.assign(labelStyle(doc, index), patch);
  if (!doc.labelStyles) doc.labelStyles = [];
  doc.labelStyles[index] = next;
  labelBlocks(doc, index).forEach((block) => {
    block.size = next.size;
    block.bold = next.weight >= 600;
  });
  const selector = index === 0 ? ".nav-brand .nav-v" : index === 1 ? ".nav-topic .nav-v" : "";
  if (selector) {
    document.querySelectorAll("#pane-sheet " + selector).forEach((node) => {
      node.style.fontSize = next.size + "px";
      node.style.fontWeight = String(next.weight);
    });
  }
  scheduleSave();
}

function kickerStyle(doc, index) {
  const style = labelStyle(doc, index);
  const tools = h("div", { class: "kicker-tools" });
  const size = h("input", {
    type: "number",
    min: "8",
    max: "72",
    step: "1",
    value: String(style.size),
    title: "Размер текста",
    "aria-label": "Размер текста",
  });
  size.addEventListener("input", () => {
    const value = Number(size.value);
    if (!Number.isFinite(value) || value < 8 || value > 72) return;
    setLabelStyle(doc, index, { size: value });
  });
  const weights = [300, 400, 500, 600, 700, 800];
  const weight = h("select", {
    title: "Жирность",
    "aria-label": "Жирность",
  }, weights.map((value) => h("option", {
    value: String(value),
    selected: value === style.weight,
  }, [String(value)])));
  weight.addEventListener("change", () => {
    setLabelStyle(doc, index, { weight: Number(weight.value) });
  });
  tools.append(
    h("label", { class: "kicker-ctrl" }, [
      h("span", null, ["Размер текста"]),
      size,
      h("span", null, ["px"]),
    ]),
    h("label", { class: "kicker-ctrl" }, [
      h("span", null, ["Жирность текста"]),
      weight,
    ]),
  );
  return tools;
}

function labelTone(doc, index) {
  const source = labelSource(doc, index);
  if (source && (source.bg || source.color)) {
    return {
      bg: source.bg || "#ffffff",
      color: source.color || "#000000",
      bold: !!source.bold,
    };
  }
  if (index === 0) return { bg: "#00ade5", color: "#ffffff", bold: true };
  if (index === 1) return { bg: "#ffffff", color: "#111111", bold: false };
  return { bg: "#ffffff", color: "#000000", bold: false };
}

function labelSource(doc, index) {
  for (const item of doc.pages || []) {
    const verticals = (item.layout || [])
      .filter((block) => block.type === "text" && block.vertical)
      .sort((a, b) => a.x - b.x || a.y - b.y);
    if (verticals[index]) return verticals[index];
  }
  return null;
}

function lightColor(hex) {
  const value = String(hex || "").replace("#", "");
  if (value.length < 6) return true;
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 210;
}

function isQr(figure) {
  if (!figure) return false;
  if (figure.role === "qr") return true;
  const w = Number(figure.w) || 0;
  const h = Number(figure.h) || 0;
  const side = Math.max(w, h);
  if (side < 36 || side > 96) return false;
  return Math.abs(w - h) / side < 0.18;
}

function qrEntries(doc) {
  const groups = new Map();
  (doc.pages || []).forEach((page) => {
    (page.figures || []).forEach((figure) => {
      if (!isQr(figure)) return;
      const key = figure.href || "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ page, figure });
    });
  });
  return [...groups.values()];
}

function qrField(doc, entries) {
  const figure = entries[0] && entries[0].figure;
  const input = h("input", {
    type: "url",
    placeholder: "https://",
    value: figure ? figure.href || "" : "",
    spellcheck: "false",
  });
  const commit = () => {
    const value = input.value.trim();
    input.value = value;
    applyQr(doc, entries, value).catch((error) => setStatus(error.message));
  };
  input.addEventListener("focus", () => highlightSheet("nav"));
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    commit();
  });
  input.addEventListener("blur", commit);
  const field = h("label", { class: "qr-field" + (figure && figure.src ? " has-preview" : "") }, [
    figure && figure.src ? h("img", { class: "qr-preview", src: media(doc, figure.src), alt: "QR" }) : null,
    h("span", null, ["Ссылка для QR"]),
    input,
  ]);
  return field;
}

async function applyQr(doc, entries, href) {
  const current = entries[0].figure.href || "";
  if (href === current) return;
  if (!href) {
    entries.forEach(({ page, figure }) => {
      const previous = figure.src;
      const original = figure.originalSrc || previous;
      figure.href = "";
      figure.src = original;
      syncSheetImage(page, previous, original);
    });
    scheduleSave();
    paint();
    return;
  }
  setStatus("Собираем QR…");
  const src = published ? qrImage(href) : (await getJSON("/api/docs/" + encodeURIComponent(doc.id) + "/qr", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ href }),
  })).src;
  const missing = entries.some(({ figure }) => !figure.src);
  entries.forEach(({ page, figure }) => {
    if (!figure.originalSrc) figure.originalSrc = figure.src;
    const previous = figure.src;
    figure.href = href;
    figure.src = src;
    syncSheetImage(page, previous, src);
    replaceSheetImage(page, previous, src);
  });
  scheduleSave();
  if (missing) paint();
}

function figureFrame(doc, figure, className, onReplace, page) {
  const fig = h("figure", { class: className === "logo" ? "logo-frame" : "figure" }, [
    h("img", { class: className || "", src: media(doc, figure.src), alt: "" }),
  ]);
  const applySrc = (src) => {
    const previous = figure.src;
    if (onReplace) onReplace(src);
    else {
      figure.src = src;
      delete figure.displayW;
      delete figure.displayH;
      if (page) syncSheetImage(page, previous, src);
    }
    paint();
    scheduleSave();
  };
  const actions = h("div", { class: "figure-actions" });
  actions.append(h("button", {
    class: "text-btn",
    type: "button",
    onclick: () => openImageEditor(figure.src, applySrc),
  }, ["Изменить"]));
  actions.append(h("button", {
    class: "text-btn",
    type: "button",
    onclick: () => pickImage(applySrc),
  }, ["Заменить"]));
  if (page && className !== "logo" && (doc.pages || []).indexOf(page) > 0) {
    actions.append(h("button", {
      class: "text-btn",
      type: "button",
      onclick: () => {
        const previous = figure.src;
        figure.src = "";
        delete figure.displayW;
        delete figure.displayH;
        syncSheetImage(page, previous, "");
        paint();
        scheduleSave();
      },
    }, ["Удалить"]));
  }
  fig.append(actions);
  return fig;
}

function heroSlotButton(page, figure) {
  return h("button", {
    class: "text-btn",
    type: "button",
    onclick: () => pickImage((src) => {
      if (figure) figure.src = src;
      else page.figures.push({ role: "hero", src, x: 340, y: 66, w: 220, h: 150 });
      paint();
      scheduleSave();
    }),
  }, ["Изображение в шапку"]);
}

function sectionCard(doc, section, page) {
  const card = h("section", { class: "card", id: section.id, "data-page": String(page.number) });
  const scope = sectionMembers(page, section);
  const title = editable("h3", null, () => section.title, (value) => { section.title = value; }, "Название раздела", section._focus ? section : null, page, null, scope, "sec-" + section.id, section.id);
  title.addEventListener("blur", () => {
    const button = document.querySelector(`#nav button[data-target="${section.id}"]`);
    if (button) {
      button.textContent = section.title || "Без названия";
      button.title = button.textContent;
    }
  });
  const head = h("div", { class: "card-head" });
  head.append(iconField(doc, section));
  head.append(title);
  head.append(sectionColumnControl(page, section));
  const move = sectionMoveControl(page, section);
  if (move) head.append(move);
  if (section.added) {
    head.append(h("button", {
      class: "text-btn card-remove",
      type: "button",
      onclick: () => removeSection(page, section),
    }, ["Удалить"]));
  }
  card.append(head);
  if (section.added && !(section.title || "").trim() && !(section.blocks || []).length) {
    card.append(h("p", { class: "card-note" }, ["Пустой раздел. На листе он появится после названия или содержимого."]));
  }
  section.blocks.forEach((block, index) => {
    if (block.type === "table") card.append(tableBlock(section.id + "-" + index, block, page, scope, section.blocks, index, section));
    else card.append(editableBlock(section.blocks, index, page, scope, section));
  });
  card.append(addBar(section.blocks));
  return card;
}

function editableBlock(list, index, page, scope, section) {
  const block = list[index];
  const wrap = h("div", { class: "block" });
  wrap.append(blockBody(block, page, scope, sheetIds(section, page, index)));
  wrap.append(h("button", {
    class: "text-btn",
    type: "button",
    onclick: () => {
      list.splice(index, 1);
      paint();
      scheduleSave();
    },
  }, ["Удалить"]));
  return wrap;
}

function addSectionBar(page) {
  return h("div", { class: "section-add" }, [
    h("button", {
      class: "text-btn",
      type: "button",
      onclick: () => addSection(page),
    }, ["Добавить раздел"]),
  ]);
}

function addSection(page) {
  if (!page) return;
  if (!page.sections) page.sections = [];
  const section = {
    id: nextSectionId(page),
    title: "",
    blocks: [],
    column: "left",
    added: true,
    _focus: true,
  };
  page.sections.push(section);
  paint();
  scheduleSave();
}

function removeSection(page, section) {
  if (!section.added) return;
  const index = (page.sections || []).indexOf(section);
  if (index < 0) return;
  page.sections.splice(index, 1);
  paint();
  scheduleSave();
}

function nextSectionId(page) {
  const used = new Set();
  ((state.doc && state.doc.pages) || []).forEach((item) => {
    (item.sections || []).forEach((section) => used.add(section.id));
  });
  let index = (page.sections || []).length + 1;
  let id = "p" + page.number + "-n" + index;
  while (used.has(id)) {
    index += 1;
    id = "p" + page.number + "-n" + index;
  }
  return id;
}

function pageInView(doc) {
  const pages = (doc && doc.pages) || [];
  if (pages.length < 2) return pages[0] || null;
  const pane = document.querySelector("#pane-text");
  if (!pane) return pages[0];
  const limit = pane.getBoundingClientRect().top + 80;
  let current = pages[0];
  pane.querySelectorAll("[data-page]").forEach((node) => {
    if (node.getBoundingClientRect().top > limit) return;
    const page = pages.find((item) => String(item.number) === node.dataset.page);
    if (page) current = page;
  });
  return current;
}

function sectionIconOn(section) {
  return section.iconOn !== false;
}

function iconField(doc, section) {
  const on = sectionIconOn(section);
  const field = h("div", { class: "icon-field" + (on ? "" : " is-off") });
  if (section.icon) field.append(h("img", { class: "card-icon", src: media(doc, section.icon), alt: "" }));
  else field.append(h("span", { class: "card-icon " + (on ? "card-icon-mark" : "card-icon-empty") }));
  field.append(h("div", { class: "icon-actions" }, [
    h("button", {
      class: "text-btn",
      type: "button",
      onclick: () => pickImage((src) => {
        section.icon = src;
        section.iconOn = true;
        paint();
        scheduleSave();
      }),
    }, [section.icon ? "Заменить" : "Добавить"]),
    h("button", {
      class: "text-btn",
      type: "button",
      onclick: () => {
        section.iconOn = !on;
        paint();
        scheduleSave();
      },
    }, [on ? "Выключить" : "Включить"]),
  ]));
  return field;
}

function sectionColumnControl(page, section) {
  const side = sectionSide(page, section);
  const row = h("div", { class: "move-block" });
  [
    ["left", "Левая", "Левая колонка"],
    ["right", "Правая", "Правая колонка"],
  ].forEach(([value, label, title]) => {
    const current = side === value;
    row.append(h("button", {
      type: "button",
      class: current ? "is-on" : "",
      title: current ? title : "Перенести карточку в " + title.toLowerCase(),
      onclick: () => {
        if (current) return;
        section.column = value;
        paint();
        scheduleSave();
      },
    }, [label]));
  });
  return row;
}

function sectionMoveControl(page, section) {
  const pages = (state.doc && state.doc.pages) || [];
  if (!pages.length) return null;
  const row = h("div", { class: "move-block" });
  pages.forEach((target, index) => {
    const current = target === page;
    row.append(h("button", {
      type: "button",
      class: current ? "is-on" : "",
      title: current ? "Лист " + (index + 1) : "Перенести на лист " + (index + 1),
      onclick: () => {
        if (current) return;
        moveSection(page, section, target);
      },
    }, [String(index + 1)]));
  });
  return row;
}

function moveSection(page, section, target) {
  const index = page.sections.indexOf(section);
  if (index < 0) return;
  section.column = sectionSide(page, section);
  page.sections.splice(index, 1);
  if (!target.sections) target.sections = [];
  target.sections.push(section);
  state.scrollSheet = target.number;
  state.scrollSection = section.id;
  paint();
  scheduleSave();
}

function sectionSide(page, section) {
  if (section.column === "left" || section.column === "right") return section.column;
  return sheetColumns(page).right.includes(section) ? "right" : "left";
}

function sheetIds(section, page, index) {
  if (!section) {
    return {
      mark: "head",
      text: `p${page.number}-lead-${index}`,
      item: (item) => `p${page.number}-lead-${index}-${item}`,
    };
  }
  return {
    mark: section.id,
    text: `blk-${section.id}-${index}`,
    item: (item) => `item-${section.id}-${index}-${item}`,
  };
}

function blockBody(block, page, scope, ids) {
  const mark = ids ? ids.mark : null;
  if (block.type === "list") return listEditor(block, page, scope, ids);
  if (block.type === "image") {
    return figureFrame(state.doc, block, null, null, page);
  }
  const className = block.type === "warning" ? "warning" : block.type === "note" ? "note" : null;
  const placeholder = block.type === "warning" ? "Важное замечание" : block.type === "note" ? "Примечание" : "Текст абзаца";
  return editable("p", className, () => block.text, (value) => { block.text = value; }, placeholder, block, page, null, scope, ids && ids.text, mark);
}

function listEditor(block, page, scope, ids) {
  const wrap = h("div", { class: "list-editor" });
  const ul = h("ul");
  (block.items || []).forEach((item, index) => {
    const text = editable("span", null, () => block.items[index], (value) => { block.items[index] = value; }, "Пункт списка", index === block.items.length - 1 ? block : null, page, null, scope, ids && ids.item(index), ids && ids.mark);
    ul.append(h("li", null, [
      text,
      h("button", {
        class: "text-btn",
        type: "button",
        onclick: () => {
          block.items.splice(index, 1);
          if (!block.items.length) block.items.push("");
          paint();
          scheduleSave();
        },
      }, ["×"]),
    ]));
  });
  wrap.append(ul);
  wrap.append(h("button", {
    class: "text-btn",
    type: "button",
    onclick: () => {
      block.items.push("");
      block._focus = true;
      paint();
      scheduleSave();
    },
  }, ["Пункт"]));
  return wrap;
}

function addBar(list) {
  const add = (type) => {
    if (type === "image") {
      pickImage((src) => {
        list.push({ type: "image", src });
        paint();
        scheduleSave();
      });
      return;
    }
    if (type === "table") {
      list.push({
        type: "table",
        headers: ["Столбец 1", "Столбец 2"],
        rows: [["", ""], ["", ""]],
        _focus: true,
      });
      paint();
      scheduleSave();
      return;
    }
    const block = type === "list" ? { type, items: [""], _focus: true } : { type, text: "", _focus: true };
    list.push(block);
    paint();
    scheduleSave();
  };
  const used = new Set((list || []).map((block) => block && block.type));
  const button = (type, label) => h("button", {
    class: "text-btn" + (used.has(type) ? " is-on" : ""),
    type: "button",
    onclick: () => add(type),
  }, [label]);
  return h("div", { class: "edit-bar" }, [
    button("paragraph", "Абзац"),
    button("list", "Список"),
    button("note", "Примечание"),
    button("warning", "Важно"),
    button("image", "Картинка"),
    button("table", "Таблица"),
  ]);
}

function editable(tag, className, get, set, placeholder, block, page, targets, scope, bind, mark, multiline) {
  const props = { class: className, contenteditable: "true", spellcheck: "true" };
  if (placeholder) props["data-placeholder"] = placeholder;
  if (block && block._focus) {
    props["data-focus"] = "1";
    delete block._focus;
  }
  const bindings = targets || bindSheet(page, get(), null, scope);
  const node = h(tag, props);
  const readValue = () => (multiline ? normalizeLines(node.innerText) : node.textContent);
  const writeValue = (value) => {
    if (multiline) node.innerText = value || "";
    else node.textContent = value || "";
  };
  writeValue(get() || "");
  node.addEventListener("focus", () => {
    highlightSheet(mark);
  });
  if (multiline) {
    node.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      document.execCommand("insertLineBreak");
    });
  }
  node.addEventListener("input", () => {
    const previous = get();
    const value = readValue();
    set(value);
    writeSheet(bindings, previous, value);
    reflectSheet(bind, value);
    scheduleSave();
  });
  node.addEventListener("blur", () => {
    const previous = get();
    const value = multiline
      ? normalizeLines(node.innerText)
      : node.textContent.replace(/\s+/g, " ").trim();
    writeValue(value);
    set(value);
    writeSheet(bindings, previous, value);
    reflectSheet(bind, value);
    scheduleSave();
  });
  return node;
}

function normalizeLines(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}

function tableBlock(key, table, page, scope, list, index, section) {
  const mark = section ? section.id : null;
  const sort = state.sorts[key];
  let rows = table.rows.map((row, index) => ({ row, index }));
  if (state.query) {
    rows = rows.filter((item) => item.row.join(" ").toLowerCase().includes(state.query.toLowerCase())
      || table.headers.join(" ").toLowerCase().includes(state.query.toLowerCase()));
  }
  if (sort) {
    const direction = sort.dir === "desc" ? -1 : 1;
    rows.sort((a, b) => compareCell(a.row[sort.index], b.row[sort.index]) * direction);
  }

  const wrap = h("div", { class: "table-block" });

  const head = h("tr", null, table.headers.map((header, column) => {
    const arrow = sort && sort.index === column ? (sort.dir === "asc" ? " ↑" : " ↓") : "";
    const label = h("span", { contenteditable: "true", spellcheck: "true" }, [header]);
    if (table._focus && column === 0) {
      label.dataset.focus = "1";
      delete table._focus;
    }
    label.addEventListener("click", (event) => event.stopPropagation());
    label.addEventListener("focus", () => highlightSheet(mark));
    label.addEventListener("input", () => {
      table.headers[column] = label.textContent;
      reflectSheet(`th-${key}-${column}`, label.textContent);
      scheduleSave();
    });
    label.addEventListener("blur", () => {
      const value = label.textContent.replace(/\s+/g, " ").trim();
      label.textContent = value;
      table.headers[column] = value;
      reflectSheet(`th-${key}-${column}`, value);
      scheduleSave();
    });
    return h("th", {
      scope: "col",
      onclick: () => {
        const current = state.sorts[key];
        const dir = current && current.index === column && current.dir === "asc" ? "desc" : "asc";
        state.sorts[key] = { index: column, dir };
        paint();
      },
    }, [label, arrow]);
  }));
  const body = h("tbody");
  rows.forEach((item) => {
    const tr = h("tr");
    item.row.forEach((cell, column) => tr.append(h("td", null, [
      cellEditor(item.row, column, page, scope, `td-${key}-${item.index}-${column}`, mark),
    ])));
    if (list) {
      tr.append(h("td", { class: "row-x" }, [h("button", {
        class: "text-btn",
        type: "button",
        onclick: () => {
          if (table.rows.length < 2) return;
          table.rows.splice(item.index, 1);
          paint();
          scheduleSave();
        },
      }, ["×"])]));
    }
    body.append(tr);
  });
  if (!rows.length) body.append(h("tr", null, [h("td", { colspan: String(table.headers.length) }, ["Нет строк по этому отбору."])]));
  wrap.append(h("div", { class: "table-wrap" }, [h("table", null, [h("thead", null, [head]), body])]));
  if (list) {
    const grow = (kind) => {
      if (kind === "row") table.rows.push(table.headers.map(() => ""));
      if (kind === "column") {
        table.headers.push("Столбец " + (table.headers.length + 1));
        table.rows.forEach((row) => row.push(""));
      }
      paint();
      scheduleSave();
    };
    wrap.append(h("div", { class: "edit-bar" }, [
      h("button", { class: "text-btn", type: "button", onclick: () => grow("row") }, ["Строка"]),
      h("button", { class: "text-btn", type: "button", onclick: () => grow("column") }, ["Столбец"]),
      h("button", { class: "text-btn", type: "button", onclick: () => {
        list.splice(index, 1);
        paint();
        scheduleSave();
      } }, ["Удалить"]),
    ]));
  }
  return wrap;
}

function cellEditor(row, index, page, scope, bind, mark) {
  const bindings = bindSheet(page, row[index], row, scope);
  const node = h("div", { contenteditable: "true", spellcheck: "true" });
  node.textContent = row[index] || "";
  node.addEventListener("focus", () => {
    highlightSheet(mark);
  });
  node.addEventListener("input", () => {
    const previous = row[index];
    row[index] = node.textContent;
    writeSheet(bindings, previous, node.textContent);
    reflectSheet(bind, node.textContent);
    scheduleSave();
  });
  node.addEventListener("blur", () => {
    const previous = row[index];
    const value = node.textContent.replace(/\s+/g, " ").trim();
    node.textContent = value;
    row[index] = value;
    writeSheet(bindings, previous, value);
    reflectSheet(bind, value);
    scheduleSave();
  });
  return node;
}

function labelBindings(doc, index) {
  const bindings = [];
  (doc.pages || []).forEach((page) => {
    const verticals = (page.layout || [])
      .filter((block) => block.type === "text" && block.vertical)
      .sort((a, b) => a.x - b.x || a.y - b.y);
    const target = verticals[index];
    if (!target) return;
    bindings.push({ page, id: target.id, mode: "whole", anchor: doc.labels[index] });
  });
  return bindings;
}

function bindSheet(page, value, hint, scope) {
  if (scope && scope.added) return [];
  const block = locateSheetBlock(page, value, hint, scope);
  if (!block) return [];
  if (hint) return [{ page, id: block.id, mode: "row", row: hint, originals: hint.slice() }];
  const mode = normText(block.text) === normText(value) ? "whole" : "span";
  return [{ page, id: block.id, mode, anchor: value }];
}

function locateSheetBlock(page, value, hint, scope) {
  const found = findSheetBlock(page, value, hint, scope);
  if (found || !scope || !scope.length) return found;
  return findSheetBlock(page, value, hint, null);
}

function findSheetBlock(page, value, hint, scope) {
  const from = normText(value);
  if (!page || !from) return null;
  const texts = ((scope && scope.length ? scope : page.layout) || []).filter((block) => block && block.type === "text");
  const exact = texts.filter((block) => normText(block.text) === from);
  if (exact.length === 1) return exact[0];
  if (hint) {
    const ranked = texts
      .map((block) => ({ block, score: rowFit(block.text, hint) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);
    if (ranked.length && (!ranked[1] || ranked[0].score > ranked[1].score)) return ranked[0].block;
  }
  const spanned = texts.filter((block) => hasSheetSpan(block.text, value));
  if (spanned.length === 1) return spanned[0];
  if (!hint && spanned.length > 1) {
    spanned.sort((a, b) => normText(a.text).length - normText(b.text).length);
    if (normText(spanned[0].text).length < normText(spanned[1].text).length) return spanned[0];
  }
  return null;
}

function rowFit(text, row) {
  const cells = row.map((cell) => normText(cell)).filter(Boolean).sort((a, b) => b.length - a.length);
  const rest = normText(text);
  let score = 0;
  cells.forEach((cell) => {
    if (rest.includes(cell)) {
      score += cell.length;
      return;
    }
    if (cell.length < 24) return;
    let length = Math.min(cell.length, 80);
    while (length >= 24 && !rest.includes(cell.slice(0, length))) length -= 1;
    if (length >= 24) score += 500 + length;
  });
  return score;
}

function writeSheet(bindings, previous, next) {
  (bindings || []).forEach((binding) => {
    const page = binding.page;
    const block = (page.layout || []).find((item) => item.id === binding.id);
    if (!block) return;
    let updated = binding.mode === "whole"
      ? next
      : binding.mode === "row"
        ? renderRowBlock(block, binding.row, binding.originals)
        : replaceLoose(block.text, binding.anchor || previous, next);
    if (binding.mode === "span" && updated === block.text) updated = replaceLoose(block.text, previous, next);
    if (updated === block.text && binding.mode === "span") return;
    if (binding.mode === "whole") updated = keepMarker(block.original, updated);
    if (block.original && normText(updated) === normText(block.original)) updated = block.original;
    block.text = updated;
    if (binding.mode === "span" || binding.mode === "whole") binding.anchor = next;
  });
}

function renderRowBlock(block, row, originals) {
  const source = block.original || block.text;
  if (!originals || originals.every((value, index) => normText(row[index]) === normText(value))) return source;
  const order = originals
    .map((value, index) => ({ index, value }))
    .sort((a, b) => normText(b.value).length - normText(a.value).length);
  return order.reduce((text, item) => {
    if (normText(row[item.index]) === normText(item.value)) return text;
    const others = originals.filter((_, index) => index !== item.index);
    return replaceSplit(text, item.value, row[item.index], others);
  }, source);
}

function replaceSplit(text, previous, next, others) {
  const exact = replaceSheetText(text, previous, next);
  if (exact !== text) return exact;
  const from = normText(previous);
  if (!from) return text;
  const lines = String(text || "").split("\n");
  const index = lines.findIndex((line) => {
    const piece = normText(line);
    return piece.length > 12 && from.startsWith(piece);
  });
  if (index < 0) return text;
  const foreign = (others || []).map((item) => normText(item)).filter((item) => item && item !== from);
  const kept = [];
  let placed = false;
  lines.forEach((line, lineIndex) => {
    const piece = normText(line);
    const foreignLine = foreign.some((item) => item === piece || (piece && item.includes(piece) && piece.length <= item.length));
    const belongs = !foreignLine && (lineIndex === index || (piece && from.includes(piece)));
    if (!belongs) {
      kept.push(line);
      return;
    }
    if (!placed) {
      kept.push(next);
      placed = true;
    }
  });
  return kept.join("\n");
}

function replaceLoose(text, previous, next) {
  const exact = replaceSheetText(text, previous, next);
  if (exact !== text) return exact;
  const from = normText(previous);
  if (!from) return text;
  const lines = String(text || "").split("\n");
  const index = lines.findIndex((line) => {
    const piece = normText(line);
    return piece.length > 12 && from.startsWith(piece);
  });
  if (index < 0) return text;
  let end = index;
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    const piece = normText(lines[cursor]);
    if (!piece) continue;
    if (from.includes(piece)) {
      end = cursor;
      continue;
    }
    break;
  }
  const copy = lines.slice();
  copy.splice(index, end - index + 1, next);
  return copy.join("\n");
}

function replaceSheetImage(page, previous, next) {
  const sheet = document.getElementById("sheet-" + page.number);
  if (!sheet || !previous || previous === next) return;
  const needle = previous.split("/").pop();
  sheet.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") || "";
    if (src.includes(needle)) img.src = media(state.doc, next);
  });
}

function syncSheetImage(page, previous, next) {
  if (!page || !previous || previous === next) return;
  (page.layout || []).forEach((block) => {
    if (block.type !== "image") return;
    if (block.src !== previous && block.originalSrc !== previous) return;
    block.src = next;
  });
}

function textMatches(text, token) {
  const from = normText(token);
  if (!from) return false;
  const whole = normText(text);
  if (whole === from || whole.includes(from)) return true;
  return String(text || "").split("\n").some((line) => normText(line) === from)
    || whole.split(" ").includes(from);
}

function hasSheetSpan(text, previous) {
  return replaceSheetText(text, previous, "\u0000") !== text;
}

function replaceSheetText(text, previous, next) {
  const from = normText(previous);
  if (!from) return text;
  if (normText(text) === from) return next;
  const lines = String(text || "").split("\n");
  for (let start = 0; start < lines.length; start += 1) {
    let acc = "";
    for (let end = start; end < lines.length; end += 1) {
      acc = acc ? acc + " " + lines[end].trim() : lines[end].trim();
      if (normText(acc) === from) {
        const copy = lines.slice();
        copy.splice(start, end - start + 1, next);
        return copy.join("\n");
      }
      if (normText(acc).length > from.length) break;
    }
  }
  const parts = String(text || "").split(/(\s+)/);
  let done = false;
  const replaced = parts.map((part) => {
    if (!done && normText(part) === from) {
      done = true;
      return next;
    }
    return part;
  }).join("");
  return done ? replaced : text;
}

function normText(value) {
  return String(value || "")
    .replace(/\u00ad/g, "")
    .replace(/-\s+/g, "")
    .replace(/[•·●]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function syncRegions(page) {
  if (!page.layout) page.layout = [];
  const ids = new Set(page.layout.map((block) => block.id));
  const valid = page.regions
    && page.regions.length
    && page.regions.every((region) => (region.blockIds || []).every((id) => ids.has(id)));
  if (!valid) page.regions = buildRegions(page);
  return page.regions;
}

function sectionMembers(page, section) {
  if (section && section.added) return { added: true };
  syncRegions(page);
  const region = (page.regions || []).find((item) => item.id === section.id);
  if (!region) return null;
  const byId = new Map((page.layout || []).map((block) => [block.id, block]));
  const members = region.blockIds.map((id) => byId.get(id)).filter(Boolean);
  return members.length ? members : null;
}

function buildRegions(page) {
  const layout = page.layout || [];
  const sections = page.sections || [];
  const partLists = sections.map(sectionParts);
  const assigned = new Map();
  layout.forEach((block) => {
    if (block.type !== "text" || block.vertical) return;
    const text = normText(block.text);
    let best = -1;
    let bestScore = 0;
    let second = 0;
    partLists.forEach((list, index) => {
      if (sections[index].added) return;
      const score = textScore(text, list);
      if (score > bestScore) {
        second = bestScore;
        bestScore = score;
        best = index;
      } else if (score > second) second = score;
    });
    if (best >= 0 && bestScore >= 500 && bestScore > second) assigned.set(block.id, best);
  });
  const boxes = () => sections.map((_, index) => {
    const members = layout.filter((block) => assigned.get(block.id) === index);
    return members.length ? unionBox(members) : null;
  });
  let changed = true;
  while (changed) {
    changed = false;
    const current = boxes();
    layout.forEach((block) => {
      if (block.type !== "text" || block.vertical || assigned.has(block.id)) return;
      const hits = [];
      current.forEach((box, index) => {
        if (box && centerInside(block, box, 14)) hits.push(index);
      });
      if (hits.length === 1) {
        assigned.set(block.id, hits[0]);
        changed = true;
      }
    });
  }
  const used = new Set();
  const regions = [];
  sections.forEach((section, index) => {
    const members = layout.filter((block) => assigned.get(block.id) === index);
    if (!members.length) return;
    members.forEach((block) => used.add(block.id));
    const box = padBox(unionBox(members));
    regions.push({
      id: section.id,
      kind: "section",
      title: section.title || "",
      blockIds: members.map((block) => block.id),
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      origin: { x: box.x, y: box.y, w: box.w, h: box.h },
    });
  });
  return regions;
}

function sectionParts(section) {
  const parts = [section.title];
  (section.blocks || []).forEach((block) => {
    if (block.text) parts.push(block.text);
    (block.items || []).forEach((item) => parts.push(item));
    (block.headers || []).forEach((item) => parts.push(item));
    (block.rows || []).forEach((row) => row.forEach((cell) => parts.push(cell)));
  });
  return parts.map(normText).filter(Boolean);
}

function textScore(text, parts) {
  if (!text) return 0;
  let best = 0;
  parts.forEach((part) => {
    if (!part) return;
    if (text === part) best = Math.max(best, 2000 + part.length);
    else if (part.includes(text) && text.length >= 10) best = Math.max(best, 500 + text.length);
    else if (text.includes(part) && part.length >= 10) best = Math.max(best, 500 + part.length);
  });
  return best;
}

function unionBox(blocks) {
  const x0 = Math.min(...blocks.map((box) => box.x));
  const y0 = Math.min(...blocks.map((box) => box.y));
  const x1 = Math.max(...blocks.map((box) => box.x + box.w));
  const y1 = Math.max(...blocks.map((box) => box.y + box.h));
  return { x: round1(x0), y: round1(y0), w: round1(x1 - x0), h: round1(y1 - y0) };
}

function padBox(box) {
  return {
    x: round1(box.x - 8),
    y: round1(box.y - 14),
    w: round1(box.w + 11),
    h: round1(box.h + 18),
  };
}

function centerInside(block, box, margin) {
  const cx = block.x + block.w / 2;
  const cy = block.y + block.h / 2;
  return cx >= box.x - margin && cx <= box.x + box.w + margin && cy >= box.y - margin && cy <= box.y + box.h + margin;
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function reflectSheet(bind, value) {
  if (!bind) return;
  const text = value == null ? "" : String(value);
  document.querySelectorAll(`#pane-sheet [data-bind="${CSS.escape(bind)}"]`).forEach((node) => {
    if (node.textContent !== text) node.textContent = text;
    if (!bind.startsWith("sec-")) return;
    const section = node.closest(".sheet-sec");
    if (!section) return;
    const hasBlocks = section.querySelector("p, ul, table, .sheet-inline");
    section.classList.toggle("is-empty", !text.trim() && !hasBlocks);
  });
}

function highlightSheet(mark) {
  document.querySelectorAll("#pane-sheet .is-on").forEach((node) => node.classList.remove("is-on"));
  if (!mark) return;
  const selector = mark === "head"
    ? "#pane-sheet .sheet-head"
    : mark === "nav"
      ? "#pane-sheet .sheet-nav"
      : mark === "foot"
        ? "#pane-sheet .sheet-foot"
        : `#pane-sheet [data-section="${CSS.escape(mark)}"]`;
  document.querySelectorAll(selector).forEach((node) => node.classList.add("is-on"));
}

function sheetPage(doc, page) {
  const index = Math.max(0, doc.pages.indexOf(page));
  const article = h("article", { class: "sheet", id: "sheet-" + page.number });
  article.append(h("div", { class: "sheet-tools" }, [
    h("span", null, ["Лист " + (index + 1)]),
    h("button", { class: "text-btn", type: "button", onclick: () => removeSheet(doc, page) }, ["Удалить"]),
  ]));
  const scaler = h("div", { class: "sheet-scale" });
  const box = sheetBox(doc, page);
  scaler.append(box);
  article.append(scaler);
  const fit = () => {
    if (exportSheet) {
      box.style.transform = "none";
      scaler.style.width = page.width + "px";
      scaler.style.height = page.height + "px";
      return;
    }
    const width = article.clientWidth;
    if (!width) return;
    const scale = Math.min(width / page.width, 1.2);
    box.style.transform = `scale(${scale})`;
    scaler.style.width = (page.width * scale) + "px";
    scaler.style.height = (page.height * scale) + "px";
  };
  const observer = new ResizeObserver(fit);
  observer.observe(article);
  sheetObservers.push(observer);
  requestAnimationFrame(fit);
  return article;
}

function sheetBox(doc, page) {
  const navW = doc.navWidth || 64.8;
  const navBar = doc.navBar || 317.8;
  const navQr = doc.navQr || 61.2;
  const box = h("div", { class: "sheet-page" });
  box.style.width = page.width + "px";
  box.style.height = page.height + "px";
  box.append(sheetNav(doc, page, navW, navBar, navQr), sheetBody(doc, page, navW));
  return box;
}

function navWidths(doc) {
  const column = doc.navWidth || 64.8;
  const side = Math.min(doc.navSideW || column, column);
  return { column, side: Math.max(28, side) };
}

function addNavHandles(node, kind) {
  const height = h("i", { class: "handle handle-nav-h", title: "Высота" });
  height.addEventListener("pointerdown", (event) => resizeNav(event, node, kind, "height"));
  node.append(height);
}

function addNavWidthHandle(nav) {
  const width = h("i", { class: "handle handle-nav-w", title: "Ширина" });
  width.addEventListener("pointerdown", (event) => resizeNav(event, nav, "side", "width"));
  nav.append(width);
}

function resizeNav(event, node, kind, axis) {
  const doc = state.doc;
  const sheet = node.closest(".sheet-page");
  const pageWidth = sheet.offsetWidth;
  const pageHeight = sheet.offsetHeight;
  const scale = pageScale(sheet, { width: pageWidth, height: pageHeight });
  const nav = node.classList.contains("sheet-nav") ? node : node.parentElement;
  const brand = nav.querySelector(".nav-brand");
  const start = {
    x: event.clientX,
    y: event.clientY,
    w: brand.offsetWidth,
    column: nav.offsetWidth,
    h: node.offsetHeight,
    qr: nav.querySelector(".nav-qr").offsetHeight,
    brand: brand.offsetHeight,
  };
  node.classList.add("is-on");
  trackPointer(event, (ev) => {
    const dx = (ev.clientX - start.x) * scale.x;
    const dy = (ev.clientY - start.y) * scale.y;
    if (axis === "width") {
      const next = clamp(Math.round(start.w - dx), 28, start.column);
      doc.navSideW = next;
      delete doc.navBrandW;
      delete doc.navTopicW;
    } else if (kind === "brand") {
      const next = clamp(Math.round(start.h + dy), 80, pageHeight - start.qr - 80);
      doc.navBar = next;
    } else {
      const nextQr = clamp(Math.round(start.qr - dy), 40, pageHeight - start.brand - 80);
      doc.navQr = nextQr;
    }
    applyNavBox(doc);
  }, () => {
    node.classList.remove("is-on");
    scheduleSave();
  });
}

function applyNavBox(doc) {
  const widths = navWidths(doc);
  document.querySelectorAll(".sheet-nav").forEach((nav) => {
    nav.style.width = widths.column + "px";
    nav.style.flexBasis = widths.column + "px";
    const brand = nav.querySelector(".nav-brand");
    const topic = nav.querySelector(".nav-topic");
    const qr = nav.querySelector(".nav-qr");
    const handle = nav.querySelector(":scope > .handle-nav-w");
    if (brand) {
      brand.style.width = widths.side + "px";
      if (doc.navBar) {
        brand.style.height = doc.navBar + "px";
        brand.style.flexBasis = doc.navBar + "px";
      }
      placeBrandText(brand, widths.side, doc);
    }
    if (topic) topic.style.width = widths.side + "px";
    if (handle) handle.style.left = Math.max(0, widths.column - widths.side) + "px";
    if (qr && doc.navQr) {
      qr.style.height = doc.navQr + "px";
      qr.style.flexBasis = doc.navQr + "px";
    }
  });
}

function placeBrandText(node, width, doc) {
  const ratio = doc._brandLogo;
  if (ratio) node.style.setProperty("--brand-logo", (width * ratio) + "px");
  if (!doc.navBrand || doc._brandLogo != null || doc._brandLogoPending) return;
  doc._brandLogoPending = true;
  const image = new Image();
  image.onload = () => {
    doc._brandLogo = brandLogoRatio(image);
    delete doc._brandLogoPending;
    document.querySelectorAll(".nav-brand").forEach((item) => {
      const itemWidth = parseFloat(item.style.width) || item.offsetWidth;
      item.style.setProperty("--brand-logo", (itemWidth * doc._brandLogo) + "px");
    });
  };
  image.src = media(doc, doc.navBrand);
}

function brandLogoRatio(image) {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  let top = height;
  for (let y = 0; y < height && top === height; y += 1) {
    for (let x = 0; x < width; x += 2) {
      const index = (y * width + x) * 4;
      const red = data[index];
      const green = data[index + 1];
      const blue = data[index + 2];
      if (!(blue > 180 && green > 120 && red < 90)) {
        top = y;
        break;
      }
    }
  }
  return width ? (height - top) / width : 0;
}

function sheetNav(doc, page, navW, navBar, navQr) {
  const widths = navWidths(doc);
  const nav = h("aside", { class: "sheet-nav" });
  nav.style.width = widths.column + "px";
  nav.style.flexBasis = widths.column + "px";
  const brand = h("div", { class: "nav-brand nav-resize" });
  brand.style.width = widths.side + "px";
  brand.style.height = navBar + "px";
  brand.style.flexBasis = navBar + "px";
  if (doc.navBrand) {
    brand.style.backgroundImage = `url("${media(doc, doc.navBrand)}")`;
  } else {
    brand.classList.add("is-blank");
    brand.addEventListener("click", (event) => {
      if (event.target.closest(".handle")) return;
      pickImage((src) => {
        doc.navBrand = src;
        paint();
        scheduleSave();
      });
    });
  }
  placeBrandText(brand, widths.side, doc);
  const brandText = h("div", { class: "nav-v" }, [
    h("span", { "data-bind": "label-0" }, [doc.labels[0] || ""]),
  ]);
  applyLabelStyle(brandText, labelStyle(doc, 0));
  brand.append(brandText);
  addNavHandles(brand, "brand");
  const topicText = h("div", { class: "nav-v" }, [
    h("span", { "data-bind": "label-1" }, [doc.labels[1] || ""]),
  ]);
  applyLabelStyle(topicText, labelStyle(doc, 1));
  const topic = h("div", { class: "nav-topic nav-resize" }, [topicText]);
  topic.style.width = widths.side + "px";
  addNavHandles(topic, "topic");
  const qr = (page.figures || []).find(isQr);
  const qrBox = h("div", { class: "nav-qr" });
  qrBox.style.height = navQr + "px";
  qrBox.style.flexBasis = navQr + "px";
  if (qr && qr.src) {
    const image = h("img", { src: media(doc, qr.src), alt: "QR" });
    if (qr.href) {
      const link = h("a", { href: qr.href, target: "_blank", rel: "noopener" });
      link.append(image);
      qrBox.append(link);
    } else qrBox.append(image);
  } else qrBox.append(h("span", { class: "nav-qr-slot" }, ["QR"]));
  nav.append(brand, topic, qrBox);
  addNavWidthHandle(nav);
  const handle = nav.querySelector(":scope > .handle-nav-w");
  if (handle) handle.style.left = Math.max(0, widths.column - widths.side) + "px";
  return nav;
}

function sheetBody(doc, page, navW) {
  const body = h("div", { class: "sheet-body" });
  const family = docFontFamily(doc);
  if (family) body.style.fontFamily = `"${family}", Arial, "Helvetica Neue", sans-serif`;
  body.append(sheetHead(doc, page), sheetMain(doc, page, navW), sheetFoot(doc));
  return body;
}

function sheetHead(doc, page) {
  const head = h("header", { class: "sheet-head" });
  const split = headSplit(doc);
  head.style.setProperty("--head-split", (split * 100) + "%");
  const continued = (doc.pages || []).indexOf(page) > 0;
  if (continued) head.classList.add("is-continued");
  const left = h("div", { class: "head-left" });
  if (doc.logo) left.append(logoFrame(doc, page));
  else left.append(emptyLogoFrame(doc));
  const titleProps = { class: "sheet-title", "data-bind": "title" };
  const subProps = { class: "sheet-sub", "data-bind": "subtitle" };
  if (doc.template && !doc.title) titleProps["data-placeholder"] = "Заголовок";
  if (doc.template && !(page.subtitle || doc.subtitle)) subProps["data-placeholder"] = "Описание";
  left.append(h("h2", titleProps, [doc.title || ""]));
  left.append(h("p", subProps, [page.subtitle || doc.subtitle || ""]));
  (doc.meta || []).forEach((item, index) => {
    if (!isTu(item)) return;
    const number = tuNumber(item);
    const props = { class: "sheet-tu", "data-bind": "meta-" + index };
    if (doc.template && !number) props["data-placeholder"] = "ТУ";
    left.append(h("p", props, [number ? tuLabel(item) : ""]));
  });
  if (!continued) {
    page.lead.forEach((block, index) => {
      const node = renderLead(doc, page, block, index);
      if (node) left.append(node);
    });
  }
  const right = h("div", { class: "head-right" });
  const slots = metaSlots(doc);
  const figure = heroFigure(page);
  const hasImage = !!(figure && figure.src);
  const wide = !continued && figure && figure.w > page.width * 0.62;
  const banner = (continued && hasImage) || wide;
  const leadBlocks = continued ? (page.lead || []) : [];
  if (slots.name >= 0) {
    const docBlock = h("div", { class: "sheet-docblock" }, [
      h("p", { class: "sheet-docname", "data-bind": "meta-" + slots.name }, [doc.meta[slots.name]]),
      h("i", { class: "sheet-rule" }),
    ]);
    right.append(docBlock);
  } else if (!banner) {
    right.append(h("i", { class: "sheet-rule" }));
  }
  if (figure && !continued && !wide) right.append(heroFrame(doc, page, figure, false));
  head.append(left, headGutter(doc, head), right);
  if (banner) {
    head.classList.add("is-banner");
    head.append(heroFrame(doc, page, figure, true));
  }
  if (leadBlocks.length) {
    const lead = h("div", { class: "head-lead" });
    leadBlocks.forEach((block, index) => {
      const node = renderLead(doc, page, block, index);
      if (node) lead.append(node);
    });
    if (lead.childElementCount) {
      head.classList.add("has-lead");
      head.append(lead);
    }
  }
  addHeadHeightHandle(head, page);
  applyHeadBox(doc, head);
  return head;
}

function headSplit(doc) {
  const value = Number(doc.headSplit);
  return Number.isFinite(value) ? clamp(value, 0.24, 0.76) : 0.5;
}

function headGutter(doc, head) {
  const gutter = h("div", { class: "head-gutter", title: "Ширина колонок шапки" });
  gutter.addEventListener("pointerdown", (event) => {
    const bounds = head.getBoundingClientRect();
    head.classList.add("is-on");
    trackPointer(event, (ev) => {
      const ratio = clamp((ev.clientX - bounds.left) / bounds.width, 0.24, 0.76);
      doc.headSplit = ratio;
      applyHeadBox(doc);
    }, () => {
      head.classList.remove("is-on");
      scheduleSave();
    });
  });
  return gutter;
}

function addHeadHeightHandle(head, page) {
  const height = h("i", { class: "handle handle-head-h", title: "Высота шапки" });
  height.addEventListener("pointerdown", (event) => resizeHeadHeight(event, head, page));
  head.append(height);
}

function resizeHeadHeight(event, head, page) {
  const doc = state.doc;
  const sheet = head.closest(".sheet-page");
  const scale = pageScale(sheet, page);
  const start = { y: event.clientY, h: head.offsetHeight };
  head.classList.add("is-on");
  trackPointer(event, (ev) => {
    const dy = (ev.clientY - start.y) * scale.y;
    doc.headH = clamp(Math.round(start.h + dy), 48, Math.round(page.height * 0.55));
    applyHeadBox(doc);
  }, () => {
    head.classList.remove("is-on");
    scheduleSave();
  });
}

function applyHeadBox(doc, root) {
  const split = headSplit(doc);
  const nodes = root ? [root] : [...document.querySelectorAll(".sheet-head")];
  nodes.forEach((head) => {
    const compact = head.classList.contains("is-continued")
      && !head.classList.contains("is-banner")
      && !head.classList.contains("has-lead");
    head.style.minHeight = !compact && doc.headH ? doc.headH + "px" : "";
    head.style.setProperty("--head-split", (split * 100) + "%");
  });
}

function emptyLogoFrame(doc) {
  const frame = h("button", {
    class: "logo-resize is-empty-slot",
    type: "button",
    onclick: () => pickImage((src) => {
      doc.logo = src;
      paint();
      scheduleSave();
    }),
  }, ["Логотип"]);
  return frame;
}

function heroFrame(doc, page, figure, wide) {
  const frame = h("div", { class: "hero-frame " + (wide ? "sheet-banner" : "sheet-hero") });
  if (!figure.src) {
    frame.classList.add("is-empty-slot");
    frame.append(h("button", {
      class: "text-btn",
      type: "button",
      onclick: () => pickImage((src) => {
        figure.src = src;
        paint();
        scheduleSave();
      }),
    }, ["Изображение"]));
    return frame;
  }
  if (figure.displayW) {
    frame.style.width = figure.displayW + "px";
    frame.classList.add("is-sized");
  }
  frame.append(h("img", { src: media(doc, figure.src), alt: "" }));
  addResizeHandles(frame, (event, corner) => resizeHero(event, page, figure, frame, corner));
  return frame;
}

function logoFrame(doc, page) {
  const frame = h("div", { class: "logo-resize" });
  if (doc.logoH) frame.style.height = doc.logoH + "px";
  frame.append(h("img", { class: "sheet-logo", src: media(doc, doc.logo), alt: "" }));
  addResizeHandles(frame, (event, corner) => resizeLogo(event, page, frame, corner));
  return frame;
}

function addResizeHandles(frame, onResize) {
  ["nw", "ne", "sw", "se"].forEach((corner) => {
    const handle = h("i", { class: "handle handle-" + corner, title: "Изменить размер" });
    handle.addEventListener("pointerdown", (event) => onResize(event, corner));
    frame.append(handle);
  });
}

function resizeHero(event, page, figure, frame, corner) {
  const body = frame.closest(".sheet-body");
  frame.style.height = "";
  frame.classList.add("is-sized");
  resizeRatio(event, page, frame, corner, {
    minW: 64,
    minH: 36,
    maxW: Math.max(80, body.clientWidth),
    maxH: Math.round(page.height * 0.48),
  }, (width) => {
    figure.displayW = width;
    delete figure.displayH;
    frame.style.width = width + "px";
    frame.style.height = "";
  });
}

function resizeLogo(event, page, frame, corner) {
  const doc = state.doc;
  const host = frame.closest(".head-left");
  resizeRatio(event, page, frame, corner, {
    minW: 28,
    minH: 16,
    maxW: Math.max(48, host.clientWidth),
    maxH: Math.round(page.height * 0.22),
  }, (_width, height) => {
    doc.logoH = height;
    frame.style.height = height + "px";
  });
}

function resizeRatio(event, page, frame, corner, limits, apply) {
  const sheet = frame.closest(".sheet-page");
  const scale = pageScale(sheet, page);
  const img = frame.querySelector("img");
  const ratio = img && img.naturalWidth && img.naturalHeight
    ? img.naturalWidth / img.naturalHeight
    : frame.offsetWidth / Math.max(frame.offsetHeight, 1);
  const start = { x: event.clientX, y: event.clientY, w: frame.offsetWidth, h: frame.offsetHeight };
  frame.classList.add("is-on");
  trackPointer(event, (ev) => {
    let dw = (ev.clientX - start.x) * scale.x;
    let dh = (ev.clientY - start.y) * scale.y;
    if (corner.includes("w")) dw = -dw;
    if (corner.includes("n")) dh = -dh;
    const byWidth = start.w + dw;
    const byHeight = (start.h + dh) * ratio;
    const width = Math.abs(dw) >= Math.abs(dh) ? byWidth : byHeight;
    const minW = Math.max(limits.minW, limits.minH * ratio);
    const maxW = Math.max(minW, Math.min(limits.maxW, limits.maxH * ratio));
    const next = clamp(Math.round(width), Math.round(minW), Math.round(maxW));
    apply(next, Math.max(1, Math.round(next / ratio)));
  }, () => {
    frame.classList.remove("is-on");
    scheduleSave();
  });
}

function metaSlots(doc) {
  const items = doc.meta || [];
  let name = items.findIndex((item) => /техническ/i.test(item || ""));
  if (name < 0) name = items.findIndex((item) => !isTu(item));
  return { name };
}

function heroFigure(page) {
  return (page.figures || []).filter((figure) => !isQr(figure)).sort((a, b) => b.w * b.h - a.w * a.h)[0] || null;
}

function renderLead(doc, page, block, index) {
  const key = `p${page.number}-lead-${index}`;
  if (block.type === "list") {
    return h("ul", { class: "sheet-lead" }, (block.items || []).map((item, itemIndex) => h("li", {
      "data-bind": `${key}-${itemIndex}`,
    }, [item])));
  }
  if (block.type === "image") {
    if (!block.src) return null;
    return h("img", { class: "sheet-inline", src: media(doc, block.src), alt: "" });
  }
  if (block.type === "table") return sheetTable({ id: `p${page.number}-lead` }, index, block);
  const className = block.type === "note" ? "sheet-lead is-note"
    : block.type === "warning" ? "sheet-lead is-warn"
      : "sheet-lead";
  return h("p", { class: className, "data-bind": key }, [block.text || ""]);
}

function sheetMain(doc, page, navW) {
  const split = page.split || inferSplit(page, navW);
  const main = h("div", { class: "sheet-main" });
  main.style.setProperty("--split", (split * 100) + "%");
  const columns = sheetColumns(page);
  main.append(
    sheetColumn("sheet-col left", columns.left, doc),
    sheetGutter(page, main, navW),
    sheetColumn("sheet-col right", columns.right, doc),
  );
  return main;
}

function sheetColumn(className, sections, doc) {
  const body = h("div", { class: "sheet-col-body" }, sections.map((section) => sheetSection(doc, section)));
  const col = h("div", { class: className }, [body]);
  mountColumnScroll(col, body);
  return col;
}

function mountColumnScroll(col, body) {
  const bar = h("div", { class: "sheet-scroll", "aria-hidden": "true" });
  const thumb = h("i");
  bar.append(thumb);
  col.append(bar);
  const placeThumb = () => {
    if (!col.classList.contains("is-over")) return;
    const overflow = body.scrollHeight - body.clientHeight;
    const view = bar.clientHeight || body.clientHeight;
    const thumbH = Math.max(24, Math.round(view * (body.clientHeight / Math.max(body.scrollHeight, 1))));
    const maxTop = Math.max(view - thumbH, 0);
    const top = overflow > 0 ? (body.scrollTop / overflow) * maxTop : 0;
    thumb.style.height = thumbH + "px";
    thumb.style.transform = "translateY(" + top + "px)";
  };
  const sync = () => {
    if (col.classList.contains("is-over")) col.classList.remove("is-over");
    const overflow = body.scrollHeight - body.clientHeight;
    col.classList.toggle("is-over", overflow > 2);
    placeThumb();
  };
  body.addEventListener("scroll", placeThumb, { passive: true });
  const observer = new ResizeObserver(sync);
  observer.observe(col);
  observer.observe(body);
  body.querySelectorAll(".sheet-sec").forEach((section) => observer.observe(section));
  sheetObservers.push(observer);
  requestAnimationFrame(sync);
  bar.addEventListener("pointerdown", (event) => {
    const scale = () => {
      const box = bar.getBoundingClientRect();
      return box.height / Math.max(bar.offsetHeight, 1);
    };
    const place = (clientY, anchor) => {
      const box = bar.getBoundingClientRect();
      const local = (clientY - box.top) / scale() - anchor;
      const maxTop = Math.max(bar.clientHeight - thumb.offsetHeight, 1);
      const ratio = clamp(local / maxTop, 0, 1);
      body.scrollTop = ratio * Math.max(body.scrollHeight - body.clientHeight, 0);
    };
    const onThumb = event.target === thumb;
    const anchor = onThumb
      ? (event.clientY - thumb.getBoundingClientRect().top) / scale()
      : thumb.offsetHeight / 2;
    place(event.clientY, anchor);
    trackPointer(event, (ev) => place(ev.clientY, anchor), () => {});
  });
}

function sheetGutter(page, main, navW) {
  const gutter = h("div", { class: "sheet-gutter", title: "Ширина колонок" });
  gutter.addEventListener("pointerdown", (event) => {
    const bounds = main.getBoundingClientRect();
    trackPointer(event, (ev) => {
      const ratio = clamp((ev.clientX - bounds.left) / bounds.width, 0.24, 0.76);
      page.split = ratio;
      main.style.setProperty("--split", (ratio * 100) + "%");
    }, () => scheduleSave());
  });
  gutter.dataset.nav = String(navW);
  return gutter;
}

function inferCut(page) {
  const regions = (page.regions || []).filter((region) => region.kind === "section");
  if (regions.length < 2) return page.width * 0.5;
  const edges = regions.map((region) => region.x).sort((a, b) => a - b);
  let gap = 0;
  let cut = page.width * 0.5;
  for (let index = 1; index < edges.length; index += 1) {
    const delta = edges[index] - edges[index - 1];
    if (delta > gap) {
      gap = delta;
      cut = edges[index];
    }
  }
  return cut;
}

function inferSplit(page, navW) {
  const content = Math.max(page.width - navW, 1);
  return clamp((inferCut(page) - navW) / content, 0.24, 0.76);
}

function sheetColumns(page) {
  const cut = inferCut(page);
  const left = [];
  const right = [];
  (page.sections || []).forEach((section, index) => {
    const region = (page.regions || []).find((item) => item.id === section.id);
    const side = section.column === "left" || section.column === "right"
      ? section.column
      : region && region.x >= cut - 6 ? "right" : "left";
    const bucket = side === "right" ? right : left;
    const stored = Number(section.y);
    bucket.push({ section, y: Number.isFinite(stored) ? stored : (region ? region.y : 100000 + index) });
  });
  left.sort((a, b) => a.y - b.y);
  right.sort((a, b) => a.y - b.y);
  return { left: left.map((item) => item.section), right: right.map((item) => item.section) };
}

function sheetSection(doc, section) {
  const titled = (section.title || "").trim();
  const filled = (section.blocks || []).length > 0;
  const node = h("section", {
    class: "sheet-sec" + (titled || filled ? "" : " is-empty") + (section.slot && !titled && !filled ? " is-slot" : ""),
    "data-section": section.id,
  });
  const title = h("h3");
  if (sectionIconOn(section)) {
    if (section.icon) title.append(h("img", { src: media(doc, section.icon), alt: "" }));
    else title.append(h("span", { class: "sheet-mark" }));
  }
  title.append(h("span", { "data-bind": "sec-" + section.id }, [section.title || ""]));
  node.append(title);
  (section.blocks || []).forEach((block, index) => node.append(renderSheetBlock(doc, section, block, index)));
  return node;
}

function renderSheetBlock(doc, section, block, index) {
  if (block.type === "list") {
    return h("ul", null, (block.items || []).map((item, itemIndex) => h("li", {
      "data-bind": `item-${section.id}-${index}-${itemIndex}`,
    }, [item])));
  }
  if (block.type === "image") return h("img", { class: "sheet-inline", src: media(doc, block.src), alt: "" });
  if (block.type === "table") return sheetTable(section, index, block);
  const className = block.type === "note" ? "is-note" : block.type === "warning" ? "is-warn" : null;
  return h("p", { class: className, "data-bind": `blk-${section.id}-${index}` }, [block.text || ""]);
}

function markExportRules() {
  clearExportRules();
  document.querySelectorAll(".sheet-table-frame").forEach((frame) => {
    frame.append(exportRule("export-rule-left"), exportRule("export-rule-top"));
    frame.querySelectorAll("th, td").forEach((cell) => {
      cell.append(exportRule("export-rule-right"), exportRule("export-rule-bottom"));
    });
  });
}

function clearExportRules() {
  document.querySelectorAll(".export-rule").forEach((node) => node.remove());
}

function exportRule(kind) {
  return h("i", { class: "export-rule " + kind });
}

function sheetTable(section, index, table) {
  const key = section.id + "-" + index;
  const widths = columnWidths(table);
  const cols = widths.map((width) => h("col", { style: "width:" + width.toFixed(2) + "%" }));
  const head = h("tr", null, (table.headers || []).map((header, column) => h("th", {
    "data-bind": `th-${key}-${column}`,
  }, [header])));
  const body = h("tbody");
  (table.rows || []).forEach((row, rowIndex) => {
    body.append(h("tr", null, row.map((cell, column) => h("td", {
      "data-bind": `td-${key}-${rowIndex}-${column}`,
    }, [cell]))));
  });
  const tableNode = h("table", null, [
    h("colgroup", null, cols),
    h("thead", null, [head]),
    body,
  ]);
  const frame = h("div", { class: "sheet-table-frame" });
  frame.append(tableNode);
  const grips = [];
  for (let column = 0; column < widths.length - 1; column += 1) {
    const grip = h("i", { class: "col-grip", title: "Ширина столбца" });
    grip.addEventListener("pointerdown", (event) => resizeColumn(event, table, cols, grips, column));
    grips.push(grip);
    frame.append(grip);
  }
  placeColumnGrips(grips, widths);
  return frame;
}

function columnWidths(table) {
  const headers = table.headers || [];
  const stored = table.widths;
  if (Array.isArray(stored) && stored.length === headers.length && stored.every((value) => value > 0)) {
    const sum = stored.reduce((total, value) => total + value, 0);
    return stored.map((value) => (value / sum) * 100);
  }
  const weights = headers.map((header, index) => {
    const samples = [header, ...(table.rows || []).map((row) => row[index] || "")];
    let longest = 3;
    samples.forEach((sample) => {
      String(sample).split(/\s+/).forEach((word) => {
        if (word.length > longest) longest = word.length;
      });
    });
    return longest;
  });
  const sum = weights.reduce((total, value) => total + value, 0) || 1;
  return weights.map((weight) => (weight / sum) * 100);
}

function placeColumnGrips(grips, widths) {
  let at = 0;
  widths.forEach((width, index) => {
    at += width;
    if (grips[index]) grips[index].style.left = at + "%";
  });
}

function resizeColumn(event, table, cols, grips, index) {
  const frame = event.currentTarget.parentElement;
  const width = frame.getBoundingClientRect().width || 1;
  const start = columnWidths(table);
  const pair = start[index] + start[index + 1];
  const origin = event.clientX;
  event.currentTarget.classList.add("is-on");
  trackPointer(event, (ev) => {
    const next = start.slice();
    const left = clamp(start[index] + ((ev.clientX - origin) / width) * 100, 8, pair - 8);
    next[index] = left;
    next[index + 1] = pair - left;
    table.widths = next;
    next.forEach((value, column) => {
      cols[column].style.width = value.toFixed(2) + "%";
    });
    placeColumnGrips(grips, next);
  }, () => {
    event.currentTarget.classList.remove("is-on");
    scheduleSave();
  });
}

function docFontFamily(doc) {
  const font = (doc.fonts || []).find((item) => item.family);
  if (!font) return "";
  return String(font.family).replace(/[^\w -]/g, "");
}

function applyDocFonts(doc) {
  const fonts = doc.fonts || [];
  let style = document.getElementById("doc-fonts");
  if (!fonts.length) {
    if (style) style.remove();
    return;
  }
  if (!style) {
    style = document.createElement("style");
    style.id = "doc-fonts";
    document.head.append(style);
  }
  style.textContent = fonts.map((font) => {
    const family = String(font.family || "").replace(/[^\w -]/g, "");
    if (!family || !font.src) return "";
    const weight = Number(font.weight) || 400;
    return `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;src:url("${media(doc, font.src)}") format("truetype");}`;
  }).join("");
}

function sheetFoot(doc) {
  const contacts = doc.contacts || {};
  const view = footView(contacts);
  const foot = h("footer", { class: "sheet-foot" });
  foot.append(h("p", {
    "data-bind": "foot-disclaimer",
    class: view.disclaimer ? "" : "is-empty",
  }, [view.disclaimer]));
  const support = h("p", { class: "sheet-support" });
  support.append(h("span", {
    "data-bind": "foot-support",
    class: view.support ? "" : "is-empty",
  }, [view.support]));
  support.append(h("a", {
    "data-bind": "foot-phone",
    class: view.phone ? "" : "is-empty",
    href: contacts.phoneHref || phoneHref(view.phone) || "tel:",
  }, [view.phone]));
  foot.append(support);
  const links = h("p", { class: "sheet-links" });
  links.append(h("a", {
    "data-bind": "foot-email",
    class: view.email ? "" : "is-empty",
    href: view.email ? "mailto:" + view.email : "mailto:",
  }, [view.email]));
  links.append(h("a", {
    "data-bind": "foot-site",
    class: view.site ? "" : "is-empty",
    href: contacts.siteHref || siteHref(view.site) || "#",
    target: "_blank",
    rel: "noopener",
  }, [view.site]));
  foot.append(links);
  return foot;
}

function trackPointer(event, onMove, onUp) {
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget || event.target;
  try { handle.setPointerCapture(event.pointerId); } catch (error) { /* synthetic events have no capture */ }
  const move = (ev) => onMove(ev);
  const up = () => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", up);
    onUp();
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up);
}

function pageScale(frame, page) {
  const rect = frame.getBoundingClientRect();
  return { x: page.width / rect.width, y: page.height / rect.height };
}

function keepMarker(original, next) {
  const marker = String(original || "").match(/^\s*[•·●]\s*/);
  const value = String(next || "");
  if (!marker || /^\s*[•·●]/.test(value)) return value;
  return marker[0].replace(/\s+$/, " ") + value.trim();
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function footBlock(doc) {
  const contacts = doc.contacts || (doc.contacts = {});
  const block = h("section", { class: "foot-block" });
  block.append(footField("Примечание", () => footView(contacts).disclaimer, (value) => {
    splitFoot(contacts);
    contacts.disclaimer = value;
    markFoot("foot-disclaimer", value);
  }, "Текст в подвале", "foot-disclaimer"));
  block.append(footField("Подпись", () => footView(contacts).support, (value) => {
    splitFoot(contacts);
    contacts.support = value;
    markFoot("foot-support", value);
  }, "Техническая поддержка", "foot-support"));
  block.append(footField("Телефон", () => contacts.phone || "", (value) => {
    contacts.phone = value;
    contacts.phoneHref = phoneHref(value);
    markFoot("foot-phone", value);
    setFootHref("foot-phone", contacts.phoneHref || "tel:");
  }, "8 (800) 000-00-00", "foot-phone"));
  block.append(footField("Почта", () => contacts.email || "", (value) => {
    contacts.email = value;
    markFoot("foot-email", value);
    setFootHref("foot-email", value ? "mailto:" + value : "mailto:");
  }, "name@example.ru", "foot-email"));
  block.append(footField("Сайт", () => contacts.site || "", (value) => {
    contacts.site = value;
    contacts.siteHref = siteHref(value);
    markFoot("foot-site", value);
    setFootHref("foot-site", contacts.siteHref || "#");
  }, "www.example.ru", "foot-site"));
  return block;
}

function footField(label, get, set, placeholder, bind) {
  return h("label", { class: "foot-field" }, [
    h("span", null, [label]),
    editable("p", "foot-line", get, set, placeholder, null, null, [], null, bind, "foot"),
  ]);
}

function footView(contacts) {
  const support = contacts.support != null ? contacts.support : "Техническая поддержка";
  let disclaimer = contacts.disclaimer || "";
  if (contacts.support == null && support && disclaimer.includes(support)) {
    disclaimer = disclaimer.replace(support, " ").replace(/\s+/g, " ").trim();
  }
  return {
    disclaimer,
    support,
    phone: contacts.phone || "",
    email: contacts.email || "",
    site: contacts.site || "",
  };
}

function splitFoot(contacts) {
  if (contacts.support != null) return;
  const mark = "Техническая поддержка";
  const text = contacts.disclaimer || "";
  if (text.includes(mark)) contacts.disclaimer = text.replace(mark, " ").replace(/\s+/g, " ").trim();
  contacts.support = mark;
}

function phoneHref(phone) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("8")) digits = "7" + digits.slice(1);
  return digits ? "tel:+" + digits : "";
}

function siteHref(site) {
  const value = String(site || "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  return "https://" + value;
}

function markFoot(bind, value) {
  document.querySelectorAll(`#pane-sheet [data-bind="${CSS.escape(bind)}"]`).forEach((node) => {
    node.classList.toggle("is-empty", !String(value || "").trim());
  });
}

function setFootHref(bind, href) {
  document.querySelectorAll(`#pane-sheet [data-bind="${CSS.escape(bind)}"]`).forEach((node) => {
    node.setAttribute("href", href);
  });
}

function sectionMatches(section, query) {
  if (!query) return true;
  const hay = [
    section.title,
    ...section.blocks.flatMap((block) => [block.text || "", ...(block.items || []), ...((block.rows || []).flat())]),
  ].join(" ").toLowerCase();
  return hay.includes(query.toLowerCase());
}

function leadMatches(page, query) {
  if (!query) return true;
  return page.lead.some((block) => (block.text || "").toLowerCase().includes(query.toLowerCase()));
}

function figureMatches() {
  return !state.query;
}

function parseNum(value) {
  if (!/^\d+(?:[.,]\d+)?$/.test(String(value).trim())) return null;
  return Number(String(value).replace(",", "."));
}

function compareCell(a, b) {
  const left = parseNum(a);
  const right = parseNum(b);
  if (left != null && right != null) return left - right;
  return String(a || "").localeCompare(String(b || ""), "ru");
}

function watchSections() {
  observer?.disconnect();
  const buttons = [...document.querySelectorAll("#nav button[data-target]")];
  const sections = buttons
    .map((button) => document.getElementById(button.dataset.target))
    .filter(Boolean);
  if (!sections.length) return;
  observer = new IntersectionObserver((entries) => {
    const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
    if (!visible) return;
    buttons.forEach((button) => button.classList.toggle("is-on", button.dataset.target === visible.target.id));
  }, { root: document.querySelector("#pane-text"), rootMargin: "-20% 0px -60% 0px", threshold: [0.1, 0.4] });
  sections.forEach((section) => observer.observe(section));
}

function marked(text, query) {
  const value = text || "";
  const fragment = document.createDocumentFragment();
  if (!query) {
    fragment.append(value);
    return fragment;
  }
  const re = new RegExp(escapeReg(query), "ig");
  let last = 0;
  for (const match of value.matchAll(re)) {
    fragment.append(value.slice(last, match.index));
    fragment.append(h("mark", null, [match[0]]));
    last = match.index + match[0].length;
  }
  fragment.append(value.slice(last));
  return fragment;
}

function siteUrl(path) {
  let href = window.location.href.split("#")[0].split("?")[0];
  if (href.endsWith("/index.html")) href = href.slice(0, -"index.html".length);
  if (!href.endsWith("/")) href += "/";
  return new URL(path, href).href;
}

function media(doc, src) {
  const value = String(src || "");
  if (/^(data:|blob:)/i.test(value)) return value;
  const clean = value.split("?")[0];
  const path = clean.split("/").map(encodeURIComponent).join("/");
  const id = encodeURIComponent(doc.id);
  if (published) return siteUrl("data/" + id + "/" + path);
  return "/media/" + id + "/" + path;
}

function draftKey(id) {
  return "sheet-draft:" + id;
}

function readDraft(id) {
  try {
    const raw = localStorage.getItem(draftKey(id));
    if (!raw) return null;
    const doc = JSON.parse(raw);
    if (!doc || !Array.isArray(doc.pages)) return null;
    doc.id = id;
    return doc;
  } catch (error) {
    return null;
  }
}

function qrImage(href) {
  if (typeof qrcode !== "function") throw new Error("Не удалось собрать QR-код.");
  if (qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs["UTF-8"]) {
    qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"];
  }
  const code = qrcode(0, "M");
  code.addData(href);
  code.make();
  return code.createDataURL(8, 2);
}

let saveTimer = null;

function setStatus(text) {
  const node = document.querySelector("#save-state");
  if (node) node.textContent = text;
}

function scheduleSave() {
  setStatus("Правки…");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveDocument().catch((error) => setStatus(error.message));
  }, 400);
}

async function saveDocument() {
  clearTimeout(saveTimer);
  const doc = state.doc;
  if (!doc) return;
  setStatus("Сохраняем…");
  if (published) {
    try {
      localStorage.setItem(draftKey(doc.id), JSON.stringify(doc));
    } catch (error) {
      throw new Error("Не удалось сохранить правки в браузере.");
    }
    setStatus("Сохранено в браузере");
    return;
  }
  await getJSON("/api/docs/" + encodeURIComponent(doc.id) + "/save", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(doc),
  });
  setStatus("Сохранено");
}

async function exportPdfInBrowser() {
  const button = document.querySelector("#export-pdf");
  if (button) button.disabled = true;
  const root = document.documentElement;
  root.classList.add("is-export");
  markExportRules();
  try {
    setStatus("Собираем PDF…");
    await waitForSheetPaint();
    const pages = [...document.querySelectorAll(".sheet-page")];
    if (!pages.length) throw new Error("Лист не собрался.");
    const shots = [];
    for (const page of pages) shots.push(await captureSheet(page));
    downloadBlob(buildSheetPdf(shots), (state.doc.title || "document") + ".pdf");
    setStatus("PDF готов");
  } catch (error) {
    setStatus(error.message || "Не удалось собрать PDF.");
  } finally {
    clearExportRules();
    root.classList.remove("is-export");
    if (button) button.disabled = false;
  }
}

async function waitForSheetPaint() {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const pages = document.querySelectorAll(".sheet-page");
    const images = [...document.querySelectorAll(".sheet-page img")];
    const pendingBrand = [...document.querySelectorAll(".nav-brand")].some((node) => {
      return node.style.backgroundImage && !node.style.getPropertyValue("--brand-logo");
    });
    if (pages.length && images.every((img) => img.complete) && !pendingBrand && document.fonts.status === "loaded") break;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

async function captureSheet(node) {
  node.scrollIntoView({ block: "start", inline: "start" });
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const rect = node.getBoundingClientRect();
  const links = [...node.querySelectorAll("a[href]")].flatMap((anchor) => {
    const href = anchor.href || "";
    if (!/^(https?:|mailto:[^#]|tel:[^#])/i.test(href)) return [];
    if (/^(mailto:|tel:)$/i.test(href)) return [];
    const box = anchor.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return [];
    return [{
      href,
      x: box.left - rect.left,
      y: box.top - rect.top,
      w: box.width,
      h: box.height,
    }];
  });
  const image = await rasterSheet(node, rect.width, rect.height);
  return {
    jpeg: image.jpeg,
    pixelWidth: image.pixelWidth,
    pixelHeight: image.pixelHeight,
    width: parseFloat(node.style.width) || node.offsetWidth,
    height: parseFloat(node.style.height) || node.offsetHeight,
    cssWidth: rect.width,
    cssHeight: rect.height,
    links,
  };
}

async function rasterSheet(node, width, height) {
  const render = await loadHtml2Canvas();
  const canvas = await render(node, {
    scale: 4,
    backgroundColor: "#ffffff",
    useCORS: true,
    logging: false,
    width: Math.ceil(width),
    height: Math.ceil(height),
  });
  const jpeg = await new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Не удалось собрать страницу PDF."));
    }, "image/jpeg", 0.95);
  });
  return {
    jpeg: new Uint8Array(await jpeg.arrayBuffer()),
    pixelWidth: canvas.width,
    pixelHeight: canvas.height,
  };
}

function loadHtml2Canvas() {
  if (typeof html2canvas === "function") return Promise.resolve(html2canvas);
  const src = published ? siteUrl("assets/html2canvas.min.js") : "/assets/html2canvas.min.js";
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => {
      if (typeof html2canvas === "function") resolve(html2canvas);
      else reject(new Error("Не удалось подготовить сборку PDF."));
    };
    script.onerror = () => reject(new Error("Не удалось подготовить сборку PDF."));
    document.head.append(script);
  });
}

function buildSheetPdf(shots) {
  const encoder = new TextEncoder();
  const objects = [null];
  const add = (parts) => {
    objects.push(concatBytes(parts.map((part) => typeof part === "string" ? encoder.encode(part) : part)));
    return objects.length - 1;
  };
  let next = 3;
  const pages = shots.map((shot) => {
    const imageId = next;
    next += 1;
    const contentId = next;
    next += 1;
    const pageId = next;
    next += 1;
    return { shot, imageId, contentId, pageId };
  });
  add(["<< /Type /Catalog /Pages 2 0 R >>"]);
  add(["<< /Type /Pages /Count " + pages.length + " /Kids [" + pages.map((page) => page.pageId + " 0 R").join(" ") + "] >>"]);
  pages.forEach((page) => {
    const shot = page.shot;
    const content = "q " + pdfNum(shot.width) + " 0 0 " + pdfNum(shot.height) + " 0 0 cm /Im" + page.imageId + " Do Q";
    const contentBytes = encoder.encode(content);
    add([
      "<< /Type /XObject /Subtype /Image /Width " + shot.pixelWidth + " /Height " + shot.pixelHeight
        + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Interpolate false /Filter /DCTDecode /Length " + shot.jpeg.length + " >>\nstream\n",
      shot.jpeg,
      "\nendstream",
    ]);
    add(["<< /Length " + contentBytes.length + " >>\nstream\n" + content + "\nendstream"]);
    const scaleX = shot.width / shot.cssWidth;
    const scaleY = shot.height / shot.cssHeight;
    const annots = (shot.links || []).map((link) => {
      const x1 = link.x * scaleX;
      const x2 = (link.x + link.w) * scaleX;
      const y1 = shot.height - (link.y + link.h) * scaleY;
      const y2 = shot.height - link.y * scaleY;
      return "<< /Type /Annot /Subtype /Link /Rect [" + [x1, y1, x2, y2].map(pdfNum).join(" ")
        + "] /Border [0 0 0] /A << /S /URI /URI (" + pdfEscape(link.href) + ") >> >>";
    }).join(" ");
    add([
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + pdfNum(shot.width) + " " + pdfNum(shot.height) + "] /Resources << /XObject << /Im"
        + page.imageId + " " + page.imageId + " 0 R >> >> /Contents " + page.contentId + " 0 R"
        + (annots ? " /Annots [" + annots + "]" : "") + " >>",
    ]);
  });
  const header = encoder.encode("%PDF-1.4\n");
  const chunks = [header];
  const offsets = [0];
  let cursor = header.length;
  for (let index = 1; index < objects.length; index += 1) {
    offsets.push(cursor);
    const lead = encoder.encode(index + " 0 obj\n");
    const tail = encoder.encode("\nendobj\n");
    chunks.push(lead, objects[index], tail);
    cursor += lead.length + objects[index].length + tail.length;
  }
  let xref = "xref\n0 " + objects.length + "\n0000000000 65535 f \n";
  for (let index = 1; index < objects.length; index += 1) {
    xref += String(offsets[index]).padStart(10, "0") + " 00000 n \n";
  }
  xref += "trailer\n<< /Size " + objects.length + " /Root 1 0 R >>\nstartxref\n" + cursor + "\n%%EOF";
  chunks.push(encoder.encode(xref));
  return new Blob(chunks, { type: "application/pdf" });
}

function concatBytes(parts) {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  parts.forEach((part) => {
    out.set(part, offset);
    offset += part.length;
  });
  return out;
}

function pdfNum(value) {
  return String(Math.round(Number(value) * 100) / 100);
}

function pdfEscape(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportPdf() {
  if (published) {
    await exportPdfInBrowser();
    return;
  }
  const button = document.querySelector("#export-pdf");
  if (button) button.disabled = true;
  try {
    setStatus("Собираем PDF…");
    await saveDocument();
    const response = await fetch("/api/docs/" + encodeURIComponent(state.doc.id) + "/export.pdf");
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Не удалось собрать PDF.");
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = (state.doc.title || "document") + ".pdf";
    link.click();
    URL.revokeObjectURL(url);
    setStatus("PDF готов");
  } catch (error) {
    setStatus(error.message);
  } finally {
    if (button) button.disabled = false;
  }
}

function pickImage(done) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/webp";
  input.addEventListener("change", async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      done(await storeImageFile(file));
    } catch (error) {
      setStatus(error.message);
    }
  });
  input.click();
}

async function storeImageFile(file) {
  if (published) {
    if (file.size > 1.5 * 1024 * 1024) throw new Error("Картинка больше 1,5 МБ.");
    return await readFileDataUrl(file);
  }
  const body = new FormData();
  body.append("file", file, file.name || "edit.png");
  const result = await getJSON("/api/docs/" + encodeURIComponent(state.doc.id) + "/image", {
    method: "POST",
    body,
  });
  return result.src;
}

function readFileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Не удалось прочитать картинку."));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Не удалось открыть картинку."));
    image.src = src;
  });
}

function openImageEditor(src, done) {
  if (!src || document.querySelector(".image-editor")) return;
  const overlay = h("div", {
    class: "image-editor",
    role: "dialog",
    "aria-modal": "true",
    "aria-label": "Редактирование картинки",
  });
  const panel = h("div", { class: "image-editor-panel" });
  const stage = h("div", { class: "image-editor-stage" });
  const preview = h("img", { class: "image-editor-preview", alt: "" });
  const box = h("div", { class: "image-editor-crop", tabindex: "0" });
  ["nw", "n", "ne", "e", "se", "s", "sw", "w"].forEach((corner) => {
    box.append(h("i", { class: "image-editor-handle handle-" + corner, "data-handle": corner }));
  });
  stage.append(preview, box);

  const widthInput = h("input", {
    class: "image-editor-input",
    type: "number",
    min: "16",
    step: "1",
    "aria-label": "Ширина результата",
  });
  const heightInput = h("input", {
    class: "image-editor-input",
    type: "number",
    min: "16",
    step: "1",
    "aria-label": "Высота результата",
  });
  const lock = h("input", {
    type: "checkbox",
    checked: "checked",
    "aria-label": "Сохранять пропорции",
  });
  const meta = h("p", { class: "image-editor-meta" }, ["Загрузка…"]);
  const applyBtn = h("button", { class: "btn", type: "button", disabled: "disabled" }, ["Применить"]);
  const cancelBtn = h("button", { class: "btn ghost", type: "button" }, ["Отмена"]);
  const resetBtn = h("button", { class: "btn ghost", type: "button", disabled: "disabled" }, ["Сбросить"]);

  panel.append(
    h("header", { class: "image-editor-head" }, [
      h("h2", null, ["Картинка"]),
      h("p", null, ["Обрежьте область и задайте размер результата."]),
    ]),
    stage,
    h("div", { class: "image-editor-controls" }, [
      h("label", null, ["Ширина", widthInput]),
      h("label", null, ["Высота", heightInput]),
      h("label", { class: "image-editor-lock" }, [lock, "Пропорции"]),
    ]),
    meta,
    h("div", { class: "image-editor-actions" }, [cancelBtn, resetBtn, applyBtn]),
  );
  overlay.append(panel);
  document.body.append(overlay);

  const stateEdit = {
    naturalW: 0,
    naturalH: 0,
    crop: { x: 0, y: 0, w: 0, h: 0 },
    ratio: 1,
    ready: false,
    busy: false,
  };
  const resizeObserver = new ResizeObserver(() => paintCrop());

  const close = () => {
    resizeObserver.disconnect();
    document.removeEventListener("keydown", onKey);
    overlay.remove();
  };
  const onKey = (event) => {
    if (event.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey);
  cancelBtn.onclick = close;
  overlay.addEventListener("pointerdown", (event) => {
    if (event.target === overlay) close();
  });

  const viewRect = () => {
    const rect = preview.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    return {
      left: rect.left - stageRect.left,
      top: rect.top - stageRect.top,
      width: rect.width,
      height: rect.height,
      scaleX: stateEdit.naturalW / Math.max(rect.width, 1),
      scaleY: stateEdit.naturalH / Math.max(rect.height, 1),
    };
  };

  const paintCrop = () => {
    if (!stateEdit.ready) return;
    const view = viewRect();
    const left = view.left + stateEdit.crop.x / view.scaleX;
    const top = view.top + stateEdit.crop.y / view.scaleY;
    const width = stateEdit.crop.w / view.scaleX;
    const height = stateEdit.crop.h / view.scaleY;
    box.style.left = left + "px";
    box.style.top = top + "px";
    box.style.width = width + "px";
    box.style.height = height + "px";
    meta.textContent = Math.round(stateEdit.crop.w) + " × " + Math.round(stateEdit.crop.h) + " → "
      + Math.round(Number(widthInput.value) || 0) + " × " + Math.round(Number(heightInput.value) || 0);
  };

  const setOutputSize = (width, height, fromWidth) => {
    const keep = lock.checked;
    const max = 4096;
    let nextW = clamp(Math.round(width || 0), 16, max);
    let nextH = clamp(Math.round(height || 0), 16, max);
    if (keep && stateEdit.ratio > 0) {
      if (fromWidth) nextH = clamp(Math.round(nextW / stateEdit.ratio), 16, max);
      else nextW = clamp(Math.round(nextH * stateEdit.ratio), 16, max);
    }
    widthInput.value = String(nextW);
    heightInput.value = String(nextH);
    paintCrop();
  };

  const syncRatio = () => {
    stateEdit.ratio = stateEdit.crop.w / Math.max(stateEdit.crop.h, 1);
    if (lock.checked) setOutputSize(Number(widthInput.value), Number(heightInput.value), true);
    else paintCrop();
  };

  const resetCrop = () => {
    stateEdit.crop = { x: 0, y: 0, w: stateEdit.naturalW, h: stateEdit.naturalH };
    stateEdit.ratio = stateEdit.naturalW / Math.max(stateEdit.naturalH, 1);
    setOutputSize(stateEdit.naturalW, stateEdit.naturalH, true);
    paintCrop();
  };

  widthInput.addEventListener("input", () => setOutputSize(Number(widthInput.value), Number(heightInput.value), true));
  heightInput.addEventListener("input", () => setOutputSize(Number(widthInput.value), Number(heightInput.value), false));
  lock.addEventListener("change", () => {
    if (lock.checked) syncRatio();
    else paintCrop();
  });
  resetBtn.onclick = resetCrop;

  const startCropDrag = (event) => {
    if (!stateEdit.ready || event.button) return;
    const handle = event.target.closest("[data-handle]");
    const mode = handle ? handle.dataset.handle : "move";
    const view = viewRect();
    const start = {
      x: event.clientX,
      y: event.clientY,
      crop: { ...stateEdit.crop },
    };
    trackPointer(event, (ev) => {
      const dx = (ev.clientX - start.x) * view.scaleX;
      const dy = (ev.clientY - start.y) * view.scaleY;
      let { x, y, w, h } = start.crop;
      if (mode === "move") {
        x = clamp(x + dx, 0, stateEdit.naturalW - w);
        y = clamp(y + dy, 0, stateEdit.naturalH - h);
      } else {
        if (mode.includes("w")) {
          const nextX = clamp(x + dx, 0, x + w - 16);
          w += x - nextX;
          x = nextX;
        }
        if (mode.includes("e")) w = clamp(w + dx, 16, stateEdit.naturalW - x);
        if (mode.includes("n")) {
          const nextY = clamp(y + dy, 0, y + h - 16);
          h += y - nextY;
          y = nextY;
        }
        if (mode.includes("s")) h = clamp(h + dy, 16, stateEdit.naturalH - y);
      }
      stateEdit.crop = {
        x: Math.round(x),
        y: Math.round(y),
        w: Math.round(w),
        h: Math.round(h),
      };
      syncRatio();
    }, () => {});
  };
  box.addEventListener("pointerdown", startCropDrag);

  applyBtn.onclick = async () => {
    if (!stateEdit.ready || stateEdit.busy) return;
    const outW = Math.max(16, Math.round(Number(widthInput.value) || 0));
    const outH = Math.max(16, Math.round(Number(heightInput.value) || 0));
    stateEdit.busy = true;
    applyBtn.disabled = true;
    applyBtn.textContent = "Сохраняем…";
    try {
      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const context = canvas.getContext("2d");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(
        preview,
        stateEdit.crop.x,
        stateEdit.crop.y,
        stateEdit.crop.w,
        stateEdit.crop.h,
        0,
        0,
        outW,
        outH,
      );
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("Не удалось сохранить картинку."))), "image/png");
      });
      const next = await storeImageFile(new File([blob], "edit.png", { type: "image/png" }));
      close();
      done(next);
    } catch (error) {
      setStatus(error.message);
      stateEdit.busy = false;
      applyBtn.disabled = false;
      applyBtn.textContent = "Применить";
    }
  };

  resizeObserver.observe(stage);
  loadImageElement(media(state.doc, src)).then((image) => {
    preview.src = image.src;
    stateEdit.naturalW = image.naturalWidth;
    stateEdit.naturalH = image.naturalHeight;
    stateEdit.ready = true;
    applyBtn.disabled = false;
    resetBtn.disabled = false;
    resetCrop();
    requestAnimationFrame(paintCrop);
  }).catch((error) => {
    setStatus(error.message);
    close();
  });
}

function formatSize(bytes) {
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + " КБ";
  return (bytes / 1024 / 1024).toFixed(1) + " МБ";
}

async function convertFile(file) {
  const body = new FormData();
  body.append("file", file, file.name);
  await convert(body);
}

async function convertLocal(name) {
  await convert(JSON.stringify({ local: name }), "application/json");
}

async function convert(body, contentType) {
  state.busy = true;
  state.task = "convert";
  state.error = "";
  render();
  try {
    const headers = contentType ? { "Content-Type": contentType } : undefined;
    const result = await getJSON("/api/convert", { method: "POST", body, headers });
    state.busy = false;
    state.task = "";
    location.hash = "#/doc/" + encodeURIComponent(result.id);
  } catch (error) {
    state.error = error.message;
    state.busy = false;
    state.task = "";
    render();
  }
}

async function getJSON(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Запрос не выполнен.");
  return data;
}

function escapeReg(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function h(tag, props, children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children || []) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}
