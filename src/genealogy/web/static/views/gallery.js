import { api } from "../api.js";
import { esc, openFormModal, confirmModal } from "../ui.js";

/** A person's main photo, with a count badge when they have more. Clicking
 * opens the gallery (see wirePortrait). Pass `small` for compact layouts. */
export function renderPortrait(person, { small = false } = {}) {
  const media = person?.media || [];
  if (media.length === 0) return "";
  const main = media.find((m) => m.is_primary) || media[0];
  const caption = [main.title, main.date_raw].filter(Boolean).join(" · ");
  return `
    <button class="portrait${small ? " small" : ""}" data-portrait-person="${person.id}" title="${esc(caption || "View photos")}">
      <img src="${esc(main.thumb_url)}" alt="${esc(main.title || person.name)}" />
      ${media.length > 1 ? `<span class="portrait-badge">${media.length}${small ? "" : " photos"}</span>` : ""}
    </button>`;
}

export function wirePortrait(person, refresh, container) {
  if (!person) return;
  const btn = container.querySelector(`[data-portrait-person="${person.id}"]`);
  if (!btn) return;
  const media = person.media;
  const start = Math.max(0, media.findIndex((m) => m.is_primary));
  btn.addEventListener("click", () => openGallery(person, start, refresh));
}

function captionHtml(m) {
  const bits = [];
  if (m.date_raw) bits.push(esc(m.date_raw));
  else bits.push('<span class="muted">undated</span>');
  if (m.age) bits.push(`aged ${esc(m.age)}`);
  return `
    <div class="gallery-title">${m.title ? esc(m.title) : '<span class="muted">(untitled)</span>'}
      ${m.is_primary ? '<span class="pill living">main photo</span>' : ""}</div>
    <div class="muted">${bits.join(" &middot; ")}</div>
    ${m.warning ? `<div class="gallery-warning">&#9888; ${esc(m.warning)}</div>` : ""}
    ${m.note ? `<div class="gallery-note">${esc(m.note)}</div>` : ""}`;
}

function openGallery(person, startIndex, refresh) {
  const media = person.media;
  let index = startIndex;

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop gallery-backdrop";
  backdrop.innerHTML = `
    <div class="gallery" role="dialog" aria-label="Photos of ${esc(person.name)}">
      <div class="gallery-stage">
        <button class="gallery-nav prev" aria-label="Previous">&#8249;</button>
        <a class="gallery-image-link" target="_blank" rel="noopener"><img class="gallery-image" alt="" /></a>
        <button class="gallery-nav next" aria-label="Next">&#8250;</button>
      </div>
      <div class="gallery-info">
        <div class="gallery-caption"></div>
        <div class="actions">
          <button class="make-main">Make main photo</button>
          <button class="edit-photo">Edit details</button>
          <button class="remove-photo danger">Remove</button>
          <button class="close-gallery">Close</button>
        </div>
      </div>
      <div class="gallery-strip">
        ${media
          .map(
            (m, i) => `<button class="gallery-thumb" data-index="${i}" title="${esc(m.date_raw || "undated")}">
              <img src="${esc(m.thumb_url)}" alt="" /><span>${esc(m.date_raw || "?")}</span></button>`
          )
          .join("")}
      </div>
    </div>`;
  document.body.appendChild(backdrop);

  const el = (sel) => backdrop.querySelector(sel);
  let changed = false;

  function show(i) {
    index = (i + media.length) % media.length;
    const m = media[index];
    el(".gallery-image").src = m.web_url;
    el(".gallery-image").alt = m.title || person.name;
    el(".gallery-image-link").href = m.original_url;
    el(".gallery-caption").innerHTML = captionHtml(m);
    el(".make-main").disabled = m.is_primary;
    backdrop.querySelectorAll(".gallery-thumb").forEach((t) =>
      t.classList.toggle("active", Number(t.dataset.index) === index)
    );
    const single = media.length < 2;
    el(".prev").hidden = single;
    el(".next").hidden = single;
    el(".gallery-strip").hidden = single;
  }

  async function close() {
    document.removeEventListener("keydown", onKey);
    backdrop.remove();
    if (changed) await refresh();
  }

  function onKey(e) {
    if (document.querySelector(".modal-backdrop:not(.gallery-backdrop)")) return; // an edit form is open
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") show(index - 1);
    else if (e.key === "ArrowRight") show(index + 1);
  }

  document.addEventListener("keydown", onKey);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  el(".close-gallery").addEventListener("click", close);
  el(".prev").addEventListener("click", () => show(index - 1));
  el(".next").addEventListener("click", () => show(index + 1));
  backdrop.querySelectorAll(".gallery-thumb").forEach((t) =>
    t.addEventListener("click", () => show(Number(t.dataset.index)))
  );

  el(".make-main").addEventListener("click", async () => {
    await api.setPrimaryMedia(person.id, media[index].id);
    media.forEach((m, i) => (m.is_primary = i === index));
    changed = true;
    show(index);
  });

  el(".edit-photo").addEventListener("click", () => {
    const m = media[index];
    openFormModal({
      title: "Edit photo details",
      fields: [
        { name: "title", label: "Caption" },
        { name: "date_raw", label: "Date taken (e.g. ABT 1915)" },
        { name: "note", label: "Note", type: "textarea" },
      ],
      values: m,
      onSubmit: async (data) => {
        await api.updateMedia(m.id, data);
        await close();
        changed = false;
        await refresh();
      },
    });
  });

  el(".remove-photo").addEventListener("click", async () => {
    const ok = await confirmModal(
      `Remove this photo from ${person.name}? The image file stays in the media folder.`,
      { confirmLabel: "Remove" }
    );
    if (!ok) return;
    await api.unlinkMedia(person.id, media[index].id);
    changed = true;
    await close();
  });

  show(index);
}
