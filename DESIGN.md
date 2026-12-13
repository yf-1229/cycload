---
name: Cycload
description: Shared cyclist ridability map — the branchead family signature carried onto terrain
colors:
  ink: "#0a0a0a"
  ink-soft: "#171717"
  mid: "#737373"
  meta: "#525252"
  hairline: "#e5e5e5"
  hairline-soft: "#ededed"
  canvas: "#f5f5f5"
  container: "#ebebeb"
  paper: "#ffffff"
  surface-alt: "#fafafa"
  ember: "#e7000b"
  error: "#b3000a"
  error-container: "#fdf0f0"
  error-text: "#7a0007"
  field-border: "#6b6b6b"
  scrim: "rgba(23, 23, 23, 0.4)"
  dark-surface: "#0a0a0a"
  dark-paper: "#171717"
  dark-container: "#1f1f1f"
  dark-high: "#2a2a2a"
  dark-on-surface: "#fafafa"
  dark-meta: "#a3a3a3"
typography:
  brand:
    fontFamily: "Geist, Zen Kaku Gothic New, Hiragino Sans, Noto Sans JP, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Geist, Zen Kaku Gothic New, Hiragino Sans, Noto Sans JP, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Geist, Zen Kaku Gothic New, Hiragino Sans, Noto Sans JP, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Geist, Zen Kaku Gothic New, Hiragino Sans, Noto Sans JP, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.7
    letterSpacing: "0.005em"
  body-compact:
    fontFamily: "Geist, Zen Kaku Gothic New, Hiragino Sans, Noto Sans JP, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.7
    letterSpacing: "0.005em"
  label:
    fontFamily: "Geist, Zen Kaku Gothic New, Hiragino Sans, Noto Sans JP, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.6
    letterSpacing: "0.005em"
  caption-mono:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.33
    letterSpacing: "0.06em"
  meta-mono:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "10.5px"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "0.01em"
rounded:
  sm: "6px"
  nested: "10px"
  pill: "18px"
  card: "24px"
spacing:
  base: "4px"
  gap-xs: "6px"
  gap-sm: "8px"
  gap-md: "12px"
  gap-lg: "16px"
  panel: "22px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.pill}"
    height: "44px"
    padding: "0 16px"
  button-primary-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    height: "44px"
    padding: "0 16px"
  button-text:
    textColor: "{colors.mid}"
    rounded: "{rounded.pill}"
    height: "44px"
    padding: "0 8px"
  sheet:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    width: "min(372px, calc(100% - 32px))"
    padding: "22px"
  popover:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "8px"
  field:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    height: "48px"
    padding: "11px 14px"
  badge:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink-soft}"
    rounded: "{rounded.pill}"
    height: "22px"
    padding: "0 8px"
---

# Design System: Cycload

## Overview

**Creative North Star: "The Field Instrument"**

Cycload is the branchead family's clinical blueprint taken outdoors: the same achromatic paper and ink, now floating as instruments over a full-bleed, full-colour survey. The map is the terrain; every piece of chrome is solid paper with a hairline and a barely-perceptible offset, sized so a gloved thumb can hit it. Nothing is decorative on this surface, because every colour underneath it already means something — 快適 through 通れない.

The system reads as measured rather than friendly. Type is Geist at tight display tracking with Japanese falling back to the system Gothic stack; numbers are tabular mono; captions are 12px uppercase mono with a trailing hairline rule. Copy is calm and plain: it states what a thing does and what it cannot promise, and it never inflates into a marketing rhythm. The visible discipline — one 44px floor, one radius ladder, one hairline — is what makes a busy map with reports, routes, sheets and a legend on it still readable at 375px.

This is a family member, not a variant: values come from the branchead `series/tokens.css` canonical source and are enforced by `src/styles/designTokens.test.js`. Two directions are explicitly rejected on this surface: **pastel Material You** (tonal-tinted surfaces and blob radii would erase the hairline hierarchy) and **neon data-viz** (glow, gradients and animated heat would compete with the difficulty colours that carry the product's information). Map data colours and one ember logo mark are the only saturated pigment in the system.

**Key Characteristics:**
- Achromatic surfaces (canvas `#f5f5f5`, paper `#ffffff`, alt `#fafafa`) with hairline `#e5e5e5` borders.
- Ink `#0a0a0a` as both text and the primary fill; the ink pill inverts to paper in dark mode.
- Radius encodes hierarchy: 6 / 10 / 18 / 24.
- 44px minimum interactive floor at every width; 48px for map controls on coarse pointers.
- Geist + Geist Mono, self-hosted, no third-party font request.
- Elevation is a hairline plus a micro offset — never blur, never translucency.
- Difficulty colours (`#16803c`, `#eab308`, `#ea6a0a`, `#dc2626`, `#111111`) live outside the brand palette.

## Colors

An achromatic ladder with one ember mark and one error red; everything else in colour belongs to the map's data.

### Primary
- **Ink** (`#0a0a0a`, `--bh-ink`): body text, headings, the primary button fill, focus ring, waypoint end markers, the drawn route line.
- **Ink Soft** (`#171717`, `--bh-ink-soft`): secondary prose (`.bh-lead`), solid badge fill, the primary button hover state.

### Neutral
- **Canvas** (`#f5f5f5`, `--bh-canvas`): app background, `--surface`, field fill, soft badge fill.
- **Paper** (`#ffffff`, `--bh-paper`): every floating surface — sheets, popovers, action bar, legend, map controls.
- **Surface Alt** (`#fafafa`, `--bh-surface-alt`): `--on-primary`, notice background, the page's second paper step.
- **Container** (`#ebebeb`, `--surface-container-high`): pressed and hover fill inside a paper surface.
- **Mid** (`#737373`, `--bh-mid`): captions, decorative mono labels — never small metadata on the canvas.
- **Meta** (`#525252`, `--on-surface-variant`): the app's metadata and secondary-copy grey. It deliberately deviates from `--bh-mid`: `#737373` measures ≈4.1:1 at 10.5–13px on canvas and fails AA, so this token is allowlisted as an app colour in `designTokens.test.js`.
- **Hairline** (`#e5e5e5`, `--bh-hairline`): every border, divider and separating rule. A 3:1 boundary belongs to **Field Border** (`#6b6b6b`) instead — hairlines only have to make empty fields findable by their own edge.

### Secondary
- **Ember** (`#e7000b`, `--bh-ember`): the logo mark and nothing else. It is decorative, not a status colour.
- **Error** (`#b3000a` on `#fdf0f0` with `#7a0007` text): form errors, the alert notice slot, `recent_average` warnings. Error red is information; ember is identity.

### Named Rules

**The One Ember Rule.** Ember appears in the brand mark alone. If a new surface needs emphasis, it uses ink fill, a 2px border, or mono weight — not the ember.

**The Data-Colour Exemption Rule.** Difficulty levels, reference layers and information markers keep their own colours and are exempt from this palette, because they encode ridability. Never restyle a difficulty level into brand ink, and never let a UI accent borrow a difficulty colour.

**The Dark Is A Repaint Rule.** Dark mode is the same system inverted through one low-specificity `.dark` block: `#0a0a0a` surface, `#171717` paper, `#1f1f1f` container, `#fafafa` ink. The basemap itself is repainted by inverting lightness per layer (`src/lib/mapStyle.js`), not by a CSS filter, so parks stay green and water stays blue.

## Typography

**Display / Body / Label-Mono Fonts:** Geist (self-hosted 400/500/600) with the Japanese system Gothic stack behind it, and Geist Mono for captions, figures and provenance lines. Geist's tight display tracking reads technical; the mono is the system's measuring-instrument voice and always carries tabular numbers.

### Hierarchy
- **Brand** (600, 17px, 1.2, −0.02em): the one-line "Cycload" wordmark in the floating pill. No caption under it — a second 10px label for the same thing is banned.
- **Title** (600, 22px, 1.3, −0.02em, `word-break: auto-phrase`): sheet and dialog headings (`.intro-card h2`, `.flow-sheet h2`, `.modal h2`). The route sheet drops to 20px because it shares the corner with the map.
- **Headline** (600, 20px, 1.3, −0.02em): the route stat figures (`.route-stats strong`).
- **Body** (400, 14px, 1.7, 0.005em): buttons, menu items, default text.
- **Body Compact** (400, 13px, 1.7): sheet body copy, notices, status lines, list rows.
- **Label** (500, 13px, 1.6): field labels, summary rows, legend toggles.
- **Caption Mono** (400, 12px, 1.33, 0.06em, uppercase): `.bh-caption`, the panel opener with its trailing hairline. It names a task (はじめに / 投稿 / ルート) and never numbers it — the flow rail is the app's only numbering.
- **Meta Mono** (400, 10.5px, 1.55, 0.01em): popup dates, attribution, provenance notes. The smallest size the system allows, and only inside a paper surface.
- **Micro Label** (500, 12.5px) and **Micro Mono** (400, 11px): the form-error line and the `details`/legend detail body. Two sizes exist below Body Compact because 13px is a sheet's reading size, and 13px inside an overlay that must not cover the map is a panel, not a hint; 11px is also the step-rail label size, so the rail and the legend body share one micro voice.

Off-scale sizes are enumerated rather than free: 10 / 10.5 / 11 / 11.5 / 12 / 12.5 / 13 / 14 / 15 / 16 / 17 / 18 / 20 / 22px. Anything outside that list is a mistake, and any new size must be added here in the same change. The 15px and 18px steps exist only for the map popup's reason headings and the difficulty-option label; they are not a licence for another intermediate step.

### Named Rules

**The Rail Counts, Captions Describe Rule.** Exactly one component may show numbers of progress — the `<ol>` step rail. Captions name a task without digits, step numbers inside content lists are mono at 11px, and no surface may run two numbering systems at once.

**The Auto-Phrase Rule.** Every Japanese heading keeps `word-break: auto-phrase`. Without it a 22px Japanese line breaks mid-word and the heading reads as a different, clumsier sentence.

## Layout

A full-bleed map with floating chrome in one corner system: sheets and task panels at `top: 16px; left: 16px`, width `min(372px, calc(100% - 32px))`; the action bar at `right: 16px; bottom: 20px`; the legend at `left: 16px; bottom: 22px`. Panel padding is 22px (14px on the intro card at ≤360px). The app shell takes `100vh` and then `100dvh`; percentage heights left a dead gap behind mobile browser chrome.

Spacing is a 4px base with 6 / 8 / 12 / 16 used for gaps and 22px for panel padding. Breakpoints are `max-width: 600px`, `max-width: 360px`, and `min-width: 601px`; there is no desktop grid because there is no desktop page — the map is the page.

Mobile keeps a 64px left gutter for the sheets (width `calc(100% - 74px)`) so MapLibre's controls stay usable, and the height cap is absolute and shared: `calc(100% - 98px - env(safe-area-inset-bottom))` — the sheets' 10px top offset plus the action bar's 28px inset and 60px height. Only the drawing state narrows further (`min(45%, …)` at ≤600px, `min(46%, …)` at ≤360px), because only it has to yield map space. The two tall states are scroll containers with their actions pinned to the bottom of the scroll (`.route-nav-actions`, `.route-edit-footer`).

### Named Rules

**The 44px Floor Rule.** Every interactive target is at least 44px tall — sheet close buttons, `details` summaries, the admin toggle, the legend summary. Map controls go to 48px under `@media (pointer: coarse)`. Nothing may reintroduce 40/42px heights.

**The One Corner Rule.** A task opens exactly one sheet, in the same corner, with the same caption → h2 → rail → status → actions shape. The posting sheet reshapes the route sheet's shell on purpose: "a task is open" should be one thing to recognise.

**The Idle Chrome Rule.** The brand pill, theme and menu controls render only while idle, and the action bar yields to a finished route, so no floating control ever overlaps a sheet or a task's primary action.

## Elevation & Depth

Flat paper on a hairline. Depth comes from a 1px border plus a barely-perceptible offset shadow, and from the canvas/paper step — never from blur, translucency or a coloured shadow. The floating controls, action bar, legend and task sheets are opaque, which is what keeps 13px text readable over a screenshot-busy map.

**Shadow Vocabulary**
- `--elevation-1` / `--bh-shadow-card` — `0 0 0 1px rgba(23,23,23,.05), 0 1px 3px rgba(0,0,0,.1), 0 1px 2px -1px rgba(0,0,0,.1)`: resting chrome (brand pill, top controls, legend, map controls, empty-state card).
- `--elevation-2` / `--bh-shadow-pop` — `0 0 0 1px rgba(23,23,23,.05), 0 16px 40px -12px rgba(0,0,0,.18), 0 2px 8px rgba(0,0,0,.06)`: things that interrupt (sheets, menu popover, dialogs, map popups, action bar).
- Dark mode redefines both as white-hairline plus deeper black offset; no other shadow values exist.

### Named Rules

**The Hairline Not Glass Rule.** No `backdrop-filter`, no translucent surface, no gradient. A floating control is solid paper with `1px solid var(--outline)`; if it needs to be seen over the map, raise the shadow step instead of the opacity.

**The Two Steps Only Rule.** There are exactly two elevation steps. A third shadow recipe means the surface is not using the system — pick step 1 or step 2.

## Shapes

Radius is hierarchy, not decoration: **6px** small (focus rings, attribution, β tags), **10px** nested (inputs in a panel, list containers, menu rows, disclosure bodies, textareas), **18px** interactive pills (buttons, chips, badges, map control groups, segmented language switch), **24px** containers (sheets, dialogs, popovers, legend, action bar, map popups). Circles stay circles: 6px status dots, 34px waypoint discs with an ink ring, 24px numbered point badges.

Borders are 1px hairlines everywhere except two deliberate cases: the text-field boundary (`#6b6b6b`, 3:1 per SC 1.4.11) and the selected difficulty option (2px ink). The logo tile is an 8–9px rounded square, the one radius that is neither a pill nor a container.

**3px swatches.** A difficulty colour appears as a 14×5 bar (`.legend-color`, `.difficulty-option::before`), and that bar carries a 3px radius. It is deliberately off the ladder: the ladder describes surfaces, and a swatch is a sample of a colour, not a pressable thing — a 10px radius on a 5px-tall bar rounds it into a lozenge and starts reading as a chip. This is the single documented exception; do not extend 3px to any control that can be pressed.

### Named Rules

**The Radius Means Something Rule.** A 24px radius says "this is a container you can read", an 18px radius says "this is a thing you press". Do not use 18px for a card or 24px for a button.

**The No 28px Pills Rule.** Material You's oversized pill radii and blob shapes are rejected here: they flatten the 6/10/18/24 ladder into one soft silhouette and read as a different product.

## Components

**Buttons** — Pressable paper and ink pills, 44px tall, 18px radius, 14px/500 label. *Primary* (`.btn-primary`, `.map-action.primary`, `.intro-primary`, `.route-primary`): ink fill `#0a0a0a` with paper text; hover holds the same ink in light mode (only the dark-mode pill steps to `#e5e5e5`), so the label, not the fill, is what changes state — full-width inside a sheet when it is the step's single action. *Secondary* (`.btn-secondary`, `.map-action.secondary`): paper fill with a hairline border, hover to container. *Text* (`.route-text-button`, `.flag-button`, `.route-point-list li button`): borderless, mid or variant colour, underline allowed, still 44px. *Disabled*: background `--surface-container`, text `--on-surface-variant`, `opacity: 1`, via `button:disabled:not(:enabled)` so it beats two-class component rules; the label must stay readable rather than dropping to ~2.4:1. Active press shifts 0.5px and is suppressed under `prefers-reduced-motion`.

**Sheets and dialogs** — Solid paper, 24px radius, 1px hairline, step-2 shadow. A sheet opens with `.bh-caption` (mono, uppercase, trailing rule) above a 22px/600 heading, then the step rail, then one status region, then actions. The close control is a 44px round paper button with an inline SVG ×; the report dialog has no corner × at all because its labelled 戻る already leaves the task.

**Flow rail** — An `<ol>` of two or three equal cells, 11px labels, 10px mono step numbers, 10px nested radius. `data-state="current"` fills ink with paper text; `data-state="done"` keeps an ink border and appends ✓. Exactly one cell is current, or all are done when the flow finishes.

**Chips, badges and tags** — 22px pill badges (`.bh-badge`: solid ink-soft / soft canvas / outline), 11px reason tags with a hairline border, `+`/`−` mono glyphs as disclosure affordances, a small β tag for the two beta layers. Nothing here takes a colour.

**Inputs** — 48px min-height fields, 16px text (iOS focus zoom), `--field-border` 1px boundary, canvas fill, pill radius for single-line and 10px for textareas, hover darkening the border to ink. Labels are 13px/500 with a red asterisk span; errors are `--error` at 12.5px and are also announced through `role="alert"`.

**Legend** — A paper card at 11px that carries the five difficulty keys inline as 44px toggles (a colour never needs opening a panel to be understood, and the key is the map's only filter: pressed=false hides that level, drawn as an outline swatch and muted label). While any level is hidden a `.legend-filter-note` states it in words and offers すべて表示, because a filtered map must never read as a map where nothing was reported. 詳しく holds descriptions, attribution and the two default-off beta layers behind one 開発中 disclosure. Dot-line note, "colourless means unreported or unloaded" wording, and the attribution mono line live in that detail body, and its summary must stay ≥44px.

**Map chrome and markers** — MapLibre controls restyled to the same paper vocabulary (44px buttons in an 18px pill group, top-left offset 58px so the brand pill clears them), a compact attribution share the bottom-right with the scale bar. Waypoints are 34px paper discs with a 2px ink ring; start and end fill ink; fillers are 10px dots without numbers; the route line is ink with a white halo plus 320m-spaced chevrons; a report popup is a 24px paper card with a 44px close target and a 280px measure. A posted road's two ends are the same 5px ring, never start/goal discs: a road is a stretch, a route is a trip. Keyboard placement adds one round 44px paper toggle and, while armed, an ink reticle with a paper halo at the map's exact centre — the point Enter will use.

**Low-zoom summary** — Below zoom 14 a report's own geometry is a 1–2px dash, so the same loaded reports are drawn as one 7–22px circle per ~1.1km cell, filled with the worst level's own colour and sized by `log2(count)`, on an 85% fill with a white 2px ring. It is a reading of the report ramp, not a sixth colour, and it vanishes at zoom 14 where the real lines become legible.

**Android surface (unresolved)** — `composeApp` still runs bare `MaterialTheme {}`: Material 3 defaults, one `RoundedCornerShape(18.dp)` card, map ink `#171717` and a blocking-warning red `#B42318`. Treat this as an unimplemented mapping, not as a second palette: Compose has no token set, so nothing here should be copied from Android into the web system, and no Compose colour should be read as a brand decision until a theme is built from the same branchead values.

## Do's and Don'ts

### Do:
- **Do** build every floating surface as solid paper (`--surface-container-low`) with `1px solid var(--outline)` and step-1 or step-2 elevation.
- **Do** keep interactive targets at ≥44px (48px for map controls on coarse pointers) and text fields at 16px.
- **Do** use the radius ladder exactly: 6 / 10 / 18 / 24, circles for dots and waypoint discs.
- **Do** keep the ember in the brand mark only, and give information its own colour.
- **Do** set Japanese headings with `word-break: auto-phrase` and keep numerals tabular mono.
- **Do** state limits in copy — 未通報または未読込, よける案は反映済みです, an unavailable router falls back to a straight line and says so — and render an expired confirmation as nothing rather than 「0日前」.
- **Do** route one current step through the rail and give each task exactly one exit.

### Don't:
- **Don't** add blur, translucency, `backdrop-filter` or a gradient anywhere; the chrome must stay opaque over a busy map.
- **Don't** introduce a brand accent colour or restyle a difficulty level, reference layer or information marker into the UI palette.
- **Don't** apply pastel Material You surfaces, oversized 28px pills, or blob/FAB shapes; the hairline hierarchy is the point.
- **Don't** add neon data-viz, glow, animated heatmaps or decorative motion; only the thanks overlay animates, and reduced motion quiets even button transitions.
- **Don't** use `--bh-mid` for 10.5–13px metadata on the canvas (≈4.1:1); use `#525252`, and keep hairlines out of the 3:1 boundary role that `--field-border` owns.
- **Don't** reintroduce a top header bar, a second wordmark caption, `opacity: .5` disabled buttons, or two numbering systems on one card.
- **Don't** edit a `--bh-*` value here first: change the canonical branchead `series/tokens.css`, then mirror it, then let `designTokens.test.js` prove the two files agree.
