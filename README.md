# HolySheet – Figma Plugin

Internal Figma plugin by DevExpress. Automatically arranges icon variants inside `ComponentSet` nodes into a structured grid based on their variant properties.

Designed specifically for DevExpress icon libraries to keep sheets consistent, clean, and easy to maintain.

---

## How it works

The plugin reads four variant properties from each `ComponentSet` and uses them to calculate a grid layout:

| Property | Role in layout |
|----------|----------------|
| `Set` | Horizontal blocks — `fluent`, `desktop_classic`, `blazor_classic` (other values follow alphabetically) |
| `Style` | Vertical sections within a block — `regular`, `light`, `filled` (other values follow alphabetically) |
| `Palette` | Rows within each Style section — `neutral` first, `colored` second (other values follow alphabetically). Sets that still use the old `Color` property are laid out the same way |
| `Size` | Columns within each block (sorted numerically) |

Each variant is centred in its cell. All coordinates and set sizes are whole pixels: a variant with an odd or fractional height is rounded to the nearest pixel, so it never shifts the rest of the set, or the sets after it in the row, off the pixel grid.

After positioning all variants, the plugin:
- Orders the variant layers in reading order: grid row by grid row, left to right
- Resizes each `ComponentSet` to fit its content
- Sets `Center / Center` constraints on every variant and all its inner layers recursively
- Places the sets in rows, sorted by name (whole-page mode only) and zooms in

The top-left variant becomes the set's default variant in Figma, so instances get the first Set's smallest icon in the top row. The top row is always one the first Set block (`fluent`) has: when `fluent` lacks the first Style/palette row that another Set has — say, `fluent` has only colored icons and `desktop_classic` has neutral ones too — `fluent`'s own top row goes first and the rows it lacks follow it. Without that, the default variant would be a `desktop_classic` or `blazor_classic` icon.

---

## Usage

Run the plugin in one of two modes:

**Selection** — select component sets, any of their variants or layers, or frames, sections and groups that contain sets. Only those sets are laid out; they stay where they are. A selection with no sets in it changes nothing and says so.

**Whole page** — run with nothing selected (by design). Every `ComponentSet` on the current page is laid out. The sets lying directly on the page are then lined up by name in rows up to 8000 px wide, from the top-left corner of the canvas, with a gap between them. Sets inside frames and sections keep their place.

Why 8000 px: Figma keeps canvas positions as 32-bit floats. Below 8192 px they still resolve 0.0005 px; far out on a single long row they don't, and an icon whose content sticks out of its frame by a thousandth of a pixel then exports a pixel wider or not depending on where its set happens to lie.

---

## Pre-checks

Before changing anything, the plugin checks every set it is about to lay out:

- a variant with `Rotation ≠ 0`
- a missing `Style`, `Palette` (or the old `Color`) or `Size` property — the report names which
- any other variant property, such as `State`: the grid has no place for it, so its variants would land on top of each other
- a `Size` value that is not a number, such as `20px`
- a variant whose frame isn't exactly `Size × Size`, such as 16.0002 × 16 for `Size=16`
- a variant larger than the 52 px grid cell
- content that sticks out of a variant's frame by more than 0.0005 px. Figma's REST export, which the icon export uses, makes the SVG a pixel wider from about 0.001 px (`viewBox="0 0 17 16"` for a 16 px icon). The plugin measures each set at the canvas origin, where positions are exact, and puts it back right away
- a set Figma can't read because its variant names clash. Figma then hides every property of the set, so the plugin reads the variant names instead and names the variant: two variants with the same properties, a variant without a value that the others have, a variant with a property the others don't have, or a name that isn't `Property=Value, …`

**Every problem is a show-stopper.** If any set has one, nothing is changed: a report on the canvas lists every problem, grouped by set, above the first set with problems, and the viewport moves to it. Fix the problems and run the plugin again — the new run replaces the report, and a clean run removes it. The plugin removes only the reports it created itself (it marks them with plugin data), never your own texts.

If something still fails while the variants are being moved, the plugin stops and names the set instead of hanging.

---

## Configuration

Adjust layout constants in the `CONFIG` block at the top of `code.ts`:

```ts
const CONFIG = {
  padding: 20,         // inner padding inside each ComponentSet
  step: 52,            // grid cell size (px)
  gapBetweenBlocks: 52, // gap between Set-blocks inside one ComponentSet
  gapBetweenSets: 20,  // gap between ComponentSet nodes and rows on canvas (auto mode only)
  maxRowWidth: 8000,   // row width in auto mode; keep it under 8192 (see Usage)
  overhangTolerance: 0.0005, // how far content may stick out of a variant's frame (px)
  props: {
    set: "Set",
    style: "Style",
    palette: "Palette",
    size: "Size"
  },
  legacyPaletteProp: "Color",                                // read when a set has no Palette property
  setOrder: ["fluent", "desktop_classic", "blazor_classic"], // block order, left to right
  styleOrder: ["regular", "light", "filled"],                // section order, top to bottom
  paletteOrder: ["neutral", "colored"]                       // row order within a section
};
```

---

## Development

`code.ts` is compiled to `code.js`, which Figma loads — commit both.

```bash
npm ci
npm test   # builds code.js and runs the layout tests in test/
```
