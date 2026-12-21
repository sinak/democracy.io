// Step 2 of 2 for the district maps on House members' pages (see README.md here).
// Turns prepare.sh's output into one small SVG per district and one list of cities and
// counties per Congress. No dependencies.
//
// Usage (from apps/web): node scripts/district-maps/build.mjs DATA_DIR CONGRESS [CONGRESS ...]
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const [dir, ...congresses] = process.argv.slice(2);
if (!dir || congresses.length === 0) throw new Error("Usage: build.mjs DATA_DIR CONGRESS [CONGRESS ...]");
const root = join(import.meta.dirname, "..", "..");

// ---------- Cities and counties ----------

const MAX_PLACES = 8;
const MAX_COUNTIES = 6;
/** A city or county shows as "part" when less than this share of its people live in the district. */
const WHOLE = 0.97;
/** Leave out a sliver: under this many people, and under 2% of the district. */
const MIN_PEOPLE = 3000;

// States where towns and townships, not only cities, are what people say they live in.
const TOWN_STATES = new Set(["09", "23", "25", "26", "27", "33", "34", "36", "42", "44", "50", "55"]);
const CDP = "57";
const NYC = "3651000";
const RENAME = {
  "Boise City": "Boise",
  "Milford city": "Milford",
  "Cusseta-Chattahoochee County": "Cusseta",
  "Urban Honolulu": "Honolulu",
  "Nashville-Davidson": "Nashville",
  "Louisville/Jefferson County": "Louisville",
  "Lexington-Fayette": "Lexington",
  "Augusta-Richmond County": "Augusta",
  "Athens-Clarke County": "Athens",
  "Macon-Bibb County": "Macon",
  "San Buenaventura (Ventura)": "Ventura",
  "Butte-Silver Bow": "Butte",
  "Anaconda-Deer Lodge County": "Anaconda",
  "Town of Pecos": "Pecos",
  "Hartsville/Trousdale County": "Hartsville",
  "El Paso de Robles (Paso Robles)": "Paso Robles",
};

/** The city or town a block group belongs to: [id, name], or null for open country. */
function townOf(r) {
  if (r.place_id === NYC) return [r.cousub_id, r.cousub_name]; // Brooklyn, Queens…
  const town = TOWN_STATES.has(r.STATEFP);
  if (r.place_id && !(town && r.place_lsad === CDP)) {
    const name = r.place_name.replace(/ (Town|city \(balance\)|\(balance\))$/, "").replace(/ (metropolitan|metro|unified|consolidated) government$/i, "");
    return [r.place_id, RENAME[name] ?? name];
  }
  if (!town || !r.cousub_id) return null;
  return [r.cousub_id, /township/i.test(r.cousub_full) ? `${r.cousub_name} Township` : r.cousub_name];
}

function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') (cell += '"'), i++;
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(cell), (cell = "");
    else if (c === "\n") row.push(cell), rows.push(row), (row = []), (cell = "");
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  const head = rows.shift();
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

const groups = parseCsv(gunzipSync(readFileSync(join(dir, "block-groups.csv.gz"))).toString("utf8"));
const countyRows = parseCsv(readFileSync(join(dir, "counties.csv"), "utf8"));
const independentCities = new Set(countyRows.filter((r) => / city$/.test(r.county_name)).map((r) => r.county_id.slice(0, 2) + r.county_name.replace(/ city$/, "")));
/** "Orange", but "Baltimore County" where Baltimore city is a county of its own. */
const countyNames = new Map(
  countyRows.map((r) => {
    const short = r.county_name.replace(/ (County|Parish|Municipio)$/, "");
    return [r.county_id, independentCities.has(r.county_id.slice(0, 2) + short) ? r.county_name : short];
  }),
);

/** Without New York City's boroughs, which are counties too. GEOID → { people, towns: [{ name, people, part, lon, lat }], counties: [{ name, people, part }], countyCount } */
function placesByDistrict(congress) {
  const field = `CD${congress}`;
  const totals = new Map();
  const districts = new Map();
  for (const r of groups) {
    const people = Number(r.POPULATION);
    const geoid = r[field];
    // A few points by a state line land in the neighbor's district.
    if (!people || geoid?.slice(0, 2) !== r.STATEFP) continue;
    const countyId = r.STATEFP + r.COUNTYFP;
    const d = districts.get(geoid) ?? { people: 0, towns: new Map(), counties: new Map() };
    districts.set(geoid, d);
    d.people += people;
    for (const [kind, found] of [["towns", townOf(r)], ["counties", [countyId, r.place_id === NYC ? null : countyNames.get(countyId)]]]) {
      if (!found?.[0] || !found[1]) continue;
      const [id, name] = found;
      totals.set(id, (totals.get(id) ?? 0) + people);
      const t = d[kind].get(id) ?? { id, name, people: 0, x: 0, y: 0 };
      d[kind].set(id, t);
      t.people += people;
      t.x += people * unwrap(Number(r.LONGITUDE));
      t.y += people * Number(r.LATITUDE);
    }
  }
  const top = (d, kind, max) =>
    [...d[kind].values()]
      .map((t) => ({ name: t.name, people: t.people, part: t.people / totals.get(t.id) < WHOLE, lon: t.x / t.people, lat: t.y / t.people }))
      .filter((t) => t.people >= Math.min(MIN_PEOPLE, d.people * 0.02))
      .sort((a, b) => b.people - a.people || a.name.localeCompare(b.name))
      // Two places with one name (Kailua, Hawaii) would read as a mistake in a list.
      .filter((t, i, all) => all.findIndex((o) => o.name === t.name) === i)
      .slice(0, max);
  return new Map([...districts].map(([geoid, d]) => [geoid, { towns: top(d, "towns", MAX_PLACES), counties: top(d, "counties", MAX_COUNTIES), countyCount: d.counties.size }]));
}

// ---------- Shapes ----------

/** Alaska's islands past 180° go west of the rest instead of on the far side of the map. */
function unwrap(lon) {
  return lon > 172 ? lon - 360 : lon;
}

/** Feature properties and polygons ([[ring, …], …], in degrees) of a one-layer TopoJSON file. */
function readTopo(file) {
  const topo = JSON.parse(readFileSync(join(dir, file), "utf8"));
  const { scale, translate } = topo.transform;
  const arcs = topo.arcs.map((arc) => {
    let x = 0, y = 0;
    // Drop detail finer than about 10 m: some of the files are survey-grade. Done per arc, so
    // neighbors that share one still fit together.
    return simplify(arc.map(([dx, dy]) => [unwrap((x += dx) * scale[0] + translate[0]), (y += dy) * scale[1] + translate[1]]), 0.0001);
  });
  const ring = (ids) =>
    ids.flatMap((id, i) => {
      const pts = id < 0 ? arcs[~id].toReversed() : arcs[id];
      return i ? pts.slice(1) : pts;
    });
  const layer = Object.values(topo.objects)[0];
  return layer.geometries
    .filter((g) => g.type === "Polygon" || g.type === "MultiPolygon")
    .map((g) => {
      const polygons = (g.type === "Polygon" ? [g.arcs] : g.arcs).map((p) => p.map(ring));
      return { ...g.properties, polygons, box: bounds(polygons.map((p) => p[0])) };
    });
}

function bounds(rings) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings)
    for (const [x, y] of r) {
      if (x < b[0]) b[0] = x;
      if (y < b[1]) b[1] = y;
      if (x > b[2]) b[2] = x;
      if (y > b[3]) b[3] = y;
    }
  return b;
}

const area = (r) => {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return Math.abs(a / 2);
};

/** The box to show: everything but far-off specks (Hawaii's outer islands, Rhode Island's sandbars). */
function mainBox(polygons) {
  const outer = polygons.map((p) => p[0]).sort((a, b) => area(b) - area(a));
  const total = outer.reduce((n, r) => n + area(r), 0);
  let seen = 0;
  const main = outer.filter((r) => {
    const keep = seen < total * 0.995;
    seen += area(r);
    return keep;
  });
  return bounds(main);
}

/** Where people live, for two territories whose farthest islands would shrink the rest to specks. */
const FOCUS = {
  "6998": [145.05, 14.05, 145.9, 15.35], // Northern Marianas: Saipan, Tinian and Rota
  "6098": [-170.9, -14.42, -169.38, -14.12], // American Samoa: Tutuila to Ta'u, without Swains Island
};

/** Web Mercator, scaled to fit `box` (degrees) inside a w×h frame with a margin. */
function projection(box, w, h, margin) {
  const my = (lat) => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI;
  const [x0, x1, y0, y1] = [box[0], box[2], my(box[1]), my(box[3])];
  const k = Math.min((w - 2 * margin) / (x1 - x0), (h - 2 * margin) / (y1 - y0));
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const f = ([lon, lat]) => [w / 2 + (lon - cx) * k, h / 2 - (my(lat) - cy) * k];
  return f;
}

/** Sutherland–Hodgman: the part of a ring inside a rectangle. */
function clip(ring, [x0, y0, x1, y1]) {
  for (const [axis, limit, sign] of [[0, x0, 1], [0, x1, -1], [1, y0, 1], [1, y1, -1]]) {
    const out = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[(i + ring.length - 1) % ring.length], b = ring[i];
      const ina = (a[axis] - limit) * sign >= 0, inb = (b[axis] - limit) * sign >= 0;
      if (ina !== inb) {
        const t = (limit - a[axis]) / (b[axis] - a[axis]);
        out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      }
      if (inb) out.push(b);
    }
    ring = out;
    if (!ring.length) return ring;
  }
  return ring;
}

/** Douglas–Peucker with a pixel tolerance. */
function simplify(pts, tol) {
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    let far = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const t = len ? Math.max(0, Math.min(1, ((pts[i][0] - ax) * dx + (pts[i][1] - ay) * dy) / len)) : 0;
      const d = Math.hypot(pts[i][0] - ax - t * dx, pts[i][1] - ay - t * dy);
      if (d > far) (far = d), (at = i);
    }
    if (far > tol) (keep[at] = 1), stack.push([a, at], [at, b]);
  }
  return pts.filter((_, i) => keep[i]);
}

/** SVG path data for polygons, projected, clipped to the frame and simplified. */
function path(polygons, project, frame, tol = 0.4) {
  let d = "";
  for (const rings of polygons)
    for (const ring of rings) {
      const inFrame = clip(ring.map(project), frame);
      if (inFrame.length < 3) continue;
      const pts = simplify(inFrame, tol);
      if (pts.length < 4 || area(pts) < 0.6) continue;
      let [px, py] = [Math.round(pts[0][0] * 10), Math.round(pts[0][1] * 10)];
      d += `M${px / 10} ${py / 10}l`;
      const parts = [];
      for (const [x, y] of pts.slice(1)) {
        const [nx, ny] = [Math.round(x * 10), Math.round(y * 10)];
        if (nx === px && ny === py) continue;
        parts.push(`${(nx - px) / 10} ${(ny - py) / 10}`);
        [px, py] = [nx, ny];
      }
      d += parts.join(" ").replaceAll(" -", "-") + "z";
    }
  return d;
}

const inside = ([x, y], polygons) => {
  let hit = false;
  for (const rings of polygons)
    for (const r of rings)
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i], [xj, yj] = r[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
      }
  return hit;
};

const overlaps = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const esc = (s) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);

// ---------- Drawing ----------

// Small enough that the city names stay readable at a phone's width.
const W = 480, H = 320, INSET = 88;

// The site's colors (app/app.css). The page's dark mode follows the device, and so does
// prefers-color-scheme inside an <img>, so the two always agree.
const STYLE =
  "<style>.b{fill:#ececef}.l{fill:#fff}.n{fill:none;stroke:#c9c9cf;stroke-width:1}.s{fill:none;stroke:#8a8a92;stroke-width:1.2}" +
  ".d{fill:#c2340f;fill-opacity:.2;stroke:#c2340f;stroke-width:1.8;stroke-linejoin:round}.o{fill:#2b2b2e}" +
  ".t{fill:#2b2b2e;stroke:#fff;stroke-width:3.5;paint-order:stroke;stroke-linejoin:round;font:600 16px system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
  ".i{fill:#fff;stroke:#c9c9cf}.j{fill:#dcdce1}.k{fill:#c2340f}" +
  "@media(prefers-color-scheme:dark){.b{fill:#121214}.l{fill:#26262b}.n{stroke:#45454d}.s{stroke:#73737c}.d{fill:#ff8257;stroke:#ff8257}" +
  ".o{fill:#ececef}.t{fill:#ececef;stroke:#17171a}.i{fill:#1c1c20;stroke:#45454d}.j{fill:#45454d}.k{fill:#ff8257}}</style>";

function labels(towns, project, taken) {
  const out = [];
  const boxes = [...taken];
  for (const t of towns) {
    const [x, y] = project([t.lon, t.lat]);
    if (x < 8 || y < 8 || x > W - 8 || y > H - 8) continue;
    const w = t.name.length * 8.8 + 6;
    const dot = [x - 5, y - 5, x + 5, y + 5];
    if (boxes.some((b) => overlaps(b, dot))) continue;
    // Right of the dot, left of it, above, below: the first spot that's free.
    const spots = [
      { box: [x + 7, y - 10, x + 7 + w, y + 9], at: [x + 9, y + 5], anchor: "start" },
      { box: [x - 7 - w, y - 10, x - 7, y + 9], at: [x - 9, y + 5], anchor: "end" },
      { box: [x - w / 2, y - 28, x + w / 2, y - 8], at: [x, y - 12], anchor: "middle" },
      { box: [x - w / 2, y + 8, x + w / 2, y + 28], at: [x, y + 23], anchor: "middle" },
    ];
    const spot = spots.find(({ box: b }) => b[0] > 4 && b[1] > 4 && b[2] < W - 4 && b[3] < H - 4 && !boxes.some((o) => overlaps(o, b)));
    if (!spot) continue;
    boxes.push(dot, spot.box);
    out.push(
      `<circle class="o" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5"/>` +
        `<text class="t" x="${spot.at[0].toFixed(1)}" y="${spot.at[1].toFixed(1)}"${spot.anchor === "start" ? "" : ` text-anchor="${spot.anchor}"`}>${esc(t.name)}</text>`,
    );
  }
  return out.join("");
}

/** The corner where a small map of the state hides the least of the district. */
function insetCorner(shape, towns, project) {
  const m = 10;
  const corners = [[W - INSET - m, H - INSET - m], [m, H - INSET - m], [W - INSET - m, m], [m, m]];
  const projected = shape.map((rings) => rings.map((r) => simplify(r.map(project), 1)).filter((r) => r.length > 3));
  const cost = ([x, y]) => {
    let n = 0;
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) if (inside([x + ((i + 0.5) * INSET) / 8, y + ((j + 0.5) * INSET) / 8], projected)) n++;
    for (const t of towns.slice(0, 5)) {
      const [px, py] = project([t.lon, t.lat]);
      if (px > x - 60 && px < x + INSET + 10 && py > y - 10 && py < y + INSET + 10) n += 12;
    }
    return n;
  };
  return corners.map((c) => [cost(c), c]).sort((a, b) => a[0] - b[0])[0][1];
}

function draw(d, state, all, states, towns) {
  const project = projection(FOCUS[d.GEOID] ?? mainBox(d.polygons), W, H, 26);
  const frame = [-6, -6, W + 6, H + 6];
  const near = (f) => {
    const [x0, y1] = project([f.box[0], f.box[1]]), [x1, y0] = project([f.box[2], f.box[3]]);
    return overlaps([x0, y0, x1, y1], frame);
  };
  const land = states.filter(near).map((s) => path(s.polygons, project, frame)).join("");
  const seats = all.filter((o) => o !== d && near(o)).map((o) => path(o.polygons, project, frame, 0.6)).join("");
  const onlySeat = !all.some((o) => o !== d && o.GEOID.slice(0, 2) === d.GEOID.slice(0, 2));
  let inset = "";
  const taken = [];
  if (!onlySeat) {
    const [x, y] = insetCorner(d.polygons, towns, project);
    const mini = projection(mainBox(state.polygons), INSET, INSET, 7);
    const f = [0, 0, INSET, INSET];
    // A city district is a speck on its state: mark the spot too.
    const box = mainBox(d.polygons);
    const [ax, ay] = mini([box[0], box[3]]), [bx, by] = mini([box[2], box[1]]);
    const spot = Math.max(bx - ax, by - ay) < 9 ? `<circle class="k" cx="${((ax + bx) / 2).toFixed(1)}" cy="${((ay + by) / 2).toFixed(1)}" r="4"/>` : "";
    inset =
      `<g transform="translate(${x} ${y})"><rect class="i" width="${INSET}" height="${INSET}" rx="5"/>` +
      `<path class="j" d="${path(state.polygons, mini, f)}"/><path class="k" d="${path(d.polygons, mini, f, 0.3)}"/>${spot}</g>`;
    taken.push([x - 2, y - 2, x + INSET + 2, y + INSET + 2]);
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">${STYLE}<rect class="b" width="${W}" height="${H}"/>` +
    `<path class="l" d="${land}"/>${seats ? `<path class="n" d="${seats}"/>` : ""}<path class="s" d="${land}"/>` +
    `<path class="d" fill-rule="evenodd" d="${path(d.polygons, project, frame)}"/>${labels(towns, project, taken)}${inset}</svg>\n`
  );
}

// ---------- Everything ----------

const states = readTopo("states.topo.json");
const byFips = new Map(states.map((s) => [s.GEOID, s]));
mkdirSync(join(root, "app", "data"), { recursive: true });
for (const congress of congresses) {
  const out = join(root, "public", "district-maps", congress);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const all = readTopo(`cd${congress}.topo.json`);
  const places = placesByDistrict(congress);
  const data = {};
  let bytes = 0;
  for (const d of all.sort((a, b) => a.GEOID.localeCompare(b.GEOID))) {
    const state = byFips.get(d.GEOID.slice(0, 2));
    const n = Number(d.GEOID.slice(2));
    // 00 at large and 98 delegate: both are district 0 in the legislator data.
    const number = n === 98 ? 0 : n;
    const { towns, counties, countyCount } = places.get(d.GEOID) ?? { towns: [], counties: [], countyCount: 0 };
    const svg = draw(d, state, all, states, towns);
    bytes += svg.length;
    writeFileSync(join(out, `${state.STUSPS.toLowerCase()}-${number}.svg`), svg);
    const name = (t) => t.name + (t.part ? "*" : "");
    // DC is one city and one county: nothing to list. Puerto Rico's towns are its counties.
    const list = state.STUSPS !== "DC";
    const c = list && state.STUSPS !== "PR" ? counties.map(name) : [];
    data[`${state.STUSPS}-${number}`] = { p: list ? towns.map(name) : [], c, ...(c.length && c.length < countyCount ? { more: true } : {}) };
  }
  const json = "{\n" + Object.entries(data).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n") + "\n}\n";
  writeFileSync(join(root, "app", "data", `districts-${congress}.json`), json);
  console.log(`${congress}: ${all.length} districts, ${(bytes / 1e6).toFixed(1)} MB of maps`);
}
