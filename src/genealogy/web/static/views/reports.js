import { api } from "../api.js";
import { esc, pickPerson, showError } from "../ui.js";
import { renderOutlineHtml, renderDirectLineHtml, DATE_MODES, DEFAULT_DATE_MODE } from "./reportViews.js";
import { drawPedigree, PEDIGREE_DATE_MODES } from "./pedigree.js";
import { drawDescendantChart } from "./descendantChart.js";

const LAST_PERSON_KEY = "genealogy.reports.lastPerson";

/** Every report the Reports menu offers. `path` is the route segment under
 * #/reports/, or `href` builds an existing view's URL for a person. */
const REPORTS = [
  {
    key: "outline",
    title: "Outline Descendants",
    description: "Numbered, indented list of every descendant of a person, with spouses — the classic printable outline report.",
  },
  {
    key: "ancestors",
    title: "Ancestor Chart",
    description: "Pedigree chart of a person's parents, grandparents and beyond, with photos.",
  },
  {
    key: "descendants",
    title: "Descendant Chart",
    description: "Boxed chart of a person's children, grandchildren and beyond, with spouses and photos.",
  },
  {
    key: "direct",
    title: "Direct Line",
    description: "A single line of descent from an ancestor down to one chosen descendant.",
  },
  {
    key: "tree",
    title: "Tree Diagram",
    description: "Interactive ancestor or descendant tree diagram.",
    href: (id) => `#/tree/${id}?direction=descendants`,
  },
];

function reportHref(key, id, query = {}) {
  const report = REPORTS.find((r) => r.key === key);
  if (report.href) return report.href(id);
  const qs = new URLSearchParams(query).toString();
  return `#/reports/${key}/${id}${qs ? `?${qs}` : ""}`;
}

function rememberPerson(id) {
  try {
    localStorage.setItem(LAST_PERSON_KEY, String(id));
  } catch {
    /* storage unavailable: not important */
  }
}

function lastPerson() {
  try {
    const id = Number(localStorage.getItem(LAST_PERSON_KEY));
    return id > 0 ? id : null;
  } catch {
    return null;
  }
}

function asOfText() {
  return new Date().toLocaleDateString(undefined, { year: "numeric", month: "long" });
}

// ---- Reports index ---------------------------------------------------------

export async function renderReportsIndex(app) {
  document.title = "Reports — Genealogy";
  let recent = null;
  const recentId = lastPerson();
  if (recentId) {
    try {
      recent = await api.getIndividual(recentId);
    } catch {
      recent = null; // deleted since: just don't offer it
    }
  }

  const card = document.createElement("div");
  card.className = "card";
  card.innerHTML = `
    <h2>Reports</h2>
    <p class="muted">Different ways of displaying the tree. Choose a report, then the person to start from.</p>
    <div class="report-list">
      ${REPORTS.map(
        (r) => `
        <div class="report-item" data-key="${r.key}">
          <div>
            <h3>${esc(r.title)}</h3>
            <p class="muted">${esc(r.description)}</p>
          </div>
          <div class="actions">
            ${recent ? `<a class="button-link" href="${reportHref(r.key, recent.id)}"><button class="primary">For ${esc(recent.name)}</button></a>` : ""}
            <button class="choose-btn">${recent ? "Someone else…" : "Choose person…"}</button>
          </div>
        </div>`
      ).join("")}
    </div>
  `;
  app.appendChild(card);

  card.querySelectorAll(".report-item").forEach((item) => {
    const key = item.dataset.key;
    item.querySelector(".choose-btn").addEventListener("click", async () => {
      const title = REPORTS.find((r) => r.key === key).title;
      const chosen = await pickPerson({ title: `${title}: choose the starting person`, allowCreate: false });
      if (chosen === null) return;
      rememberPerson(chosen);
      location.hash = reportHref(key, chosen);
    });
  });
}

// ---- Shared report page shell ---------------------------------------------

/** Breadcrumb + "starting person" chooser + options toolbar + print button.
 * Returns {toolbar, body}: callers put their options into `toolbar` and
 * the report itself into `body`. */
function reportShell(app, { key, personId, personName }) {
  const report = REPORTS.find((r) => r.key === key);
  const card = document.createElement("div");
  card.className = "card";
  card.innerHTML = `
    <div class="report-head no-print">
      <div><a href="#/reports">Reports</a> &rsaquo; <strong>${esc(report.title)}</strong></div>
      <div class="report-person">
        Starting person: <a href="#/person/${personId}">${esc(personName || "…")}</a>
        <button id="change-person-btn">Change…</button>
      </div>
    </div>
    <div class="report-toolbar no-print"></div>
    <div class="report-body"></div>
  `;
  app.appendChild(card);
  rememberPerson(personId);

  const toolbar = card.querySelector(".report-toolbar");
  card.querySelector("#change-person-btn").addEventListener("click", async () => {
    const chosen = await pickPerson({ title: `${report.title}: choose the starting person`, allowCreate: false });
    if (chosen === null) return;
    // Keep the current options (they live in the URL), but not a direct-line target.
    const current = new URLSearchParams(location.hash.split("?")[1] || "");
    current.delete("target");
    location.hash = reportHref(key, chosen, Object.fromEntries(current));
  });
  return {
    toolbar,
    body: card.querySelector(".report-body"),
    setPersonName(name) {
      card.querySelector(".report-person a").textContent = name;
    },
    addPrintButton() {
      const btn = document.createElement("button");
      btn.textContent = "Print";
      btn.addEventListener("click", () => window.print());
      toolbar.appendChild(btn);
    },
  };
}

function selectHtml(id, label, options, current) {
  return `<label class="muted">${esc(label)}
    <select id="${id}">
      ${options.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(current) ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
    </select>
  </label>`;
}

function checkboxHtml(id, label, checked) {
  return `<label class="muted check"><input type="checkbox" id="${id}" ${checked ? "checked" : ""}/> ${esc(label)}</label>`;
}

/** Options are kept in the URL so a configured report can be bookmarked. */
function replaceQuery(key, id, query) {
  history.replaceState(null, "", reportHref(key, id, query));
}

// ---- Outline Descendants --------------------------------------------------

export async function renderOutlineReport(app, personId, query) {
  const opts = {
    dates: DATE_MODES.some((m) => m.value === query.get("dates")) ? query.get("dates") : DEFAULT_DATE_MODE,
    gens: Number(query.get("gens")) || 0,
    spouses: query.get("spouses") !== "0",
  };
  const shell = reportShell(app, { key: "outline", personId });

  shell.toolbar.innerHTML = `
    ${selectHtml("opt-dates", "Dates", DATE_MODES, opts.dates)}
    ${selectHtml("opt-gens", "Generations", [{ value: 0, label: "All" }, ...[2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15].map((g) => ({ value: g, label: String(g) }))], opts.gens)}
    ${checkboxHtml("opt-spouses", "Spouses", opts.spouses)}
  `;
  shell.addPrintButton();

  let data;
  try {
    data = await api.getDescendantsOutline(personId);
  } catch (err) {
    showError(shell.body, err);
    return;
  }
  const root = data.root;
  shell.setPersonName(root.name);

  const asOf = asOfText();
  const birthYear = root.birth_year ? ` ${root.birth_year}` : "";
  // The document title becomes the default PDF filename when printing.
  document.title = `Outline Descendants of ${root.name}${birthYear} as of ${asOf}`;

  shell.body.innerHTML = `
    <h2 class="report-title">Descendants of ${esc(root.name)}</h2>
    <p class="muted report-subtitle">as of ${esc(asOf)}</p>
    <div class="outline-report"></div>
  `;
  const reportEl = shell.body.querySelector(".outline-report");
  const render = () => {
    reportEl.innerHTML = renderOutlineHtml(root, {
      dateMode: opts.dates,
      maxGenerations: opts.gens || null,
      showSpouses: opts.spouses,
    });
    const query = { dates: opts.dates };
    if (opts.gens) query.gens = opts.gens;
    if (!opts.spouses) query.spouses = "0";
    replaceQuery("outline", personId, query);
  };
  render();

  shell.toolbar.querySelector("#opt-dates").addEventListener("change", (e) => {
    opts.dates = e.target.value;
    render();
  });
  shell.toolbar.querySelector("#opt-gens").addEventListener("change", (e) => {
    opts.gens = Number(e.target.value);
    render();
  });
  shell.toolbar.querySelector("#opt-spouses").addEventListener("change", (e) => {
    opts.spouses = e.target.checked;
    render();
  });
}

// ---- Direct Line ----------------------------------------------------------

export async function renderDirectLineReport(app, personId, query) {
  const targetId = Number(query.get("target")) || null;
  let dateMode = DATE_MODES.some((m) => m.value === query.get("dates")) ? query.get("dates") : DEFAULT_DATE_MODE;
  const shell = reportShell(app, { key: "direct", personId });
  api.getIndividual(personId).then((p) => shell.setPersonName(p.name), () => {});

  shell.toolbar.innerHTML = `
    <button id="pick-target-btn">${targetId ? "Change descendant…" : "Choose descendant…"}</button>
    ${selectHtml("opt-dates", "Dates", DATE_MODES, dateMode)}
  `;
  shell.addPrintButton();
  shell.toolbar.querySelector("#pick-target-btn").addEventListener("click", async () => {
    const chosen = await pickPerson({ excludeId: personId, title: "Choose the descendant to trace the line to", allowCreate: false });
    if (chosen === null) return;
    location.hash = reportHref("direct", personId, { target: chosen, dates: dateMode });
  });

  if (!targetId) {
    shell.body.innerHTML = `<p class="muted">Choose a descendant above to trace the direct line of descent down to them.</p>`;
    return;
  }

  let data;
  try {
    data = await api.getDirectLine(personId, targetId);
  } catch (err) {
    showError(shell.body, err);
    return;
  }
  const first = data.steps[0];
  const last = data.steps[data.steps.length - 1];
  const asOf = asOfText();
  document.title = `Direct Line Descendants of ${first.name} to ${last.name} as of ${asOf}`;

  shell.body.innerHTML = `
    <h2 class="report-title">Direct Descendants of ${esc(first.name)} to ${esc(last.name)}</h2>
    <p class="muted report-subtitle">as of ${esc(asOf)}</p>
    <div class="outline-report"></div>
  `;
  const reportEl = shell.body.querySelector(".outline-report");
  const render = () => {
    reportEl.innerHTML = renderDirectLineHtml(data.steps, dateMode);
    replaceQuery("direct", personId, { target: targetId, dates: dateMode });
  };
  render();
  shell.toolbar.querySelector("#opt-dates").addEventListener("change", (e) => {
    dateMode = e.target.value;
    render();
  });
}

// ---- Ancestor Chart -------------------------------------------------------

export async function renderAncestorReport(app, personId, query) {
  const flag = (name, dflt) => (query.has(name) ? query.get(name) === "1" : dflt);
  const opts = {
    gens: Math.max(2, Math.min(8, Number(query.get("gens")) || 4)),
    dates: PEDIGREE_DATE_MODES.some((m) => m.value === query.get("dates")) ? query.get("dates") : "full",
    photos: flag("photos", true),
    places: flag("places", false),
    marriage: flag("marriage", false),
    numbers: flag("numbers", false),
    colour: flag("colour", true),
  };
  const toQuery = () => ({
    gens: opts.gens,
    dates: opts.dates,
    photos: opts.photos ? "1" : "0",
    places: opts.places ? "1" : "0",
    marriage: opts.marriage ? "1" : "0",
    numbers: opts.numbers ? "1" : "0",
    colour: opts.colour ? "1" : "0",
  });

  const shell = reportShell(app, { key: "ancestors", personId });
  shell.toolbar.innerHTML = `
    ${selectHtml("opt-gens", "Generations", [2, 3, 4, 5, 6, 7, 8].map((g) => ({ value: g, label: String(g) })), opts.gens)}
    ${selectHtml("opt-dates", "Dates", PEDIGREE_DATE_MODES, opts.dates)}
    ${checkboxHtml("opt-photos", "Photos", opts.photos)}
    ${checkboxHtml("opt-places", "Places", opts.places)}
    ${checkboxHtml("opt-marriage", "Marriages", opts.marriage)}
    ${checkboxHtml("opt-numbers", "Ahnentafel numbers", opts.numbers)}
    ${checkboxHtml("opt-colour", "Colour by sex", opts.colour)}
  `;
  shell.addPrintButton();

  shell.body.innerHTML = `
    <h2 class="report-title"></h2>
    <p class="muted report-subtitle"></p>
    <div class="pedigree-wrap"><svg class="pedigree-svg"></svg></div>
    <p class="muted no-print pedigree-hint">Click a person to make them the starting person; &#9656; means there are further ancestors.</p>
  `;
  const svg = shell.body.querySelector(".pedigree-svg");

  let data = null;
  const load = async () => {
    try {
      data = await api.getAncestorChart(personId, opts.gens);
    } catch (err) {
      showError(shell.body, err);
      return false;
    }
    shell.setPersonName(data.root.name);
    const asOf = asOfText();
    const birthYear = data.root.birth_year ? ` ${data.root.birth_year}` : "";
    document.title = `Ancestors of ${data.root.name}${birthYear} as of ${asOf}`;
    shell.body.querySelector(".report-title").textContent = `Ancestors of ${data.root.name}`;
    shell.body.querySelector(".report-subtitle").textContent = `as of ${asOf}`;
    return true;
  };
  const render = () => {
    drawPedigree(svg, data.root, {
      ...opts,
      onSelect: (id) => {
        location.hash = reportHref("ancestors", id, toQuery());
      },
    });
    replaceQuery("ancestors", personId, toQuery());
  };

  if (!(await load())) return;
  render();

  shell.toolbar.querySelector("#opt-gens").addEventListener("change", async (e) => {
    opts.gens = Number(e.target.value);
    if (await load()) render();
  });
  shell.toolbar.querySelector("#opt-dates").addEventListener("change", (e) => {
    opts.dates = e.target.value;
    render();
  });
  for (const name of ["photos", "places", "marriage", "numbers", "colour"]) {
    shell.toolbar.querySelector(`#opt-${name}`).addEventListener("change", (e) => {
      opts[name] = e.target.checked;
      render();
    });
  }
}

// ---- Descendant Chart -----------------------------------------------------

export async function renderDescendantReport(app, personId, query) {
  const flag = (name, dflt) => (query.has(name) ? query.get(name) === "1" : dflt);
  const opts = {
    gens: Math.max(2, Math.min(8, Number(query.get("gens")) || 3)),
    dates: PEDIGREE_DATE_MODES.some((m) => m.value === query.get("dates")) ? query.get("dates") : "full",
    photos: flag("photos", true),
    spouses: flag("spouses", true),
    places: flag("places", false),
    marriage: flag("marriage", false),
    numbers: flag("numbers", false),
    colour: flag("colour", true),
  };
  const toggles = ["photos", "spouses", "places", "marriage", "numbers", "colour"];
  const toQuery = () => ({
    gens: opts.gens,
    dates: opts.dates,
    ...Object.fromEntries(toggles.map((t) => [t, opts[t] ? "1" : "0"])),
  });

  const shell = reportShell(app, { key: "descendants", personId });
  shell.toolbar.innerHTML = `
    ${selectHtml("opt-gens", "Generations", [2, 3, 4, 5, 6, 7, 8].map((g) => ({ value: g, label: String(g) })), opts.gens)}
    ${selectHtml("opt-dates", "Dates", PEDIGREE_DATE_MODES, opts.dates)}
    ${checkboxHtml("opt-photos", "Photos", opts.photos)}
    ${checkboxHtml("opt-spouses", "Spouses", opts.spouses)}
    ${checkboxHtml("opt-places", "Places", opts.places)}
    ${checkboxHtml("opt-marriage", "Marriages", opts.marriage)}
    ${checkboxHtml("opt-numbers", "d'Aboville numbers", opts.numbers)}
    ${checkboxHtml("opt-colour", "Colour by sex", opts.colour)}
  `;
  shell.addPrintButton();

  shell.body.innerHTML = `
    <h2 class="report-title"></h2>
    <p class="muted report-subtitle"></p>
    <div class="pedigree-wrap"><svg class="pedigree-svg"></svg></div>
    <p class="muted no-print pedigree-hint">Click a person to make them the starting person; &#9656; means there are further descendants.</p>
  `;
  const svg = shell.body.querySelector(".pedigree-svg");

  let data = null;
  const load = async () => {
    try {
      data = await api.getDescendantChart(personId, opts.gens);
    } catch (err) {
      showError(shell.body, err);
      return false;
    }
    shell.setPersonName(data.root.name);
    const asOf = asOfText();
    const birthYear = data.root.birth_year ? ` ${data.root.birth_year}` : "";
    document.title = `Descendants of ${data.root.name}${birthYear} as of ${asOf}`;
    shell.body.querySelector(".report-title").textContent = `Descendants of ${data.root.name}`;
    shell.body.querySelector(".report-subtitle").textContent = `as of ${asOf}`;
    return true;
  };
  const render = () => {
    drawDescendantChart(svg, data.root, {
      ...opts,
      onSelect: (id) => {
        location.hash = reportHref("descendants", id, toQuery());
      },
    });
    replaceQuery("descendants", personId, toQuery());
  };

  if (!(await load())) return;
  render();

  shell.toolbar.querySelector("#opt-gens").addEventListener("change", async (e) => {
    opts.gens = Number(e.target.value);
    if (await load()) render();
  });
  shell.toolbar.querySelector("#opt-dates").addEventListener("change", (e) => {
    opts.dates = e.target.value;
    render();
  });
  for (const name of toggles) {
    shell.toolbar.querySelector(`#opt-${name}`).addEventListener("change", (e) => {
      opts[name] = e.target.checked;
      render();
    });
  }
}
