import { renderSearch } from "./views/search.js";
import { renderPerson } from "./views/person.js";
import { renderFamily } from "./views/family.js";
import { renderFamilies } from "./views/families.js";
import { renderTree } from "./views/tree.js";
import { renderSources } from "./views/sources.js";
import {
  renderReportsIndex,
  renderOutlineReport,
  renderDirectLineReport,
  renderAncestorReport,
  renderDescendantReport,
} from "./views/reports.js";
import { showError } from "./ui.js";

const app = document.getElementById("app");

const REPORT_VIEWS = {
  outline: renderOutlineReport,
  direct: renderDirectLineReport,
  ancestors: renderAncestorReport,
  descendants: renderDescendantReport,
};

function parseHash() {
  const raw = location.hash.slice(1) || "/";
  const [path, queryString] = raw.split("?");
  const parts = path.split("/").filter(Boolean);
  return { parts, query: new URLSearchParams(queryString || "") };
}

async function route() {
  const { parts, query } = parseHash();
  app.innerHTML = "";
  document.title = "Genealogy";

  try {
    if (parts.length === 0) {
      await renderSearch(app);
    } else if (parts[0] === "person" && parts[1]) {
      await renderPerson(app, Number(parts[1]));
    } else if (parts[0] === "families") {
      await renderFamilies(app);
    } else if (parts[0] === "family" && parts[1]) {
      await renderFamily(app, Number(parts[1]));
    } else if (parts[0] === "tree" && parts[1] && ["outline", "direct"].includes(query.get("view"))) {
      // Old links: these reports now live under the Reports menu.
      const target = query.get("target");
      location.replace(`#/reports/${query.get("view")}/${parts[1]}${target ? `?target=${target}` : ""}`);
    } else if (parts[0] === "tree" && parts[1]) {
      const direction = query.get("direction") === "descendants" ? "descendants" : "ancestors";
      const generations = Math.max(2, Math.min(8, Number(query.get("generations")) || 5));
      await renderTree(app, Number(parts[1]), { direction, generations });
    } else if (parts[0] === "reports" && parts.length === 1) {
      await renderReportsIndex(app);
    } else if (parts[0] === "reports" && parts[2] && Object.hasOwn(REPORT_VIEWS, parts[1])) {
      await REPORT_VIEWS[parts[1]](app, Number(parts[2]), query);
    } else if (parts[0] === "sources") {
      await renderSources(app);
    } else {
      app.innerHTML = '<div class="card">Not found. <a href="#/">Go back</a></div>';
    }
  } catch (err) {
    showError(app, err);
  }
}

window.addEventListener("hashchange", route);
window.addEventListener("DOMContentLoaded", route);
