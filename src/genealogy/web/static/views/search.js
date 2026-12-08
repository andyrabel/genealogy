import { api } from "../api.js";
import { esc } from "../ui.js";

export async function renderSearch(app) {
  const state = {
    q: "", surname: "", birth_from: "", birth_to: "", has_photo: false,
    sortCol: "name", sortDir: "asc", page: 1, page_size: 25,
  };

  const container = document.createElement("div");
  container.innerHTML = `
    <div class="card">
      <h2>Browse individuals</h2>
      <div class="search-row">
        <input id="q" placeholder="Name contains…" />
        <input id="surname" placeholder="Surname" style="max-width:160px" />
        <input id="birth_from" placeholder="Birth year from" style="max-width:140px" />
        <input id="birth_to" placeholder="Birth year to" style="max-width:140px" />
        <label class="checkbox-filter"><input type="checkbox" id="has_photo" /> Has photo</label>
        <button id="search-btn" class="primary">Search</button>
      </div>
      <table>
        <thead><tr>
          <th class="thumb-col sortable" data-sort="photo" data-label="" title="Sort by photo"></th>
          <th class="sortable" data-sort="name" data-label="Name"></th>
          <th class="sortable" data-sort="sex" data-label="Sex"></th>
          <th class="sortable" data-sort="birth" data-label="Birth"></th>
          <th class="sortable" data-sort="death" data-label="Death"></th>
        </tr></thead>
        <tbody id="results"></tbody>
      </table>
      <div class="pagination">
        <button id="prev-page">&laquo; Prev</button>
        <span id="page-info" class="muted"></span>
        <button id="next-page">Next &raquo;</button>
      </div>
    </div>
  `;
  app.appendChild(container);

  const tbody = container.querySelector("#results");
  const pageInfo = container.querySelector("#page-info");
  const prevBtn = container.querySelector("#prev-page");
  const nextBtn = container.querySelector("#next-page");
  const sortHeaders = container.querySelectorAll("th[data-sort]");
  // First click on a column: photo shows people with photos first; others go ascending.
  const firstDir = { photo: "desc" };

  function updateSortHeader() {
    sortHeaders.forEach((th) => {
      const active = th.dataset.sort === state.sortCol;
      const arrow = active ? (state.sortDir === "asc" ? " ▲" : " ▼") : "";
      th.textContent = (th.dataset.label || (active ? "📷" : "")) + arrow;
      th.classList.toggle("sorted", active);
    });
  }

  async function load() {
    const params = { page: state.page, page_size: state.page_size, sort: `${state.sortCol}_${state.sortDir}` };
    if (state.q) params.q = state.q;
    if (state.surname) params.surname = state.surname;
    if (state.birth_from) params.birth_from = state.birth_from;
    if (state.birth_to) params.birth_to = state.birth_to;
    if (state.has_photo) params.has_photo = "true";

    const data = await api.listIndividuals(params);

    tbody.innerHTML =
      data.results
        .map(
          (r) => `
        <tr class="clickable" data-id="${r.id}">
          <td class="thumb-col">${r.thumb_url ? `<img class="list-thumb" src="${esc(r.thumb_url)}" alt="" loading="lazy" />` : ""}</td>
          <td>${esc(r.name)}</td>
          <td>${r.sex ? `<span class="pill ${esc(r.sex)}">${esc(r.sex)}</span>` : ""}</td>
          <td>${esc(r.birth_date_raw)}</td>
          <td>${esc(r.death_date_raw)}${!r.death_date_raw && r.is_living ? '<span class="pill living">living?</span>' : ""}</td>
        </tr>`
        )
        .join("") || `<tr><td colspan="5" class="muted">No results.</td></tr>`;

    tbody.querySelectorAll("tr[data-id]").forEach((tr) => {
      tr.addEventListener("click", () => {
        location.hash = `#/person/${tr.dataset.id}`;
      });
    });

    const totalPages = Math.max(1, Math.ceil(data.total / data.page_size));
    pageInfo.textContent = `Page ${data.page} of ${totalPages} (${data.total} total)`;
    prevBtn.disabled = data.page <= 1;
    nextBtn.disabled = data.page >= totalPages;
  }

  function applyFiltersFromInputs() {
    state.q = container.querySelector("#q").value.trim();
    state.surname = container.querySelector("#surname").value.trim();
    state.birth_from = container.querySelector("#birth_from").value.trim();
    state.birth_to = container.querySelector("#birth_to").value.trim();
    state.has_photo = container.querySelector("#has_photo").checked;
    state.page = 1;
    load();
  }

  container.querySelector("#search-btn").addEventListener("click", applyFiltersFromInputs);
  container.querySelector("#has_photo").addEventListener("change", applyFiltersFromInputs);
  container.querySelectorAll(".search-row input").forEach((input) => {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") applyFiltersFromInputs();
    });
  });
  prevBtn.addEventListener("click", () => {
    state.page--;
    load();
  });
  nextBtn.addEventListener("click", () => {
    state.page++;
    load();
  });
  sortHeaders.forEach((th) => {
    th.addEventListener("click", () => {
      const col = th.dataset.sort;
      if (col === state.sortCol) state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
      else {
        state.sortCol = col;
        state.sortDir = firstDir[col] || "asc";
      }
      state.page = 1;
      updateSortHeader();
      load();
    });
  });

  updateSortHeader();
  await load();
}
