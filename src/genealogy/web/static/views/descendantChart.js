/* Descendant chart: the mirror image of the ancestor (pedigree) chart. The
 * starting person is on the left, their children in the next column to the
 * right, and so on, one column per generation. Spouses (optional) sit in
 * smaller boxes tucked under each person, and each union's children hang
 * off that spouse's box. Drawn as SVG at natural size, like the pedigree,
 * so it scrolls on screen and scales to the page when printed. `root` is
 * the nested structure returned by GET /api/reports/descendant-chart/{id}. */

import {
  LINE_H,
  PAD,
  PHOTO_W,
  PHOTO_H,
  COL_GAP,
  ROW_GAP,
  CHAR_W,
  NAME_CHAR_W,
  truncate,
  wrapName,
  detailLines,
  appendPhotos,
} from "./pedigree.js";

const SPOUSE_INDENT = 16;
const SPOUSE_GAP = 4;
const SPOUSE_PHOTO_W = 28;
const SPOUSE_PHOTO_H = 35;
const SPOUSE_NAME_CHAR_W = 6.4; // at 11px semi-bold
const NUMBER_CHAR_W = 5.6; // at 10px

function lifespanLine(person, opts) {
  if (opts.dates === "none") return "";
  const b = opts.dates === "years" ? person.birth_year : person.birth_date_raw;
  const d = opts.dates === "years" ? person.death_year : person.death_date_raw;
  if (!b && !d) return person.is_living ? "living" : "";
  return `${b || "?"} – ${d || (person.is_living ? "living" : "")}`.trim();
}

function unionMarriageLine(union, opts) {
  if (!opts.marriage) return "";
  const date = opts.dates === "years" ? union.marriage_year : opts.dates === "none" ? null : union.marriage_date_raw;
  const bits = [date, opts.places ? union.marriage_place : null].filter(Boolean).join(", ");
  return bits ? `m. ${bits}` : "";
}

/** Flatten the API tree into layout nodes: each knows its unions (for
 * spouse boxes) and its children, tagged with which union they came from.
 * Children get d'Aboville numbers (1, 1.1, 1.2, 1.2.1, …). */
function buildNodes(person, number, depth) {
  const node = { person, number, depth, unions: person.unions || [], kids: [] };
  let i = 0;
  node.unions.forEach((union, u) => {
    for (const child of union.children) {
      i += 1;
      const kid = buildNodes(child, `${number}.${i}`, depth + 1);
      kid.unionIndex = u;
      kid.parent = node;
      node.kids.push(kid);
    }
  });
  return node;
}

function eachNode(node, fn) {
  fn(node);
  node.kids.forEach((k) => eachNode(k, fn));
}

/** Simple left-to-right tidy layout: leaves stack down the page in order,
 * and each parent is centred on the span of its children (pushing the
 * children down if the parent's block — box plus spouse boxes — is taller
 * than the room above). Returns the bottom edge of the subtree. */
function layout(node, top, dims) {
  node.x = node.depth * (dims.boxW + COL_GAP);
  if (!node.kids.length) {
    node.y = top;
    return top + node.blockH;
  }
  let cursor = top;
  let bottom = top;
  node.kids.forEach((kid, i) => {
    if (i > 0) {
      const prev = node.kids[i - 1];
      // A little more air between siblings that head their own families.
      cursor += prev.kids.length || kid.kids.length || prev.unionIndex !== kid.unionIndex ? ROW_GAP * 2 : ROW_GAP;
    }
    bottom = layout(kid, cursor, dims);
    cursor = bottom;
  });
  const first = node.kids[0];
  const last = node.kids[node.kids.length - 1];
  const centre = (first.y + last.y + dims.boxH) / 2;
  node.y = centre - node.blockH / 2;
  if (node.y < top) {
    const delta = top - node.y;
    node.kids.forEach((k) => eachNode(k, (n) => (n.y += delta)));
    bottom += delta;
    node.y = top;
  }
  return Math.max(bottom, node.y + node.blockH);
}

export function drawDescendantChart(svgEl, rootData, opts) {
  const boxW = opts.places ? 270 : 210;
  const showPhotos = opts.photos;
  const stripe = opts.colour ? 3 : 0;

  const root = buildNodes(rootData, "1", 0);
  let longestNumber = 1;
  eachNode(root, (n) => (longestNumber = Math.max(longestNumber, n.number.length)));
  const numberW = opts.numbers ? Math.ceil(longestNumber * NUMBER_CHAR_W) + 8 : 8;

  const textX = PAD + (showPhotos ? PHOTO_W + PAD : 0) + stripe;
  const textW = boxW - textX - PAD - Math.max(numberW, 12); // room for the number / "more" arrow
  const maxDetail = (opts.dates !== "none" || opts.places ? 2 : 0) + (!opts.spouses && opts.marriage ? 1 : 0);
  const boxH = Math.max((2 + maxDetail) * LINE_H + PAD * 2 - 2, showPhotos ? PHOTO_H + PAD * 2 : 0);

  const spouseW = boxW - SPOUSE_INDENT;
  const spouseTextX = PAD + (showPhotos ? SPOUSE_PHOTO_W + PAD : 0) + stripe;
  const spouseTextW = spouseW - spouseTextX - PAD;
  const spouseLines = 1 + (opts.dates !== "none" ? 1 : 0) + (opts.marriage ? 1 : 0);
  const spouseH = Math.max(spouseLines * LINE_H + PAD + 4, showPhotos ? SPOUSE_PHOTO_H + 8 : 0);

  eachNode(root, (n) => {
    n.blockH = boxH + (opts.spouses ? n.unions.length * (SPOUSE_GAP + spouseH) : 0);
  });
  const dims = { boxW, boxH };
  layout(root, 0, dims);

  let maxDepth = 0;
  let maxY = 0;
  eachNode(root, (n) => {
    maxDepth = Math.max(maxDepth, n.depth);
    maxY = Math.max(maxY, n.y + n.blockH);
  });

  const margin = 4;
  const width = (maxDepth + 1) * (boxW + COL_GAP) - COL_GAP + margin * 2;
  const height = maxY + margin * 2;

  const svg = d3.select(svgEl);
  svg.selectAll("*").remove();
  svg
    .attr("viewBox", `0 0 ${width} ${height}`)
    .attr("width", width)
    .attr("height", height)
    .classed("colour", !!opts.colour);

  const defs = svg.append("defs");
  defs.append("clipPath").attr("id", "desc-photo-clip").append("rect").attr("width", PHOTO_W).attr("height", PHOTO_H).attr("rx", 3);
  defs
    .append("clipPath")
    .attr("id", "desc-spouse-photo-clip")
    .append("rect")
    .attr("width", SPOUSE_PHOTO_W)
    .attr("height", SPOUSE_PHOTO_H)
    .attr("rx", 3);

  const g = svg.append("g").attr("transform", `translate(${margin},${margin})`);

  // Spouse boxes, positioned under their person's box.
  const spouseBoxes = [];
  if (opts.spouses) {
    eachNode(root, (n) => {
      n.spouseBoxes = n.unions.map((union, u) => ({
        owner: n,
        union,
        x: n.x + SPOUSE_INDENT,
        y: n.y + boxH + SPOUSE_GAP + u * (SPOUSE_GAP + spouseH),
      }));
      spouseBoxes.push(...n.spouseBoxes);
    });
  }

  // Elbow connectors from each union (the spouse's box, or the person's own
  // box when spouses are hidden) out to a spine, then to each child.
  const links = [];
  eachNode(root, (n) => {
    for (const kid of n.kids) {
      const sb = opts.spouses ? n.spouseBoxes[kid.unionIndex] : null;
      const x1 = n.x + boxW;
      const y1 = sb ? sb.y + spouseH / 2 : n.y + boxH / 2;
      const mx = x1 + COL_GAP / 2;
      const y2 = kid.y + boxH / 2;
      links.push(`M${x1},${y1}H${mx}V${y2}H${kid.x}`);
    }
    // Bracket tying the spouse boxes to the person.
    if (opts.spouses && n.unions.length) {
      const last = n.spouseBoxes[n.spouseBoxes.length - 1];
      const bx = n.x + SPOUSE_INDENT / 2;
      let d = `M${bx},${n.y + boxH}V${last.y + spouseH / 2}`;
      for (const sb of n.spouseBoxes) d += `M${bx},${sb.y + spouseH / 2}H${sb.x}`;
      links.push(d);
    }
  });
  g.selectAll("path.pedigree-link").data(links).join("path").attr("class", "pedigree-link").attr("d", (d) => d);

  const allNodes = [];
  eachNode(root, (n) => allNodes.push(n));

  // ---- Person boxes ----
  const nodes = g
    .selectAll("g.pedigree-node.desc-person")
    .data(allNodes)
    .join("g")
    .attr("class", (d) => `pedigree-node desc-person ${d.person.sex || "U"}`)
    .attr("transform", (d) => `translate(${d.x},${d.y})`)
    .on("click", (_e, d) => opts.onSelect?.(d.person.id));

  nodes.append("title").text((d) => {
    const p = d.person;
    return [p.name, ...detailLines(p, { ...opts, dates: opts.dates === "none" ? "full" : opts.dates, places: true })].join("\n");
  });
  nodes.append("rect").attr("class", "pedigree-box").attr("width", boxW).attr("height", boxH).attr("rx", 5);
  if (opts.colour) {
    nodes.append("rect").attr("class", "pedigree-stripe").attr("width", 4).attr("height", boxH - 2).attr("x", 1).attr("y", 1).attr("rx", 2);
  }
  if (showPhotos) {
    appendPhotos(nodes, {
      x: PAD + stripe,
      y: (boxH - PHOTO_H) / 2,
      w: PHOTO_W,
      h: PHOTO_H,
      clipId: "desc-photo-clip",
      url: (d) => d.person.thumb_url,
    });
  }

  nodes.each(function (d) {
    const p = d.person;
    const group = d3.select(this);
    const nameLines = wrapName(p.name, Math.floor(textW / NAME_CHAR_W));
    const details = detailLines(p, opts).map((t) => truncate(t, Math.floor(textW / CHAR_W)));
    // Marriages live on the spouse boxes; with spouses hidden, a single
    // marriage still fits in the person's own box.
    if (!opts.spouses && d.unions.length === 1) {
      const m = unionMarriageLine(d.unions[0], opts);
      if (m) details.push(truncate(m, Math.floor(textW / CHAR_W)));
    }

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
      group.append("text").attr("class", "pedigree-number").attr("x", boxW - 5).attr("y", 11).attr("text-anchor", "end").text(d.number);
    }
    if (p.has_more_descendants) {
      group.append("text").attr("class", "pedigree-more").attr("x", boxW - 4).attr("y", boxH / 2 + 4).attr("text-anchor", "end").text("▸");
    }
  });

  // ---- Spouse boxes ----
  if (!opts.spouses) return;
  const spouses = g
    .selectAll("g.pedigree-node.desc-spouse")
    .data(spouseBoxes)
    .join("g")
    .attr("class", (d) => `pedigree-node desc-spouse ${d.union.spouse?.sex || "U"}${d.union.spouse ? "" : " unknown"}`)
    .attr("transform", (d) => `translate(${d.x},${d.y})`)
    .on("click", (_e, d) => d.union.spouse && opts.onSelect?.(d.union.spouse.id));

  spouses.append("title").text((d) => {
    const s = d.union.spouse;
    const m = unionMarriageLine(d.union, { ...opts, marriage: true, dates: "full", places: true });
    if (!s) return ["Spouse unknown", m].filter(Boolean).join("\n");
    return [`Spouse of ${d.owner.person.name}: ${s.name}`, ...detailLines(s, { ...opts, dates: "full", places: true }), m]
      .filter(Boolean)
      .join("\n");
  });
  spouses.append("rect").attr("class", "pedigree-box").attr("width", spouseW).attr("height", spouseH).attr("rx", 4);
  if (opts.colour) {
    spouses.append("rect").attr("class", "pedigree-stripe").attr("width", 4).attr("height", spouseH - 2).attr("x", 1).attr("y", 1).attr("rx", 2);
  }
  if (showPhotos) {
    appendPhotos(spouses, {
      x: PAD + stripe,
      y: (spouseH - SPOUSE_PHOTO_H) / 2,
      w: SPOUSE_PHOTO_W,
      h: SPOUSE_PHOTO_H,
      clipId: "desc-spouse-photo-clip",
      url: (d) => d.union.spouse?.thumb_url,
    });
  }
  spouses.each(function (d) {
    const s = d.union.spouse;
    const lines = [];
    lines.push({ cls: "desc-spouse-name", text: truncate(s ? s.name : "Spouse unknown", Math.floor(spouseTextW / SPOUSE_NAME_CHAR_W)) });
    const life = s ? lifespanLine(s, opts) : "";
    if (life) lines.push({ cls: "pedigree-detail", text: truncate(life, Math.floor(spouseTextW / CHAR_W)) });
    const m = unionMarriageLine(d.union, opts);
    if (m) lines.push({ cls: "pedigree-detail", text: truncate(m, Math.floor(spouseTextW / CHAR_W)) });

    let y = spouseH / 2 - (lines.length * LINE_H) / 2 + LINE_H * 0.75;
    const text = d3.select(this).append("text").attr("x", spouseTextX);
    for (const line of lines) {
      text.append("tspan").attr("class", line.cls).attr("x", spouseTextX).attr("y", y).text(line.text);
      y += LINE_H;
    }
  });
}
