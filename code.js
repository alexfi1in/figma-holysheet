"use strict";
/// <reference types="@figma/plugin-typings" />
/** =============================================
 *  HolySheet — ComponentSet Auto‑Layout Plugin
 *  Modular (IIFE) refactor: Logger, Inspector, Layout
 *  ============================================= */
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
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
};
/** ========== [ LOGGER ] ========== **/
const Logger = {
    info: (msg) => console.log("[HolySheet]", msg),
    error: (msg) => {
        figma.notify(msg, { error: true, timeout: 5000 });
        console.error("[HolySheet]", msg);
    },
};
/** ========== [ INSPECTOR ] ========== **/
const Inspector = (() => {
    function variantKey(props, keys) {
        return keys.map(k => { var _a; return (_a = props[k]) !== null && _a !== void 0 ? _a : ""; }).join("|");
    }
    function sortByName(items) {
        items.sort((a, b) => a.node.name.localeCompare(b.node.name));
    }
    function readVariantProperties(set) {
        var _a;
        const keySet = new Set();
        const valMap = {};
        const variants = [];
        for (const child of set.children) {
            if (child.type !== "COMPONENT")
                continue;
            const props = (_a = child.variantProperties) !== null && _a !== void 0 ? _a : {};
            variants.push({ node: child, properties: props });
            for (const [k, v] of Object.entries(props)) {
                keySet.add(k);
                if (!valMap[k])
                    valMap[k] = new Set();
                valMap[k].add(v);
            }
        }
        if (!variants.length)
            return null;
        sortByName(variants);
        return { propertyKeys: Array.from(keySet).sort(), propertyValues: valMap, variants };
    }
    function validate(info) {
        const seen = new Set();
        for (const v of info.variants) {
            const key = variantKey(v.properties, info.propertyKeys);
            if (seen.has(key))
                return `Duplicate variant properties: ${key}`;
            seen.add(key);
        }
        return null;
    }
    // The palette property a set uses: Palette, or the old Color in sets made before 2026-10
    function paletteProp(info) {
        return info.propertyValues[CONFIG.props.palette] ? CONFIG.props.palette : CONFIG.legacyPaletteProp;
    }
    const isNumber = (s) => s.trim() !== "" && Number.isFinite(Number(s));
    // Up to 5 decimals: enough to show 16.0002 or 15.99997, which 2 decimals would print as 16
    const px = (n) => String(Number(n.toFixed(5)));
    // Problems the layout can't place correctly: without these checks variants overlap or land in the wrong column
    function checkProperties(info) {
        var _a;
        const { props, step } = CONFIG;
        const palette = paletteProp(info);
        const problems = [];
        const missing = [props.style, palette, props.size].filter(k => !info.propertyValues[k]);
        if (missing.length) {
            const names = missing.map(k => (k === palette ? `${props.palette} (or the old ${CONFIG.legacyPaletteProp})` : k));
            problems.push(`Missing variant propert${missing.length === 1 ? "y" : "ies"}: ${names.join(", ")}.`);
        }
        const known = [props.set, props.style, palette, props.size];
        for (const k of info.propertyKeys) {
            if (!known.includes(k))
                problems.push(`Unknown variant property "${k}": HolySheet can't place it, the variants would overlap.`);
        }
        for (const v of Array.from((_a = info.propertyValues[props.size]) !== null && _a !== void 0 ? _a : [])) {
            if (!isNumber(v))
                problems.push(`Size is not a number: "${v}".`);
        }
        for (const v of info.variants) {
            const { width, height } = v.node;
            const size = v.properties[props.size];
            if (size !== undefined && isNumber(size) && (width !== Number(size) || height !== Number(size))) {
                problems.push(`Frame is ${px(width)}×${px(height)} px, Size is ${size}: ${v.node.name}`);
            }
            if (width > step || height > step)
                problems.push(`Larger than the ${step} px cell (${px(width)}×${px(height)}): ${v.node.name}`);
        }
        return problems;
    }
    // Content that sticks out of a variant's frame makes the exported SVG a pixel wider. Figma rounds canvas
    // positions to float32, so far from the canvas origin a sub-pixel overhang reads as 0 or as twice its size:
    // the set is measured at the origin, where float32 is precise, and goes back to its place right after.
    function contentOverhangs(set) {
        const problems = [];
        const box = set.absoluteBoundingBox;
        const x0 = set.x, y0 = set.y;
        try {
            if (box) {
                set.x = x0 - box.x;
                set.y = y0 - box.y;
            }
            for (const v of set.children) {
                if (v.type !== "COMPONENT")
                    continue;
                const frame = v.absoluteBoundingBox, drawn = v.absoluteRenderBounds;
                if (!frame || !drawn)
                    continue;
                const sides = [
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
        }
        finally {
            set.x = x0;
            set.y = y0;
        }
        return problems;
    }
    // Figma refuses to read the properties of a set whose variant names clash, but the names stay
    // readable: find the clash there, so the report names the variant instead of Figma's generic error
    function explainBrokenSet(set, figmaMessage) {
        const problems = [];
        const parsed = [];
        for (const child of set.children) {
            if (child.type !== "COMPONENT")
                continue;
            const props = {};
            let wellFormed = true;
            for (const part of child.name.split(",")) {
                const i = part.indexOf("=");
                const key = i > 0 ? part.slice(0, i).trim() : "";
                if (!key) {
                    wellFormed = false;
                    break;
                }
                props[key] = part.slice(i + 1).trim();
            }
            if (wellFormed)
                parsed.push({ name: child.name, props });
            else
                problems.push(`Name is not "Property=Value, …": ${child.name}`);
        }
        // A property most variants lack is extra on the few that have it; one most variants have is missing from the rest
        const keySet = new Set();
        parsed.forEach(p => Object.keys(p.props).forEach(k => keySet.add(k)));
        const keys = Array.from(keySet).sort();
        for (const k of keys) {
            const having = parsed.filter(p => k in p.props);
            if (having.length * 2 <= parsed.length)
                having.forEach(p => problems.push(`Extra property ${k}: ${p.name}`));
            else
                parsed.filter(p => !(k in p.props)).forEach(p => problems.push(`No ${k} value: ${p.name}`));
        }
        const seen = new Set();
        for (const p of parsed) {
            const key = keys.map(k => { var _a; return `${k}=${(_a = p.props[k]) !== null && _a !== void 0 ? _a : ""}`; }).join("|");
            if (seen.has(key))
                problems.push(`Same properties as another variant: ${p.name}`);
            seen.add(key);
        }
        return problems.length ? problems : [`Figma reports errors in this set (${figmaMessage}). Open the set in Figma to see them.`];
    }
    function resetConstraints(node) {
        node.constraints = { horizontal: "MIN", vertical: "MIN" };
    }
    function applyCenterConstraints(node) {
        if ("constraints" in node)
            node.constraints = { horizontal: "CENTER", vertical: "CENTER" };
        if ("children" in node)
            node.children.forEach(applyCenterConstraints);
    }
    function hasNonZeroRotation(node) {
        return Math.abs(node.rotation) > 0.001;
    }
    function collectRotationIssuesGrouped(set) {
        const variants = [];
        for (const child of set.children) {
            if (child.type !== "COMPONENT")
                continue;
            if (hasNonZeroRotation(child))
                variants.push(child.name);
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
    function sortByOrder(keys, order) {
        const rank = (k) => (order.indexOf(k) === -1 ? order.length : order.indexOf(k));
        return keys.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    }
    // Whole pixels everywhere: an odd or fractional variant height would otherwise give fractional
    // coordinates to the whole set, and a fractional set width to every set after it in the row
    function plan(info) {
        var _a, _b, _c, _d, _e, _f, _g;
        const { step, padding, gapBetweenBlocks, props } = CONFIG;
        const { set: setProp, style: styleProp, size: sizeProp } = props;
        const paletteProp = Inspector.paletteProp(info);
        const styles = sortByOrder(Array.from((_a = info.propertyValues[styleProp]) !== null && _a !== void 0 ? _a : []), CONFIG.styleOrder);
        const palettes = sortByOrder(Array.from((_b = info.propertyValues[paletteProp]) !== null && _b !== void 0 ? _b : []), CONFIG.paletteOrder);
        const sizes = Array.from((_c = info.propertyValues[sizeProp]) !== null && _c !== void 0 ? _c : []).sort((a, b) => Number(a) - Number(b));
        if (!sizes.length || !styles.length || !palettes.length)
            return null;
        // group variants by Set
        const setGroups = new Map();
        for (const v of info.variants) {
            const key = (_d = v.properties[setProp]) !== null && _d !== void 0 ? _d : "default";
            let arr = setGroups.get(key);
            if (!arr) {
                arr = [];
                setGroups.set(key, arr);
            }
            arr.push(v);
        }
        const idx = (arr) => new Map(arr.map((v, i) => [v, i]));
        const iStyle = idx(styles), iPalette = idx(palettes), iSize = idx(sizes);
        const setKeys = sortByOrder(Array.from(setGroups.keys()), CONFIG.setOrder);
        // Grid rows: every Style × palette pair, in that order
        const gridRow = (v) => { var _a, _b, _c, _d; return ((_b = iStyle.get((_a = v.properties[styleProp]) !== null && _a !== void 0 ? _a : "")) !== null && _b !== void 0 ? _b : 0) * palettes.length + ((_d = iPalette.get((_c = v.properties[paletteProp]) !== null && _c !== void 0 ? _c : "")) !== null && _d !== void 0 ? _d : 0); };
        // The top-left variant becomes the set's default. When the first Set block has nothing in the top row
        // (fluent has only colored icons, desktop_classic has neutral ones too), that default would come from
        // another block: then the first block's own top row goes first, and the rows above it follow it.
        const firstBlockTop = Math.min(...setGroups.get(setKeys[0]).map(gridRow));
        const rowOrder = Array.from({ length: styles.length * palettes.length }, (_, i) => i);
        if (info.variants.some(v => gridRow(v) < firstBlockTop)) {
            rowOrder.splice(firstBlockTop, 1);
            rowOrder.unshift(firstBlockTop);
        }
        const rowPlace = new Map(rowOrder.map((r, i) => [r, i]));
        const pos = new Map();
        let baseX = 0;
        const blockW = sizes.length * step;
        for (const setKey of setKeys) {
            for (const v of setGroups.get(setKey)) {
                const sx = (_f = iSize.get((_e = v.properties[sizeProp]) !== null && _e !== void 0 ? _e : "")) !== null && _f !== void 0 ? _f : 0;
                const x = Math.round(baseX + sx * step + padding);
                const row = ((_g = rowPlace.get(gridRow(v))) !== null && _g !== void 0 ? _g : 0) * step + padding;
                const y = Math.round(row + step / 2 - v.node.height / 2);
                pos.set(Inspector.variantKey(v.properties, info.propertyKeys), { x, y, row });
            }
            baseX += blockW + gapBetweenBlocks;
        }
        return pos;
    }
    function apply(info, map, setNode) {
        const at = (v) => map.get(Inspector.variantKey(v.properties, info.propertyKeys));
        info.variants.forEach(v => {
            var _a, _b, _c, _d;
            Inspector.resetConstraints(v.node);
            v.node.x = (_b = (_a = at(v)) === null || _a === void 0 ? void 0 : _a.x) !== null && _b !== void 0 ? _b : 0;
            v.node.y = (_d = (_c = at(v)) === null || _c === void 0 ? void 0 : _c.y) !== null && _d !== void 0 ? _d : 0;
        });
        // Layers in reading order: grid row by grid row, left to right. Sorting by y would put the taller
        // icons of a row first, since every icon is centred in its cell.
        const ordered = info.variants.slice().sort((a, b) => { var _a, _b, _c, _d; return (((_b = (_a = at(a)) === null || _a === void 0 ? void 0 : _a.row) !== null && _b !== void 0 ? _b : 0) - ((_d = (_c = at(b)) === null || _c === void 0 ? void 0 : _c.row) !== null && _d !== void 0 ? _d : 0)) || (a.node.x - b.node.x); });
        ordered.forEach((v, i) => setNode.insertChild(i, v.node));
        if (!setNode.children.length)
            return;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        setNode.children.forEach(c => {
            minX = Math.min(minX, c.x);
            minY = Math.min(minY, c.y);
            maxX = Math.max(maxX, c.x + c.width);
            maxY = Math.max(maxY, c.y + c.height);
        });
        const dx = Math.round(minX - CONFIG.padding), dy = Math.round(minY - CONFIG.padding);
        setNode.children.forEach(c => { c.x -= dx; c.y -= dy; });
        setNode.resizeWithoutConstraints(Math.round(maxX - minX + CONFIG.padding * 2), Math.round(maxY - minY + CONFIG.padding * 2));
        info.variants.forEach(v => Inspector.applyCenterConstraints(v.node));
    }
    return { plan, apply };
})();
const REPORT_NAME = "HolySheet report";
const REPORT_KEY = "holysheet"; // plugin data that marks the plugin's own report, so a designer's text is never removed
function removeOldReports(page) {
    for (const node of page.children.slice()) {
        if (node.getPluginData(REPORT_KEY) === "report")
            node.remove();
    }
}
// A text on the canvas listing every problem by set, placed above the first set with problems
function createReport(groups) {
    return __awaiter(this, void 0, void 0, function* () {
        var _a;
        yield figma.loadFontAsync({ family: "Inter", style: "Regular" });
        yield figma.loadFontAsync({ family: "Inter", style: "Bold" });
        const text = figma.createText();
        text.name = REPORT_NAME;
        text.setPluginData(REPORT_KEY, "report");
        try {
            text.fontName = { family: "Inter", style: "Regular" };
        }
        catch ( /* keep default font if unavailable */_b) { /* keep default font if unavailable */ }
        const title = "HolySheet changed nothing. Fix these problems and run it again:";
        const lines = [title, ""];
        const ranges = [{ start: 0, end: title.length, kind: "title" }];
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
            if (gi < groups.length - 1) {
                lines.push("");
                offset += 1;
            }
        });
        text.characters = lines.join("\n");
        text.textAutoResize = "HEIGHT";
        text.fontSize = 12;
        for (const r of ranges) {
            if (r.kind === "title") {
                text.setRangeFontName(r.start, r.end, { family: "Inter", style: "Bold" });
                text.setRangeFontSize(r.start, r.end, 12);
                text.setRangeFills(r.start, r.end, [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }]);
            }
            else if (r.kind === "set") {
                text.setRangeFontName(r.start, r.end, { family: "Inter", style: "Bold" });
                text.setRangeFontSize(r.start, r.end, 12);
            }
            else {
                text.setRangeFontSize(r.start, r.end, 12);
            }
        }
        // On the page itself, in page coordinates: a set may lie inside a frame
        figma.currentPage.appendChild(text);
        const anchor = groups[0].set;
        const box = (_a = anchor.absoluteBoundingBox) !== null && _a !== void 0 ? _a : { x: anchor.x, y: anchor.y };
        text.x = box.x;
        text.y = box.y - text.height - 40;
        figma.viewport.scrollAndZoomIntoView([text]);
    });
}
/** ========== [ MAIN ] ========== **/
// Reads `message` directly: an error thrown from another JS realm is not `instanceof Error` here
const errorMessage = (e) => (e && typeof e === "object" && "message" in e ? String(e.message) : String(e));
// The sets a selection points at: selected sets, the set around a selected variant or layer,
// and the sets inside selected frames, sections and groups
function setsInSelection(selection) {
    const found = new Set();
    for (const node of selection) {
        let n = node;
        while (n && n.type !== "COMPONENT_SET")
            n = n.parent;
        if (n)
            found.add(n);
        else if ("findAllWithCriteria" in node)
            node.findAllWithCriteria({ types: ["COMPONENT_SET"] }).forEach(s => found.add(s));
    }
    return Array.from(found);
}
// Checks one set without changing it: its layout plan, or every problem that stops it from being laid out
function check(setNode) {
    const problems = [];
    try {
        const rotated = Inspector.collectRotationIssuesGrouped(setNode);
        if (rotated)
            problems.push(...rotated.variants.map(v => `Rotation ≠ 0, set it to 0: ${v}`));
        let info;
        try {
            info = Inspector.readVariantProperties(setNode);
        }
        catch (e) {
            return { problems: [...problems, ...Inspector.explainBrokenSet(setNode, errorMessage(e))] };
        }
        if (!info)
            return { problems: [...problems, "No variants."] };
        const duplicate = Inspector.validate(info);
        if (duplicate)
            problems.push(duplicate);
        problems.push(...Inspector.checkProperties(info));
        problems.push(...Inspector.contentOverhangs(setNode));
        if (problems.length)
            return { problems };
        const positions = LayoutService.plan(info);
        return positions ? { plan: { set: setNode, info, positions } } : { problems: ["Can't plan the layout of this set."] };
    }
    catch (e) {
        return { problems: [...problems, `Can't read the set: ${errorMessage(e)}`] };
    }
}
// Whole-page mode lines up the sets lying directly on the page, sorted by name, in rows up to
// CONFIG.maxRowWidth wide, and orders their layers the same way. Sets inside frames and sections keep their place.
function arrangeRows(sets) {
    const placed = sets.filter(s => { var _a; return ((_a = s.parent) === null || _a === void 0 ? void 0 : _a.type) === "PAGE"; });
    const gap = CONFIG.gapBetweenSets;
    let x = 0, y = 0, rowHeight = 0;
    for (const s of placed) {
        // Whole pixels: one set with a fractional size would shift every set after it off the pixel grid
        const width = Math.ceil(s.width), height = Math.ceil(s.height);
        if (x > 0 && x + width > CONFIG.maxRowWidth) {
            x = 0;
            y += rowHeight + gap;
            rowHeight = 0;
        }
        s.x = x;
        s.y = y;
        x += width + gap;
        rowHeight = Math.max(rowHeight, height);
    }
    for (let i = placed.length - 1; i >= 0; i--)
        placed[i].parent.insertChild(0, placed[i]);
}
function run() {
    return __awaiter(this, void 0, void 0, function* () {
        const page = figma.currentPage;
        yield page.loadAsync();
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
        const plans = [];
        const failed = [];
        for (const setNode of sets) {
            const result = check(setNode);
            if ("plan" in result)
                plans.push(result.plan);
            else
                failed.push({ set: setNode, problems: result.problems });
        }
        if (failed.length) {
            const count = failed.reduce((n, g) => n + g.problems.length, 0);
            Logger.error(`Found ${count} problem${count === 1 ? "" : "s"} in ${failed.length} set${failed.length === 1 ? "" : "s"}. ` +
                "Nothing was changed — see the report on the canvas.");
            try {
                yield createReport(failed);
            }
            catch (e) {
                Logger.error(`Could not create the report (${errorMessage(e)}). First problem in "${failed[0].set.name}": ${failed[0].problems[0]}`);
            }
            return;
        }
        for (const { set, info, positions } of plans) {
            Logger.info(`Processing: ${set.name}`);
            try {
                LayoutService.apply(info, positions, set);
            }
            catch (e) {
                throw new Error(`"${set.name}": ${errorMessage(e)}`);
            }
            Logger.info(`📐 Size: ${set.width}×${set.height}`);
        }
        if (auto)
            arrangeRows(sets);
        figma.viewport.scrollAndZoomIntoView(sets);
        figma.notify(`✅ Done! ${plans.length} ComponentSet${plans.length === 1 ? "" : "s"} updated.`);
    });
}
(function main() {
    return __awaiter(this, void 0, void 0, function* () {
        try {
            yield run();
        }
        catch (e) {
            Logger.error(`HolySheet stopped: ${errorMessage(e)}`);
        }
        finally {
            figma.closePlugin();
        }
    });
})();
