/// <reference types="@figma/plugin-typings" />
/** =============================================
 *  HolySheet — ComponentSet Auto‑Layout Plugin
 *  Modular (IIFE) refactor: Logger, Inspector, Layout
 *  ============================================= */


/** ========== [ CONFIG ] ========== **/
const CONFIG = {
  padding: 20,
  step: 52,
  gapBetweenBlocks: 52,
  gapBetweenSets: 20,
  // Whole-page mode wraps the sets into rows this wide. Figma keeps canvas positions in float32: below
  // 8192 px it still resolves 0.0005 px, further out it rounds sub-pixel overhangs away or doubles them
  maxRowWidth: 8000,
  // Content may stick out of a variant's frame by this much. Figma's REST export, which the icon export
  // uses, makes the SVG a pixel wider from about 0.001 px; this leaves room for the float32 rounding above
  overhangTolerance: 0.0005,
  props: { set: "Set", style: "Style", palette: "Palette", size: "Size" },
  // The palette property was called Color before 2026-10
  legacyPaletteProp: "Color",
  // Known values in layout order; unknown ones follow alphabetically. The top-left variant becomes the
  // set's default variant in Figma: the first Set block's top row always comes first (see LayoutService.plan),
  // and in it the smallest Size of the first Set.
  setOrder: ["fluent", "desktop_classic", "blazor_classic"],
  styleOrder: ["regular", "light", "filled"],
  paletteOrder: ["neutral", "colored"]
} as const;

/** ========== [ LOGGER ] ========== **/
const Logger = {
  info: (msg: string) => console.log("[HolySheet]", msg),
  error: (msg: string) => {
    figma.notify(msg, { error: true, timeout: 5000 });
    console.error("[HolySheet]", msg);
  },
};

/** ========== [ TYPES ] ========== **/
type Variant = { node: ComponentNode; properties: Record<string, string> };
interface VariantInfo {
  propertyKeys: string[];
  propertyValues: Record<string, Set<string>>;
  variants: Variant[];
}
// `row` is the top of the variant's grid row: variants of one row share it, whatever their height
type Position = { x: number; y: number; row: number };

/** ========== [ INSPECTOR ] ========== **/
const Inspector = (() => {
  function variantKey(props: Record<string, string>, keys: string[]): string {
    return keys.map(k => props[k] ?? "").join("|");
  }

  function sortByName(items: Variant[]) {
    items.sort((a, b) => a.node.name.localeCompare(b.node.name));
  }

  function readVariantProperties(set: ComponentSetNode): VariantInfo | null {
    const keySet = new Set<string>();
    const valMap: Record<string, Set<string>> = {};
    const variants: Variant[] = [];

    for (const child of set.children) {
      if (child.type !== "COMPONENT") continue;
      const props = child.variantProperties ?? {};
      variants.push({ node: child, properties: props });
      for (const [k, v] of Object.entries(props)) {
        keySet.add(k);
        if (!valMap[k]) valMap[k] = new Set<string>();
        valMap[k].add(v);
      }
    }

    if (!variants.length) return null;

    sortByName(variants);
    return { propertyKeys: Array.from(keySet).sort(), propertyValues: valMap, variants };
  }

  function validate(info: VariantInfo): string | null {
    const seen = new Set<string>();
    for (const v of info.variants) {
      const key = variantKey(v.properties, info.propertyKeys);
      if (seen.has(key)) return `Duplicate variant properties: ${key}`;
      seen.add(key);
    }
    return null;
  }

  // The palette property a set uses: Palette, or the old Color in sets made before 2026-10
  function paletteProp(info: VariantInfo): string {
    return info.propertyValues[CONFIG.props.palette] ? CONFIG.props.palette : CONFIG.legacyPaletteProp;
  }

  const isNumber = (s: string) => s.trim() !== "" && Number.isFinite(Number(s));
  // Up to 5 decimals: enough to show 16.0002 or 15.99997, which 2 decimals would print as 16
  const px = (n: number) => String(Number(n.toFixed(5)));

  // Problems the layout can't place correctly: without these checks variants overlap or land in the wrong column
  function checkProperties(info: VariantInfo): string[] {
    const { props, step } = CONFIG;
    const palette = paletteProp(info);
    const problems: string[] = [];

    const missing = [props.style, palette, props.size].filter(k => !info.propertyValues[k]);
    if (missing.length) {
      const names = missing.map(k => (k === palette ? `${props.palette} (or the old ${CONFIG.legacyPaletteProp})` : k));
      problems.push(`Missing variant propert${missing.length === 1 ? "y" : "ies"}: ${names.join(", ")}.`);
    }

    const known = [props.set, props.style, palette, props.size];
    for (const k of info.propertyKeys) {
      if (!known.includes(k)) problems.push(`Unknown variant property "${k}": HolySheet can't place it, the variants would overlap.`);
    }

    for (const v of Array.from(info.propertyValues[props.size] ?? [])) {
      if (!isNumber(v)) problems.push(`Size is not a number: "${v}".`);
    }

    for (const v of info.variants) {
      const { width, height } = v.node;
      const size = v.properties[props.size];
      if (size !== undefined && isNumber(size) && (width !== Number(size) || height !== Number(size))) {
        problems.push(`Frame is ${px(width)}×${px(height)} px, Size is ${size}: ${v.node.name}`);
      }
      if (width > step || height > step) problems.push(`Larger than the ${step} px cell (${px(width)}×${px(height)}): ${v.node.name}`);
    }
    return problems;
  }

  // Content that sticks out of a variant's frame makes the exported SVG a pixel wider. Figma rounds canvas
  // positions to float32, so far from the canvas origin a sub-pixel overhang reads as 0 or as twice its size:
  // the set is measured at the origin, where float32 is precise, and goes back to its place right after.
  function contentOverhangs(set: ComponentSetNode): string[] {
    const problems: string[] = [];
    const box = set.absoluteBoundingBox;
    const x0 = set.x, y0 = set.y;
    try {
      if (box) { set.x = x0 - box.x; set.y = y0 - box.y; }
      for (const v of set.children) {
        if (v.type !== "COMPONENT") continue;
        const frame = v.absoluteBoundingBox, drawn = v.absoluteRenderBounds;
        if (!frame || !drawn) continue;
        const sides: [string, number][] = [
          ["left", frame.x - drawn.x],
          ["top", frame.y - drawn.y],
          ["right", drawn.x + drawn.width - (frame.x + frame.width)],
          ["bottom", drawn.y + drawn.height - (frame.y + frame.height)],
        ];
        const out = sides.filter(([, by]) => by > CONFIG.overhangTolerance);
        if (out.length) {
          const where = out.map(([side, by]) => `${side} ${px(by)} px`).join(", ");
          problems.push(`Content sticks out of the frame (${where}), the exported SVG gets an extra pixel: ${v.name}`);
        }
      }
    } finally {
      set.x = x0; set.y = y0;
    }
    return problems;
  }

  // Figma refuses to read the properties of a set whose variant names clash, but the names stay
  // readable: find the clash there, so the report names the variant instead of Figma's generic error
  function explainBrokenSet(set: ComponentSetNode, figmaMessage: string): string[] {
    const problems: string[] = [];
    const parsed: { name: string; props: Record<string, string> }[] = [];
    for (const child of set.children) {
      if (child.type !== "COMPONENT") continue;
      const props: Record<string, string> = {};
      let wellFormed = true;
      for (const part of child.name.split(",")) {
        const i = part.indexOf("=");
        const key = i > 0 ? part.slice(0, i).trim() : "";
        if (!key) { wellFormed = false; break; }
        props[key] = part.slice(i + 1).trim();
      }
      if (wellFormed) parsed.push({ name: child.name, props });
      else problems.push(`Name is not "Property=Value, …": ${child.name}`);
    }

    // A property most variants lack is extra on the few that have it; one most variants have is missing from the rest
    const keySet = new Set<string>();
    parsed.forEach(p => Object.keys(p.props).forEach(k => keySet.add(k)));
    const keys = Array.from(keySet).sort();
    for (const k of keys) {
      const having = parsed.filter(p => k in p.props);
      if (having.length * 2 <= parsed.length) having.forEach(p => problems.push(`Extra property ${k}: ${p.name}`));
      else parsed.filter(p => !(k in p.props)).forEach(p => problems.push(`No ${k} value: ${p.name}`));
    }

    const seen = new Set<string>();
    for (const p of parsed) {
      const key = keys.map(k => `${k}=${p.props[k] ?? ""}`).join("|");
      if (seen.has(key)) problems.push(`Same properties as another variant: ${p.name}`);
      seen.add(key);
    }

    return problems.length ? problems : [`Figma reports errors in this set (${figmaMessage}). Open the set in Figma to see them.`];
  }

  function resetConstraints(node: ComponentNode) {
    node.constraints = { horizontal: "MIN", vertical: "MIN" };
  }

  function applyCenterConstraints(node: SceneNode) {
    if ("constraints" in node) node.constraints = { horizontal: "CENTER", vertical: "CENTER" };
    if ("children" in node) node.children.forEach(applyCenterConstraints);
  }

  function hasNonZeroRotation(node: ComponentNode): boolean {
    return Math.abs(node.rotation) > 0.001;
  }

  function collectRotationIssuesGrouped(set: ComponentSetNode): { set: string; variants: string[] } | null {
    const variants: string[] = [];
    for (const child of set.children) {
      if (child.type !== "COMPONENT") continue;
      if (hasNonZeroRotation(child)) variants.push(child.name);
    }
    return variants.length ? { set: set.name, variants } : null;
  }

  return {
    variantKey, readVariantProperties, validate, paletteProp, checkProperties, contentOverhangs, explainBrokenSet,
    resetConstraints, applyCenterConstraints, collectRotationIssuesGrouped,
  };
})();

/** ========== [ LAYOUT ] ========== **/
const LayoutService = (() => {
  function sortByOrder(keys: string[], order: readonly string[]): string[] {
    const rank = (k: string) => (order.indexOf(k) === -1 ? order.length : order.indexOf(k));
    return keys.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }

  // Whole pixels everywhere: an odd or fractional variant height would otherwise give fractional
  // coordinates to the whole set, and a fractional set width to every set after it in the row
  function plan(info: VariantInfo): Map<string, Position> | null {
    const { step, padding, gapBetweenBlocks, props } = CONFIG;
    const { set: setProp, style: styleProp, size: sizeProp } = props;
    const paletteProp = Inspector.paletteProp(info);

    const styles = sortByOrder(Array.from(info.propertyValues[styleProp] ?? []), CONFIG.styleOrder);
    const palettes = sortByOrder(Array.from(info.propertyValues[paletteProp] ?? []), CONFIG.paletteOrder);
    const sizes  = Array.from(info.propertyValues[sizeProp] ?? []).sort((a, b) => Number(a) - Number(b));

    if (!sizes.length || !styles.length || !palettes.length) return null;

    // group variants by Set
    const setGroups = new Map<string, Variant[]>();
    for (const v of info.variants) {
      const key = v.properties[setProp] ?? "default";
      let arr = setGroups.get(key);
      if (!arr) {
        arr = [];
        setGroups.set(key, arr);
      }
      arr.push(v);
    }

    const idx = (arr: string[]) => new Map(arr.map((v, i) => [v, i] as const));
    const iStyle = idx(styles), iPalette = idx(palettes), iSize = idx(sizes);
    const setKeys = sortByOrder(Array.from(setGroups.keys()), CONFIG.setOrder);

    // Grid rows: every Style × palette pair, in that order
    const gridRow = (v: Variant) =>
      (iStyle.get(v.properties[styleProp] ?? "") ?? 0) * palettes.length + (iPalette.get(v.properties[paletteProp] ?? "") ?? 0);
    // The top-left variant becomes the set's default. When the first Set block has nothing in the top row
    // (fluent has only colored icons, desktop_classic has neutral ones too), that default would come from
    // another block: then the first block's own top row goes first, and the rows above it follow it.
    const firstBlockTop = Math.min(...setGroups.get(setKeys[0])!.map(gridRow));
    const rowOrder = Array.from({ length: styles.length * palettes.length }, (_, i) => i);
    if (info.variants.some(v => gridRow(v) < firstBlockTop)) {
      rowOrder.splice(firstBlockTop, 1);
      rowOrder.unshift(firstBlockTop);
    }
    const rowPlace = new Map(rowOrder.map((r, i) => [r, i] as const));

    const pos = new Map<string, Position>();
    let baseX = 0;
    const blockW = sizes.length * step;

    for (const setKey of setKeys) {
      for (const v of setGroups.get(setKey)!) {
        const sx = iSize.get(v.properties[sizeProp] ?? "") ?? 0;
        const x = Math.round(baseX + sx * step + padding);
        const row = (rowPlace.get(gridRow(v)) ?? 0) * step + padding;
        const y = Math.round(row + step / 2 - v.node.height / 2);
        pos.set(Inspector.variantKey(v.properties, info.propertyKeys), { x, y, row });
      }
      baseX += blockW + gapBetweenBlocks;
    }
    return pos;
  }

  function apply(info: VariantInfo, map: Map<string, Position>, setNode: ComponentSetNode) {
    const at = (v: Variant) => map.get(Inspector.variantKey(v.properties, info.propertyKeys));
    info.variants.forEach(v => {
      Inspector.resetConstraints(v.node);
      v.node.x = at(v)?.x ?? 0;
      v.node.y = at(v)?.y ?? 0;
    });

    // Layers in reading order: grid row by grid row, left to right. Sorting by y would put the taller
    // icons of a row first, since every icon is centred in its cell.
    const ordered = info.variants.slice().sort((a, b) => ((at(a)?.row ?? 0) - (at(b)?.row ?? 0)) || (a.node.x - b.node.x));
    ordered.forEach((v, i) => setNode.insertChild(i, v.node));

    if (!setNode.children.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    setNode.children.forEach(c => {
      minX = Math.min(minX, c.x); minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x + c.width); maxY = Math.max(maxY, c.y + c.height);
    });
    const dx = Math.round(minX - CONFIG.padding), dy = Math.round(minY - CONFIG.padding);
    setNode.children.forEach(c => { c.x -= dx; c.y -= dy; });
    setNode.resizeWithoutConstraints(
      Math.round(maxX - minX + CONFIG.padding * 2),
      Math.round(maxY - minY + CONFIG.padding * 2),
    );
    info.variants.forEach(v => Inspector.applyCenterConstraints(v.node));
  }

  return { plan, apply };
})();

/** ========== [ REPORT ] ========== **/
type SetProblems = { set: ComponentSetNode; problems: string[] };
const REPORT_NAME = "HolySheet report";
const REPORT_KEY = "holysheet"; // plugin data that marks the plugin's own report, so a designer's text is never removed

function removeOldReports(page: PageNode) {
  for (const node of page.children.slice()) {
    if (node.getPluginData(REPORT_KEY) === "report") node.remove();
  }
}

// A text on the canvas listing every problem by set, placed above the first set with problems
async function createReport(groups: SetProblems[]): Promise<void> {
  await figma.loadFontAsync({ family: "Inter", style: "Regular" });
  await figma.loadFontAsync({ family: "Inter", style: "Bold" });
  const text = figma.createText();
  text.name = REPORT_NAME;
  text.setPluginData(REPORT_KEY, "report");
  try { text.fontName = { family: "Inter", style: "Regular" }; } catch { /* keep default font if unavailable */ }

  const title = "HolySheet changed nothing. Fix these problems and run it again:";
  const lines: string[] = [title, ""];

  type Range = { start: number; end: number; kind: "title" | "set" | "variant" };
  const ranges: Range[] = [{ start: 0, end: title.length, kind: "title" }];

  let offset = title.length + 2;
  groups.forEach((g, gi) => {
    const setLine = `• ${g.set.name}`;
    lines.push(setLine);
    ranges.push({ start: offset, end: offset + setLine.length, kind: "set" });
    offset += setLine.length + 1;

    g.problems.forEach(p => {
      const problemLine = `  – ${p}`;
      lines.push(problemLine);
      ranges.push({ start: offset, end: offset + problemLine.length, kind: "variant" });
      offset += problemLine.length + 1;
    });

    if (gi < groups.length - 1) { lines.push(""); offset += 1; }
  });

  text.characters = lines.join("\n");
  text.textAutoResize = "HEIGHT";
  text.fontSize = 12;

  for (const r of ranges) {
    if (r.kind === "title") {
      text.setRangeFontName(r.start, r.end, { family: "Inter", style: "Bold" });
      text.setRangeFontSize(r.start, r.end, 12);
      text.setRangeFills(r.start, r.end, [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }]);
    } else if (r.kind === "set") {
      text.setRangeFontName(r.start, r.end, { family: "Inter", style: "Bold" });
      text.setRangeFontSize(r.start, r.end, 12);
    } else {
      text.setRangeFontSize(r.start, r.end, 12);
    }
  }

  // On the page itself, in page coordinates: a set may lie inside a frame
  figma.currentPage.appendChild(text);
  const anchor = groups[0].set;
  const box = anchor.absoluteBoundingBox ?? { x: anchor.x, y: anchor.y };
  text.x = box.x;
  text.y = box.y - text.height - 40;
  figma.viewport.scrollAndZoomIntoView([text]);
}

/** ========== [ MAIN ] ========== **/
// Reads `message` directly: an error thrown from another JS realm is not `instanceof Error` here
const errorMessage = (e: unknown) =>
  (e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e));

// The sets a selection points at: selected sets, the set around a selected variant or layer,
// and the sets inside selected frames, sections and groups
function setsInSelection(selection: readonly SceneNode[]): ComponentSetNode[] {
  const found = new Set<ComponentSetNode>();
  for (const node of selection) {
    let n: BaseNode | null = node;
    while (n && n.type !== "COMPONENT_SET") n = n.parent;
    if (n) found.add(n as ComponentSetNode);
    else if ("findAllWithCriteria" in node) node.findAllWithCriteria({ types: ["COMPONENT_SET"] }).forEach(s => found.add(s));
  }
  return Array.from(found);
}

type Plan = { set: ComponentSetNode; info: VariantInfo; positions: Map<string, Position> };

// Checks one set without changing it: its layout plan, or every problem that stops it from being laid out
function check(setNode: ComponentSetNode): { plan: Plan } | { problems: string[] } {
  const problems: string[] = [];
  try {
    const rotated = Inspector.collectRotationIssuesGrouped(setNode);
    if (rotated) problems.push(...rotated.variants.map(v => `Rotation ≠ 0, set it to 0: ${v}`));
    let info: VariantInfo | null;
    try { info = Inspector.readVariantProperties(setNode); }
    catch (e) { return { problems: [...problems, ...Inspector.explainBrokenSet(setNode, errorMessage(e))] }; }
    if (!info) return { problems: [...problems, "No variants."] };
    const duplicate = Inspector.validate(info);
    if (duplicate) problems.push(duplicate);
    problems.push(...Inspector.checkProperties(info));
    problems.push(...Inspector.contentOverhangs(setNode));
    if (problems.length) return { problems };
    const positions = LayoutService.plan(info);
    return positions ? { plan: { set: setNode, info, positions } } : { problems: ["Can't plan the layout of this set."] };
  } catch (e) {
    return { problems: [...problems, `Can't read the set: ${errorMessage(e)}`] };
  }
}

// Whole-page mode lines up the sets lying directly on the page, sorted by name, in rows up to
// CONFIG.maxRowWidth wide, and orders their layers the same way. Sets inside frames and sections keep their place.
function arrangeRows(sets: ComponentSetNode[]) {
  const placed = sets.filter(s => s.parent?.type === "PAGE");
  const gap = CONFIG.gapBetweenSets;
  let x = 0, y = 0, rowHeight = 0;
  for (const s of placed) {
    // Whole pixels: one set with a fractional size would shift every set after it off the pixel grid
    const width = Math.ceil(s.width), height = Math.ceil(s.height);
    if (x > 0 && x + width > CONFIG.maxRowWidth) { x = 0; y += rowHeight + gap; rowHeight = 0; }
    s.x = x; s.y = y;
    x += width + gap;
    rowHeight = Math.max(rowHeight, height);
  }
  for (let i = placed.length - 1; i >= 0; i--) placed[i].parent!.insertChild(0, placed[i]);
}

async function run() {
  const page = figma.currentPage;
  await page.loadAsync();
  removeOldReports(page);
  const selection = page.selection;
  const auto = !selection.length;
  const sets = (auto ? page.findAllWithCriteria({ types: ["COMPONENT_SET"] }) : setsInSelection(selection))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!sets.length) {
    Logger.error(auto
      ? "No ComponentSets on page."
      : "Nothing to lay out: select component sets, their variants, or frames that contain them.");
    return;
  }

  // Every problem is a show-stopper: check all sets first, change nothing until all of them are fine
  const plans: Plan[] = [];
  const failed: SetProblems[] = [];
  for (const setNode of sets) {
    const result = check(setNode);
    if ("plan" in result) plans.push(result.plan);
    else failed.push({ set: setNode, problems: result.problems });
  }

  if (failed.length) {
    const count = failed.reduce((n, g) => n + g.problems.length, 0);
    Logger.error(`Found ${count} problem${count === 1 ? "" : "s"} in ${failed.length} set${failed.length === 1 ? "" : "s"}. ` +
      "Nothing was changed — see the report on the canvas.");
    try { await createReport(failed); }
    catch (e) { Logger.error(`Could not create the report (${errorMessage(e)}). First problem in "${failed[0].set.name}": ${failed[0].problems[0]}`); }
    return;
  }

  for (const { set, info, positions } of plans) {
    Logger.info(`Processing: ${set.name}`);
    try { LayoutService.apply(info, positions, set); }
    catch (e) { throw new Error(`"${set.name}": ${errorMessage(e)}`); }
    Logger.info(`📐 Size: ${set.width}×${set.height}`);
  }

  if (auto) arrangeRows(sets);

  figma.viewport.scrollAndZoomIntoView(sets);
  figma.notify(`✅ Done! ${plans.length} ComponentSet${plans.length === 1 ? "" : "s"} updated.`);
}

(async function main() {
  try { await run(); }
  catch (e) { Logger.error(`HolySheet stopped: ${errorMessage(e)}`); }
  finally { figma.closePlugin(); }
})();
