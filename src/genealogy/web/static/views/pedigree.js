/* Ancestor (pedigree) chart: the starting person on the left, parents to the
 * right of them (father above mother), and so on, one column per generation.
 * Drawn as SVG at natural size so it scrolls on screen and scales to the
 * page when printed. `root` is the nested structure returned by
 * GET /api/reports/ancestors/{id}. */

export const PEDIGREE_DATE_MODES = [
  { value: "full", label: "Full dates" },
  { value: "years", label: "Years only" },
  { value: "none", label: "None" },
];

export const LINE_H = 14;
export const PAD = 8;
export const PHOTO_W = 44;
export const PHOTO_H = 55;
export const COL_GAP = 36;
export const ROW_GAP = 10;
export const CHAR_W = 6.1; // rough average glyph width at 11px, for truncation
export const NAME_CHAR_W = 7.0; // at 12px bold

export function truncate(text, maxChars) {
  if (!text) return "";
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(maxChars - 1, 1))}…`;
}

/** Break a name onto at most two lines at a word boundary. */
export function wrapName(name, maxChars) {
  if (name.length <= maxChars) return [name];
  const words = name.split(" ");
  let first = "";
  while (words.length && (first ? `${first} ${words[0]}` : words[0]).length <= maxChars) {
    first = first ? `${first} ${words.shift()}` : words.shift();
  }
  if (!first) first = words.shift();
  return [first, truncate(words.join(" "), maxChars)].filter(Boolean);
}

export function eventLine(label, dateRaw, year, place, opts) {
  let date = "";
  if (opts.dates === "full") date = dateRaw || "";
  else if (opts.dates === "years") date = year || "";
  const bits = [date, opts.places ? place : null].filter(Boolean).join(", ");
  return bits ? `${label} ${bits}` : "";
}

export function detailLines(person, opts) {
  const lines = [];
  if (opts.dates !== "none" || opts.places) {
    const b = eventLine("b.", person.birth_date_raw, person.birth_year, person.birth_place, opts);
    const d = eventLine("d.", person.death_date_raw, person.death_year, person.death_place, opts);
    if (b) lines.push(b);
    if (d) lines.push(d);
    else if (opts.dates !== "none" && person.is_living && !person.death_date_raw) lines.push("living");
  }
  return lines;
}

/** The parents' marriage, shown in the father's box (or the mother's, if
 * the father is unknown) — the conventional place on a pedigree chart. */
function marriageLine(child, opts) {
  if (!opts.marriage) return "";
  const date = opts.dates === "years" ? child.parents_marriage_year : opts.dates === "none" ? null : child.parents_marriage_date_raw;
  const bits = [date, opts.places ? child.parents_marriage_place : null].filter(Boolean).join(", ");
  return bits ? `m. ${bits}` : "";
}

function toHierarchy(node) {
  const parents = [];
  if (node.father) parents.push({ ...toHierarchy(node.father), role: "father", childNode: node });
  if (node.mother) {
    parents.push({ ...toHierarchy(node.mother), role: "mother", childNode: node, fatherKnown: !!node.father });
  }
  return { person: node, children: parents };
}

/** Add a portrait (or a silhouette placeholder) to each node in `nodes`.
 * `clipId` names a rounded-rect clipPath of size w×h already in <defs>. */
export function appendPhotos(nodes, { x, y, w, h, clipId, url }) {
  const photo = nodes.append("g").attr("transform", `translate(${x},${y})`);
  photo.append("rect").attr("class", "pedigree-photo-bg").attr("width", w).attr("height", h).attr("rx", 3);
  photo
    .filter((d) => url(d))
    .append("image")
    .attr("href", (d) => url(d))
    .attr("width", w)
    .attr("height", h)
    .attr("preserveAspectRatio", "xMidYMin slice")
    .attr("clip-path", `url(#${clipId})`);
  photo
    .filter((d) => !url(d))
    .append("path")
    .attr("class", "pedigree-silhouette")
    .attr(
      "d",
      `M${w / 2},${h * 0.22}a${w * 0.18},${w * 0.18} 0 1,0 0.01,0Z` +
        `M${w * 0.18},${h * 0.92}c0,-${h * 0.3} ${w * 0.64},-${h * 0.3} ${w * 0.64},0Z`
    );
}

export function drawPedigree(svgEl, rootData, opts) {
  const boxW = opts.places ? 270 : 210;
  const showPhotos = opts.photos;
  const textX = PAD + (showPhotos ? PHOTO_W + PAD : 0) + (opts.colour ? 3 : 0);
  const textW = boxW - textX - PAD - (opts.numbers ? 20 : 8); // room for the number / "more" arrow

  // Box height is uniform so columns line up: enough for a two-line name
  // and the largest possible set of detail lines for these options.
  const maxDetail = (opts.dates !== "none" || opts.places ? 2 : 0) + (opts.marriage ? 1 : 0);
  const textH = (2 + maxDetail) * LINE_H;
  const boxH = Math.max(textH + PAD * 2 - 2, showPhotos ? PHOTO_H + PAD * 2 : 0);

  const root = d3.hierarchy(toHierarchy(rootData));
  d3
    .tree()
    .nodeSize([boxH + ROW_GAP, boxW + COL_GAP])
    .separation((a, b) => (a.parent === b.parent ? 1 : 1.15))(root);

  // d3.tree lays out top-down; swap axes so generations run left to right.
  let minY = Infinity;
  let maxY = -Infinity;
  root.each((d) => {
    d.px = d.depth * (boxW + COL_GAP);
    d.py = d.x - boxH / 2;
    minY = Math.min(minY, d.py);
    maxY = Math.max(maxY, d.py + boxH);
  });
  const margin = 4;
  const width = (root.height + 1) * (boxW + COL_GAP) - COL_GAP + margin * 2;
  const height = maxY - minY + margin * 2;

  const svg = d3.select(svgEl);
  svg.selectAll("*").remove();
  svg
    .attr("viewBox", `0 0 ${width} ${height}`)
    .attr("width", width)
    .attr("height", height)
    .classed("colour", !!opts.colour);

  const defs = svg.append("defs");
  defs
    .append("clipPath")
    .attr("id", "pedigree-photo-clip")
    .append("rect")
    .attr("width", PHOTO_W)
    .attr("height", PHOTO_H)
    .attr("rx", 3);

  const g = svg.append("g").attr("transform", `translate(${margin},${margin - minY})`);

  // Elbow connectors: from the child's right edge out to a spine, then to
  // each parent's left edge.
  g.selectAll("path.pedigree-link")
    .data(root.links())
    .join("path")
    .attr("class", "pedigree-link")
    .attr("d", (l) => {
      const x1 = l.source.px + boxW;
      const y1 = l.source.py + boxH / 2;
      const x2 = l.target.px;
      const y2 = l.target.py + boxH / 2;
      const mx = x1 + COL_GAP / 2;
      return `M${x1},${y1}H${mx}V${y2}H${x2}`;
    });

  const nodes = g
    .selectAll("g.pedigree-node")
    .data(root.descendants())
    .join("g")
    .attr("class", (d) => `pedigree-node ${d.data.person.sex || "U"}`)
    .attr("transform", (d) => `translate(${d.px},${d.py})`)
    .on("click", (_e, d) => opts.onSelect?.(d.data.person.id));

  nodes.append("title").text((d) => {
    const p = d.data.person;
    const lines = [p.name, ...detailLines(p, { ...opts, dates: opts.dates === "none" ? "full" : opts.dates, places: true })];
    return lines.join("\n");
  });

  nodes.append("rect").attr("class", "pedigree-box").attr("width", boxW).attr("height", boxH).attr("rx", 5);

  if (opts.colour) {
    nodes
      .append("rect")
      .attr("class", "pedigree-stripe")
      .attr("width", 4)
      .attr("height", boxH - 2)
      .attr("x", 1)
      .attr("y", 1)
      .attr("rx", 2);
  }

  if (showPhotos) {
    appendPhotos(nodes, {
      x: PAD + (opts.colour ? 3 : 0),
      y: (boxH - PHOTO_H) / 2,
      w: PHOTO_W,
      h: PHOTO_H,
      clipId: "pedigree-photo-clip",
      url: (d) => d.data.person.thumb_url,
    });
  }

  nodes.each(function (d) {
    const p = d.data.person;
    const group = d3.select(this);
    const nameLines = wrapName(p.name, Math.floor(textW / NAME_CHAR_W));
    const details = detailLines(p, opts).map((t) => truncate(t, Math.floor(textW / CHAR_W)));
    const isMarriageHolder = d.data.role === "father" || (d.data.role === "mother" && !d.data.fatherKnown);
    const m = isMarriageHolder ? marriageLine(d.data.childNode, opts) : "";
    if (m) details.push(truncate(m, Math.floor(textW / CHAR_W)));

    const total = nameLines.length + details.length;
    let y = boxH / 2 - (total * LINE_H) / 2 + LINE_H * 0.75;

    const text = group.append("text").attr("x", textX);
    nameLines.forEach((line) => {
      text.append("tspan").attr("class", "pedigree-name").attr("x", textX).attr("y", y).text(line);
      y += LINE_H;
    });
    details.forEach((line) => {
      text.append("tspan").attr("class", "pedigree-detail").attr("x", textX).attr("y", y).text(line);
      y += LINE_H;
    });

    if (opts.numbers) {
      group
        .append("text")
        .attr("class", "pedigree-number")
        .attr("x", boxW - 5)
        .attr("y", 11)
        .attr("text-anchor", "end")
        .text(p.ahnentafel);
    }
    if (p.has_more_ancestors) {
      group
        .append("text")
        .attr("class", "pedigree-more")
        .attr("x", boxW - 4)
        .attr("y", boxH / 2 + 4)
        .attr("text-anchor", "end")
        .text("▸");
    }
  });
}
