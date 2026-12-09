// Runs the built plugin (code.js) against a fake `figma` global and checks how it lays out variants.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const CODE = fs.readFileSync(path.join(__dirname, "..", "code.js"), "utf8");

function component(props) {
  const size = Number(props.Size) || 16;
  return {
    type: "COMPONENT",
    name: Object.entries(props).map(([k, v]) => `${k}=${v}`).join(", "),
    variantProperties: props,
    x: 0, y: 0, width: size, height: size, rotation: 0,
    constraints: { horizontal: "MIN", vertical: "MIN" },
    children: [],
  };
}

// Plugin data and remove(), as every Figma node has them
function withNodeBasics(node) {
  const data = {};
  node.getPluginData = key => data[key] || "";
  node.setPluginData = (key, value) => { data[key] = value; };
  node.remove = () => {
    const k = node.parent ? node.parent.children.indexOf(node) : -1;
    if (k >= 0) node.parent.children.splice(k, 1);
    node.parent = null;
  };
  return node;
}

// Like Figma, inserting a node takes it out of its previous parent
function insertChild(parent, i, node) {
  if (node.parent && node.parent.children) {
    const k = node.parent.children.indexOf(node);
    if (k >= 0) node.parent.children.splice(k, 1);
  }
  parent.children.splice(i, 0, node);
  node.parent = parent;
}

function componentSet(name, variants) {
  const set = withNodeBasics({
    type: "COMPONENT_SET", name, x: 0, y: 0, width: 0, height: 0, children: variants,
    insertChild(i, node) { insertChild(this, i, node); },
    resizeWithoutConstraints(w, h) { this.width = w; this.height = h; },
    get absoluteBoundingBox() {
      const p = this.parent && this.parent.type === "FRAME" ? this.parent : { x: 0, y: 0 };
      return { x: p.x + this.x, y: p.y + this.y, width: this.width, height: this.height };
    },
  });
  variants.forEach(v => { v.parent = set; });
  return set;
}

function frame(name, children) {
  const f = withNodeBasics({
    type: "FRAME", name, x: 0, y: 0, children,
    insertChild(i, node) { insertChild(this, i, node); },
    findAllWithCriteria: ({ types }) => children.filter(c => types.includes(c.type)),
  });
  children.forEach(c => { c.parent = f; });
  return f;
}

// Every combination of the given property values
function variants(values) {
  let combos = [{}];
  for (const [prop, list] of Object.entries(values)) {
    combos = combos.flatMap(c => list.map(v => ({ ...c, [prop]: v })));
  }
  return combos.map(component);
}

function textNode(characters = "") {
  return withNodeBasics({
    type: "TEXT", name: "Text", characters, x: 0, y: 0, width: 400,
    get height() { return this.characters.split("\n").length * 16; },
    setRangeFontName() {}, setRangeFontSize() {}, setRangeFills() {},
  });
}

// `sets` are all sets on the page (also those inside `frames`); sets without a parent lie on the page itself
function makePage(sets, { selection = [], frames = [], others = [], failLoad = false } = {}) {
  const page = {
    type: "PAGE", children: [], selection, failLoad,
    async loadAsync() { if (this.failLoad) throw new Error("page failed to load"); },
    findAllWithCriteria: ({ types }) => sets.filter(s => types.includes(s.type)),
    insertChild(i, node) { insertChild(this, i, node); },
    appendChild(node) { insertChild(this, this.children.length, node); },
  };
  for (const node of [...sets.filter(s => !s.parent), ...frames, ...others]) page.appendChild(node);
  return page;
}

// Runs the plugin once; resolves with its notifications, plus `zooms` (every scrollAndZoomIntoView call)
function runOn(page) {
  const notes = [];
  notes.zooms = [];
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the plugin never called closePlugin")), 1000);
    const figma = {
      currentPage: page,
      notify: (msg, opts) => notes.push({ msg, error: Boolean(opts && opts.error) }),
      closePlugin: () => { clearTimeout(timer); resolve(notes); },
      viewport: { scrollAndZoomIntoView: nodes => notes.zooms.push(nodes) },
      createText: () => textNode(),
      loadFontAsync: async () => {},
    };
    vm.runInNewContext(CODE, { figma, console: { log() {}, error() {} } });
  });
}

const runPlugin = (sets, options) => runOn(makePage(sets, options));

// The plugin's report texts on the page (anything else on the page is the designer's)
const reportsOn = page => page.children.filter(n => n.type === "TEXT" && n.name === "HolySheet report");

const errorsOf = notes => notes.filter(n => n.error).map(n => n.msg);
const atOrigin = set => set.children.every(v => v.x === 0 && v.y === 0);

// Rows of the laid-out set, top to bottom; each row lists its variants left to right as "Style/palette/Size"
function grid(set, paletteProp) {
  const rows = new Map();
  for (const v of set.children) {
    const centerY = Math.round(v.y + v.height / 2);
    if (!rows.has(centerY)) rows.set(centerY, []);
    rows.get(centerY).push(v);
  }
  return [...rows.keys()].sort((a, b) => a - b).map(y =>
    rows.get(y).sort((a, b) => a.x - b.x).map(v => {
      const p = v.variantProperties;
      return `${p.Style}/${p[paletteProp]}/${p.Size}`;
    }));
}

const EXPECTED_GRID = [
  ["regular/neutral/16", "regular/neutral/32"],
  ["regular/colored/16", "regular/colored/32"],
  ["filled/neutral/16", "filled/neutral/32"],
  ["filled/colored/16", "filled/colored/32"],
];

test("lays out sets by the Palette property: neutral rows above colored ones", async () => {
  const set = componentSet("add", variants({
    Set: ["fluent"], Style: ["filled", "regular"], Palette: ["colored", "neutral"], Size: ["32", "16"],
  }));

  const notes = await runPlugin([set]);

  assert.deepEqual(notes.filter(n => n.error), []);
  assert.deepEqual(grid(set, "Palette"), EXPECTED_GRID);
});

test("still lays out sets with the legacy Color property", async () => {
  const set = componentSet("add", variants({
    Set: ["fluent"], Style: ["filled", "regular"], Color: ["colored", "neutral"], Size: ["32", "16"],
  }));

  const notes = await runPlugin([set]);

  assert.deepEqual(notes.filter(n => n.error), []);
  assert.deepEqual(grid(set, "Color"), EXPECTED_GRID);
});

test("keeps the single-color row first for the pre-2.0 values monochrome / multicolor", async () => {
  const set = componentSet("add", variants({
    Set: ["fluent"], Style: ["regular"], Color: ["multicolor", "monochrome"], Size: ["16"],
  }));

  await runPlugin([set]);

  assert.deepEqual(grid(set, "Color"), [["regular/monochrome/16"], ["regular/multicolor/16"]]);
});

test("puts unknown palette values after neutral and colored, alphabetically", async () => {
  const set = componentSet("add", variants({
    Set: ["fluent"], Style: ["regular"], Palette: ["zeta", "colored", "alpha", "neutral"], Size: ["16"],
  }));

  await runPlugin([set]);

  assert.deepEqual(grid(set, "Palette"), [
    ["regular/neutral/16"], ["regular/colored/16"], ["regular/alpha/16"], ["regular/zeta/16"],
  ]);
});

test("lays out a set with colored variants only", async () => {
  const set = componentSet("add", variants({
    Set: ["fluent"], Style: ["regular"], Palette: ["colored"], Size: ["20", "16"],
  }));

  const notes = await runPlugin([set]);

  assert.deepEqual(notes.filter(n => n.error), []);
  assert.deepEqual(grid(set, "Palette"), [["regular/colored/16", "regular/colored/20"]]);
});

test("places Set blocks left to right: fluent, desktop_classic, blazor_classic", async () => {
  const set = componentSet("add", variants({
    Set: ["blazor_classic", "fluent", "desktop_classic"], Style: ["regular"], Palette: ["neutral"], Size: ["16"],
  }));

  await runPlugin([set]);

  const row = [...set.children].sort((a, b) => a.x - b.x).map(v => v.variantProperties.Set);
  assert.deepEqual(row, ["fluent", "desktop_classic", "blazor_classic"]);
});

const ICON = { Set: ["fluent"], Style: ["regular"], Palette: ["neutral"], Size: ["16"] };

// Whole-page mode

test("with nothing selected, lays out every set on the page and lines them up by name (by design)", async () => {
  const c = componentSet("c", variants(ICON));
  const a = componentSet("a", variants(ICON));
  const b = componentSet("b", variants(ICON));
  c.x = 50; a.x = 900; a.y = 300; b.x = 400;

  const notes = await runPlugin([c, a, b]);

  assert.deepEqual(errorsOf(notes), []);
  for (const set of [a, b, c]) assert.deepEqual(grid(set, "Palette"), [["regular/neutral/16"]]);
  assert.deepEqual([a.x, b.x, c.x], [0, a.width + 20, a.width + 20 + b.width + 20]);
  assert.deepEqual([a.y, b.y, c.y], [0, 0, 0]);
  assert.deepEqual(a.parent.children.map(s => s.name), ["a", "b", "c"]);
  assert.ok(notes.some(n => n.msg.includes("3 ComponentSets updated")));
});

test("whole-page mode leaves sets inside frames in their frame and place", async () => {
  const onPage = componentSet("zeta", variants(ICON));
  const inFrame = componentSet("alpha", variants(ICON));
  inFrame.x = 500; inFrame.y = 300;
  const drafts = frame("Drafts", [inFrame]);

  await runPlugin([onPage, inFrame], { frames: [drafts] });

  assert.equal(inFrame.parent, drafts);
  assert.deepEqual([inFrame.x, inFrame.y], [500, 300]);
  assert.deepEqual(grid(inFrame, "Palette"), [["regular/neutral/16"]]);
  assert.equal(onPage.parent.type, "PAGE");
  assert.deepEqual([onPage.x, onPage.y], [0, 0]);
});

test("a selected variant lays out its own set and leaves the rest of the page alone", async () => {
  const a = componentSet("a", variants(ICON));
  const b = componentSet("b", variants(ICON));
  a.x = 300; b.x = 900; b.y = 400;

  const notes = await runPlugin([a, b], { selection: [a.children[0]] });

  assert.deepEqual(errorsOf(notes), []);
  assert.ok(!atOrigin(a), "set a was laid out");
  assert.equal(a.x, 300);
  assert.deepEqual([b.x, b.y], [900, 400]);
  assert.ok(atOrigin(b), "set b was not touched");
});

test("a selected frame lays out the sets inside it", async () => {
  const outside = componentSet("a", variants(ICON));
  outside.x = 700;
  const inside = componentSet("b", variants(ICON));
  inside.x = 40;
  const drafts = frame("Drafts", [inside]);

  await runPlugin([outside, inside], { selection: [drafts], frames: [drafts] });

  assert.ok(!atOrigin(inside), "the set in the frame was laid out");
  assert.equal(inside.x, 40);
  assert.equal(outside.x, 700);
  assert.ok(atOrigin(outside), "the set outside was not touched");
});

test("a selection without component sets changes nothing and says what to select", async () => {
  const a = componentSet("a", variants(ICON));
  a.x = 300;

  const notes = await runPlugin([a], { selection: [{ type: "TEXT", name: "note" }] });

  assert.equal(a.x, 300);
  assert.ok(atOrigin(a));
  assert.ok(errorsOf(notes).some(m => /component set/i.test(m)), errorsOf(notes).join("\n"));
});

// Failures

test("an unexpected failure closes the plugin with a message", async () => {
  const a = componentSet("a", variants(ICON));

  const notes = await runPlugin([a], { failLoad: true });

  assert.ok(errorsOf(notes).some(m => m.includes("page failed to load")), errorsOf(notes).join("\n"));
});

// Row and block order

test("orders styles regular, light, filled, and unknown styles after them alphabetically", async () => {
  const set = componentSet("add", variants({
    Set: ["fluent"], Style: ["zeta", "filled", "light", "alpha", "regular"], Palette: ["neutral"], Size: ["16"],
  }));

  await runPlugin([set]);

  assert.deepEqual(grid(set, "Palette").map(row => row[0].split("/")[0]), ["regular", "light", "filled", "alpha", "zeta"]);
});

test("puts an unknown Set block after the known ones, so it never becomes the default variant", async () => {
  const set = componentSet("add", variants({
    Set: ["blazor_classic", "rtl", "fluent", "desktop_classic"], Style: ["regular"], Palette: ["neutral"], Size: ["16"],
  }));

  await runPlugin([set]);

  const row = [...set.children].sort((a, b) => a.x - b.x).map(v => v.variantProperties.Set);
  assert.deepEqual(row, ["fluent", "desktop_classic", "blazor_classic", "rtl"]);
});

test("names the missing Palette property, and the old Color it can stand for", async () => {
  const page = makePage([componentSet("add", variants({ Set: ["fluent"], Style: ["regular"], Size: ["16"] }))]);

  await runOn(page);

  assert.match(reportsOn(page)[0].characters, /Missing variant property: Palette \(or the old Color\)\./);
});

test("names every missing property", async () => {
  const page = makePage([componentSet("add", variants({ Set: ["fluent"], Palette: ["neutral"] }).map(v => {
    v.width = v.height = 16;
    return v;
  }))]);

  await runOn(page);

  assert.match(reportsOn(page)[0].characters, /Missing variant properties: Style, Size\./);
});

// Problems stop the run: nothing changes, a report on the canvas lists them

const noPalette = name => componentSet(name, variants({ Set: ["fluent"], Style: ["regular"], Size: ["16"] }));

test("a set with a problem stops the run: nothing changes, the report lists it and the viewport shows it", async () => {
  const a = componentSet("a", variants(ICON));
  const b = noPalette("b");
  const c = componentSet("c", variants(ICON));
  a.x = 500; b.x = 0; c.x = 1000;
  const page = makePage([a, b, c]);

  const notes = await runOn(page);

  assert.ok(atOrigin(a) && atOrigin(b) && atOrigin(c), "no variant moved");
  assert.deepEqual([a.x, b.x, c.x], [500, 0, 1000]);
  assert.ok(errorsOf(notes).some(m => m.includes("Nothing was changed")), errorsOf(notes).join("\n"));
  const [report] = reportsOn(page);
  assert.match(report.characters, /• b\n.*Missing variant property: Palette/);
  assert.doesNotMatch(report.characters, /• a\b|• c\b/);
  // the array comes from the plugin's vm context, so compare its items
  assert.deepEqual([...notes.zooms.at(-1)], [report]);
});

// Like Figma: a set whose variant names clash can't be read at all, only the names stay readable
function brokenSet(name, children) {
  const set = componentSet(name, children);
  for (const v of set.children) {
    Object.defineProperty(v, "variantProperties", {
      get() { throw new Error("in get_variantProperties: Component set for node has existing errors"); },
    });
  }
  return set;
}

test("the report lists every problem of every set", async () => {
  const twins = brokenSet("twins", [...variants(ICON), ...variants(ICON)]);
  const turned = componentSet("turned", variants(ICON));
  turned.children[0].rotation = 90;
  const bare = noPalette("bare");
  const broken = brokenSet("broken", variants(ICON));
  const page = makePage([twins, turned, bare, broken]);

  await runOn(page);

  const text = reportsOn(page)[0].characters;
  for (const expected of [
    /• bare\n.*Missing variant property: Palette/,
    /• broken\n.*Figma reports errors in this set \(in get_variantProperties: Component set for node has existing errors\)/,
    /• turned\n.*Rotation.*Set=fluent, Style=regular, Palette=neutral, Size=16/,
    /• twins\n.*Same properties as another variant: Set=fluent, Style=regular, Palette=neutral, Size=16/,
  ]) assert.match(text, expected);
});

// A set Figma can't read: the report names the variant and what is wrong with its name

const FOUR = { Set: ["fluent"], Style: ["regular"], Palette: ["neutral", "colored"], Size: ["16", "32"] };

test("an unreadable set: names the variant that lacks a value", async () => {
  const set = brokenSet("add", variants(FOUR));
  set.children[1].name = "Set=fluent, Style=regular, Size=32";
  const page = makePage([set]);

  await runOn(page);

  const text = reportsOn(page)[0].characters;
  assert.match(text, /No Palette value: Set=fluent, Style=regular, Size=32/);
  assert.doesNotMatch(text, /Extra property/);
});

test("an unreadable set: names the one variant with an extra property", async () => {
  const set = brokenSet("add", variants(FOUR));
  set.children[2].name += ", State=hover";
  const page = makePage([set]);

  await runOn(page);

  const text = reportsOn(page)[0].characters;
  assert.match(text, /Extra property State: Set=fluent, Style=regular, Palette=colored, Size=16, State=hover/);
  assert.doesNotMatch(text, /No State value/);
});

test("an unreadable set: names a variant whose name isn't Property=Value", async () => {
  const set = brokenSet("add", variants(FOUR));
  set.children[0].name = "Frame 12";
  const page = makePage([set]);

  await runOn(page);

  assert.match(reportsOn(page)[0].characters, /Name is not "Property=Value, …": Frame 12/);
});

// Sets the layout can't place: nothing changes, the report says why

test("an unknown property stops the run instead of stacking variants on each other", async () => {
  const set = componentSet("add", variants({ ...ICON, State: ["default", "hover"] }));
  const page = makePage([set]);

  await runOn(page);

  assert.ok(atOrigin(set), "no variant moved");
  assert.match(reportsOn(page)[0].characters, /Unknown variant property "State"/);
});

test("a set that has both Palette and the old Color reports Color as unknown", async () => {
  const set = componentSet("add", variants({ ...ICON, Color: ["neutral"] }));
  const page = makePage([set]);

  await runOn(page);

  assert.match(reportsOn(page)[0].characters, /Unknown variant property "Color"/);
});

test("a Size that is not a number stops the run", async () => {
  const set = componentSet("add", variants({ ...ICON, Size: ["16", "20px"] }));
  const page = makePage([set]);

  await runOn(page);

  assert.ok(atOrigin(set), "no variant moved");
  assert.match(reportsOn(page)[0].characters, /Size is not a number: "20px"\./);
});

test("a variant larger than the grid cell stops the run", async () => {
  const set = componentSet("add", variants({ ...ICON, Size: ["16", "32"] }));
  set.children[1].width = set.children[1].height = 64;
  const page = makePage([set]);

  await runOn(page);

  assert.ok(atOrigin(set), "no variant moved");
  assert.match(reportsOn(page)[0].characters, /Larger than the 52 px cell \(64×64\): Set=fluent, Style=regular, Palette=neutral, Size=32/);
});

// Whole pixels

const isWhole = n => Number.isInteger(n);
const wholeLayout = set => set.children.every(v => isWhole(v.x) && isWhole(v.y)) && isWhole(set.width) && isWhole(set.height);

test("an odd Size gets whole-pixel coordinates", async () => {
  const set = componentSet("add", variants({ ...FOUR, Size: ["16", "17"] }));

  await runPlugin([set]);

  assert.ok(wholeLayout(set), set.children.map(v => `${v.x},${v.y}`).join(" "));
});

test("an odd tallest Size doesn't push the rest of the set off the pixel grid", async () => {
  const set = componentSet("add", variants({ ...FOUR, Size: ["16", "33"] }));

  await runPlugin([set]);

  assert.ok(wholeLayout(set), set.children.map(v => `${v.x},${v.y}`).join(" ") + ` set ${set.width}×${set.height}`);
});

test("a fractional Size keeps the set and the whole-page row on whole pixels", async () => {
  const a = componentSet("a", variants({ ...FOUR, Size: ["16", "16.5"] }));
  const b = componentSet("b", variants(ICON));
  const c = componentSet("c", variants(ICON));

  await runPlugin([a, b, c]);

  assert.ok(wholeLayout(a), a.children.map(v => `${v.x},${v.y}`).join(" ") + ` set ${a.width}×${a.height}`);
  assert.deepEqual([b.x, c.x].map(isWhole), [true, true], `b.x=${b.x} c.x=${c.x}`);
});

test("a frame that doesn't match its Size stops the run", async () => {
  const set = componentSet("add", variants(FOUR));
  const v = set.children.find(x => x.variantProperties.Size === "16");
  v.width = 16.000198; v.height = 16.000036;
  const page = makePage([set]);

  await runOn(page);

  assert.ok(atOrigin(set), "no variant moved");
  assert.match(reportsOn(page)[0].characters, new RegExp(`Frame is 16.0002×16.00004 px, Size is 16: ${v.name}`));
});

// Content outside the frame. Like Figma, the fake keeps absolute bounds in float32 (Math.fround),
// so far from the canvas origin a sub-pixel overhang reads as 0 or as a whole float32 step.

function drawnOutside(v, { left = 0, right = 0, top = 0, bottom = 0 }) {
  const f = Math.fround;
  const at = () => { const s = v.parent.absoluteBoundingBox; return { x: s.x + v.x, y: s.y + v.y }; };
  Object.defineProperty(v, "absoluteBoundingBox", {
    get() { const a = at(); return { x: f(a.x), y: f(a.y), width: v.width, height: v.height }; },
  });
  Object.defineProperty(v, "absoluteRenderBounds", {
    get() {
      const a = at(), x = f(a.x - left), y = f(a.y - top);
      return { x, y, width: f(a.x + v.width + right) - x, height: f(a.y + v.height + bottom) - y };
    },
  });
}

test("content sticking out of the frame stops the run, even where float32 rounds it away", async () => {
  const set = componentSet("add", variants(FOUR));
  set.x = 35500; set.y = 300;
  const v = set.children[0];
  drawnOutside(v, { right: 0.0012 });
  // far out on the canvas the overhang is invisible
  const at = v.absoluteRenderBounds, frame = v.absoluteBoundingBox;
  assert.equal(at.x + at.width, frame.x + frame.width);
  const page = makePage([set]);

  await runOn(page);

  assert.deepEqual([set.x, set.y], [35500, 300], "the set is back in its place");
  assert.ok(atOrigin(set), "no variant moved");
  assert.match(reportsOn(page)[0].characters, new RegExp(`Content sticks out of the frame \\(right 0.0012 px\\).*: ${v.name}`));
});

test("an overhang within the tolerance passes, even where float32 doubles it", async () => {
  const set = componentSet("add", variants(FOUR));
  set.x = 10000;
  const v = set.children[0];
  drawnOutside(v, { left: 0.00049 });
  const at = v.absoluteRenderBounds, frame = v.absoluteBoundingBox;
  assert.ok(frame.x - at.x > 0.0009, "at its place the overhang reads as a whole float32 step");

  const notes = await runPlugin([set]);

  assert.deepEqual(errorsOf(notes), []);
});

// Default variant: the top-left one

const topLeft = set => set.children.slice().sort((a, b) => (a.y + a.height / 2) - (b.y + b.height / 2) || a.x - b.x)[0];

test("when fluent lacks the top row, its own top row goes first, so the default variant stays fluent", async () => {
  const set = componentSet("average", [
    ...variants({ Set: ["fluent"], Style: ["regular"], Palette: ["colored"], Size: ["16", "32"] }),
    ...variants({ Set: ["desktop_classic"], Style: ["regular"], Palette: ["neutral", "colored"], Size: ["16"] }),
  ]);

  await runPlugin([set]);

  assert.deepEqual(grid(set, "Palette"), [
    ["regular/colored/16", "regular/colored/32", "regular/colored/16"],
    ["regular/neutral/16"],
  ]);
  assert.equal(topLeft(set).variantProperties.Set, "fluent");
});

test("the rows fluent skips follow its top row, the rest keep their order", async () => {
  const set = componentSet("add", [
    ...variants({ Set: ["fluent"], Style: ["filled"], Palette: ["neutral", "colored"], Size: ["16"] }),
    ...variants({ Set: ["desktop_classic"], Style: ["regular", "filled"], Palette: ["neutral", "colored"], Size: ["16"] }),
  ]);

  await runPlugin([set]);

  assert.deepEqual(grid(set, "Palette").map(row => row[0].split("/").slice(0, 2).join("/")), [
    "filled/neutral", "regular/neutral", "regular/colored", "filled/colored",
  ]);
  assert.equal(topLeft(set).variantProperties.Set, "fluent");
});

// Whole-page rows

test("whole-page mode wraps the sets into rows no wider than 8000 px", async () => {
  const sets = Array.from({ length: 150 }, (_, i) => componentSet(`s${String(i).padStart(3, "0")}`, variants(ICON)));

  await runPlugin(sets.slice().reverse());

  const rows = [...new Set(sets.map(s => s.y))];
  assert.deepEqual(rows, [0, 56 + 20], "two rows, the second one a set height and a gap lower");
  assert.ok(sets.every(s => s.x + s.width <= 8000), "every set ends within 8000 px");
  const second = sets.filter(s => s.y > 0);
  assert.equal(second[0].x, 0, "the second row starts at the left edge");
  assert.deepEqual(sets.map(s => s.name), sets.slice().sort((a, b) => a.y - b.y || a.x - b.x).map(s => s.name), "rows keep the name order");
});

// Layer order

test("orders layers row by row, left to right, whatever the icon heights", async () => {
  const set = componentSet("add", variants({
    Set: ["fluent", "desktop_classic"], Style: ["regular"], Palette: ["neutral", "colored"], Size: ["16", "32"],
  }));

  await runPlugin([set]);

  const short = v => `${v.variantProperties.Set}/${v.variantProperties.Palette}/${v.variantProperties.Size}`;
  assert.deepEqual(set.children.map(short), [
    "fluent/neutral/16", "fluent/neutral/32", "desktop_classic/neutral/16", "desktop_classic/neutral/32",
    "fluent/colored/16", "fluent/colored/32", "desktop_classic/colored/16", "desktop_classic/colored/32",
  ]);
});

test("the report sits above the sets in page coordinates without covering them", async () => {
  const b = noPalette("b");
  b.x = 20; b.y = 30;
  const drafts = frame("Drafts", [b]);
  drafts.x = 1000; drafts.y = 500;
  const page = makePage([b], { frames: [drafts] });

  await runOn(page);

  const [report] = reportsOn(page);
  assert.equal(report.parent, page);
  assert.equal(report.x, 1020);
  assert.ok(report.y + report.height <= 530, `report ends at ${report.y + report.height}, the set starts at 530`);
});

test("a new run replaces the previous report, a clean run removes it, the designer's texts stay", async () => {
  const b = noPalette("b");
  const designersNote = textNode("my notes");
  designersNote.name = "HolySheet report";
  const page = makePage([b], { others: [designersNote] });

  await runOn(page);
  await runOn(page);
  assert.equal(page.children.filter(n => n.type === "TEXT").length, 2, "the designer's note and one report");

  for (const v of b.children) v.variantProperties = { ...v.variantProperties, Palette: "neutral" };
  const notes = await runOn(page);

  assert.deepEqual(errorsOf(notes), []);
  assert.deepEqual(page.children.filter(n => n.type === "TEXT"), [designersNote]);
  assert.ok(!atOrigin(b), "b was laid out");
});

test("a failure while laying out closes the plugin with a message naming the set", async () => {
  const a = componentSet("a", variants(ICON));
  const b = componentSet("b", variants(ICON));
  b.resizeWithoutConstraints = () => { throw new Error("boom"); };

  const notes = await runPlugin([a, b]);

  assert.ok(errorsOf(notes).some(m => m.includes('"b"') && m.includes("boom")), errorsOf(notes).join("\n"));
});
