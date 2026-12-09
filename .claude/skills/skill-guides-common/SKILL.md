---
name: skill-guides-common
description: >
  The shared rules of everything written under a Business Central repo's guides/ folder: the
  three guides and who reads each (internal guide for DSC consultants, customer guide for
  customers and AppSource, partner guide for partners who extend the app), the folder layout,
  the language rules, how to tell a Global app from a PTE, the docfx base configuration and
  brand CSS, and the rules for flow diagrams (Mermaid). Load it first, before
  skill-functional-docfx, skill-customer-docfx, skill-aldoc or skill-developer-docfx, and
  whenever the user asks which guide a piece of content belongs to, who a guide is for, where
  a page goes under guides/, or how to draw a flow diagram in a guide.
---

# Guides — shared rules

> docfx base configuration: `references/docfx-base.json`
> Brand CSS (one copy for every site): `references/main.css`
> Site script, the way back (one copy for every site): `references/main.js`, `references/dsc-nav.js`
> Flow diagrams: `references/diagrams.md`

Every app has up to **three guides**. Each has one reader, one purpose and its own rules. Never
mix them: content written for one reader does not go in another guide "because it is useful".

## The three guides

| | Internal guide | Customer guide | Partner guide |
|---|---|---|---|
| Reader | DSC consultants who study and implement the product | Customers who use the app, and prospects who read about it from AppSource | Developers of another Microsoft partner who extend the app |
| Folder | `guides/functional/{it-IT,en-US}/` | `guides/customer/{it-IT,en-US}/` | `guides/developer/{it-IT,en-US}/` |
| Purpose | Learn every part of the app and the logic rules behind each function | See what the app solves, what it offers and how to use it | Extend the app without reading its source |
| Source | The code, the XLF, the spec | **Only** the internal guide's pages | The code (`///` comments) and hand-written articles |
| Content | Every area of the app, rules, edge cases, limits of the version, diagnostics, tutorials with screenshots, flow diagrams | What it solves, feature list, requirements, first steps, one tutorial per task, short FAQ | Overview, logic flows with diagrams, event catalogue, public procedures and interfaces, extension scenarios, generated reference |
| Never | AL names in running text (allowed only in a "Riferimenti tecnici" / "Technical references" box) | Version limits, object IDs, AL names, diagnostics, "to be confirmed" notes, other customers' names | Anything another extension cannot reach, internal process notes |
| Skill | `bc-dev:skill-functional-docfx` | `bc-dev:skill-customer-docfx` | Global: `bc-dev:skill-aldoc` · PTE: `bc-dev:skill-developer-docfx` |
| Required | Always | Global app: always. PTE: only when asked (a PTE customer gets the Word manual) | Always. Global: the partner guide. PTE: the internals of the customer's implementation |

The folder name `functional` stays for the internal guide: bc-academy, Code Reader and
bc-tutorial-kit read it. Do not rename it.

### Where a piece of content goes

| Content | Internal | Customer | Partner |
|---|---|---|---|
| "In this version the field has no effect" | yes, under *Limiti di questa versione* | no | no |
| "The integration needs a service account on the external system" (something the customer must have) | yes | yes, as a **requirement** | yes, if it affects an extension |
| Job queue entry to create, with its object ID | yes, in a technical-references box | the step, without the ID | no |
| "Check the log page, operation X" | yes, under *Diagnostica* | no | no |
| What a field means for the business | yes | yes, shorter | no |
| When an event is raised and what a subscriber can change | no | no | yes |

A limit that is something the customer must have or do stays in the customer guide, written
as a requirement. A limit that is a defect or a detail of how the app works stays in the
internal guide only.

## Layout

```
guides/                     ← repo root, sibling of app/; never inside app/
├── functional/             internal guide
│   ├── capture.json
│   ├── it-IT/              docfx.json, toc.yml, *.md, images/, public/
│   └── en-US/
├── customer/               customer guide (same shape as functional/)
│   ├── capture.json
│   ├── .guidecheck.json    optional: exceptions for the leak check
│   ├── it-IT/
│   └── en-US/
├── developer/              partner guide (Global) or internals (PTE)
│   ├── it-IT/              the hand-written articles, in Italian
│   └── en-US/              the same articles in English + the generated reference
├── guides-status.json      where each guide is in the process below
└── word/                   Word manuals, tutorials and release notes of the app (skill-functional-docx)
```

`word/` holds only documents that describe the app to its users: `Manuals/`, `Tutorials/`
and `Release Notes/`.
Analyses (DAF), estimates, offers and meeting documents with the customer belong to a project,
not to the app: they go in the requirement folder (`app/requirements/in-progress/<req>/`),
never under `guides/`.

Every site is self-contained: its own `docfx.json` and its own copy of the CSS. No site reads
a template folder from another site.

## The process: four steps, every time

A guide is never written in two languages before the project manager (PM) has validated it in
one. Every request to generate or refresh the guides follows these four steps, in this order.
The `al-documentation-conductor` agent runs them; nothing skips one.

| Step | What happens | Output | Gate |
|---|---|---|---|
| 1. Pre-analysis | Read the app: areas, workflows, setup, what another extension can reach, limits of the version, what guides already exist | A feature inventory | — |
| 2. Content proposal | For each of the three guides: the pages, what each covers, its tutorials and diagrams, and what the customer guide leaves out | `<app>-content-proposal.md` | **PM approves the contents** |
| 3. Draft in Italian | The three guides are written **in Italian only**, built and previewed | `guides/*/it-IT/`, state `draft` | **PM validates the drafts** |
| 4. Final in Italian and English | Corrections from the PM go into the Italian pages; then each guide is translated into English and the generated reference is built | `guides/*/en-US/`, state `final` | — |

Rules of the process:

- **No English before validation.** Until the PM has validated a guide's Italian draft, nobody
  writes or updates its `en-US/` folder. This holds for the partner guide too: its articles
  are drafted in Italian.
- **The PM validates, not the agent.** An agent never marks a guide validated on its own and
  never treats a build without errors as validation.
- **Corrections are made in Italian**, then translated. English is never corrected on its own.
- **During development** (al-conductor's docs work package) only the Italian pages are
  updated; the guide goes back to state `draft` and its English stays as it was until the PM
  validates and step 4 runs.
- A refresh of existing guides follows the same four steps on what changed: the proposal lists
  the pages to add or change, the draft is those pages in Italian.

### guides-status.json

One file at `guides/guides-status.json` records where each guide is. The conductor reads it in
step 1 and writes it at each gate.

```json
{
  "functional": { "state": "draft",  "validated": null,         "by": null },
  "customer":   { "state": "final",  "validated": "2026-12-07", "by": "PM name" },
  "developer":  { "state": "validated", "validated": "2026-12-07", "by": "PM name" }
}
```

| `state` | Meaning | `en-US/` |
|---|---|---|
| `proposed` | contents approved, nothing written yet | untouched |
| `draft` | Italian written or changed, waiting for the PM | untouched (may be behind) |
| `validated` | the PM approved the Italian; translation pending | to be written |
| `final` | Italian and English aligned | aligned |

## Languages

- **Italian is the master** of all three guides and the only language of a draft.
- English is a translation of validated Italian pages: same pages, same sections, same level
  of detail, same diagrams (labels translated), same capture markers.
  `python "${CLAUDE_PLUGIN_ROOT}/tools/docs/check_guide_parity.py" guides/<guide>` checks it.
- **Partner guide / PTE internals:** `developer/it-IT/` holds the hand-written articles in
  Italian; `developer/en-US/` holds the same articles in English plus the reference generated
  from the code, which exists in English only. The Italian site links to the English reference.
  AL names, signatures and code examples are never translated.
- Field, action and page names are the captions the user sees, in the page's language: it-IT
  captions from the it-IT XLF, en-US captions from the AL `Caption`. Never free-translate one.

## App type: one method

1. Read `type` in `.github/AL-Go-Settings.json`: `AppSource App` → **Global**; `PTE` → **PTE**.
2. No such file or no `type` → read `idRanges[].from` in `app.json`: ≥ 18,000,000 → **Global**;
   50,000–99,999 → **PTE**.
3. The two disagree, or neither answers → ask the user. Never guess.

Every documentation agent and skill uses this method, so they always agree.

## docfx: one base for every site

**Internal and customer guide.** Copy `references/docfx-base.json` to `<site>/docfx.json` and fill the four values in
`globalMetadata` plus `_lang` (`it` for an Italian site, `en` for an English one). Copy
`references/main.css`, `references/main.js` and `references/dsc-nav.js` to `<site>/public/`,
and the app icon to `<site>/public/`. The base uses docfx's built-in `default` + `modern` templates; `public/` is a
resource folder, and its `main.css` replaces the template's empty one. Nothing else is needed.

**Partner guide and PTE internals.** `guides/developer/it-IT/` (articles only) uses the same
base as the two functional guides. `guides/developer/en-US/` keeps the `docfx.json` and the
`template/ContentTemplate/` folder that `aldoc init` creates (or that `skill-developer-docfx`
scaffolds); the same `main.css` and `dsc-nav.js` go in `template/ContentTemplate/public/`.
`aldoc init` writes its own `main.js` there: do not replace it, add `import './dsc-nav.js'` as
its second line. Set `_lang` in its `docfx.json` too.

| Site | `_appTitle` (it-IT / en-US) | Preview port |
|---|---|---|
| Internal | `[App] — Guida interna` / `[App] — Internal guide` | 8081 / 8082 |
| Customer | `[App] — Guida utente` / `[App] — User guide` | 8083 / 8084 |
| Partner | `[App] — Guida per i partner` / `[App] — Partner guide` | 9089 / 9090 |
| Internals (PTE) | `[App] — Dettagli interni` / `[App] — Developer internals` | 9092 / 9091 |

Adapt the colour variables in `:root` and `[data-bs-theme="dark"]` of `main.css` to the app's
palette. Find the icon in `app/Source/Media/` (or the `logo` path in `app.json`); if there is
none, ask the user.

**The header.** `main.css` shows the logo as a centred 36 px square with rounded corners and
keeps a gap between it and the app name. An icon saved with a margin above and below loses the
margin instead of showing it as a band. This works when the subject is in the middle of the
image; if it is not, ask the user for a square icon. Never edit the header's HTML and never
write per-site CSS for the logo: fix `main.css` in this skill, so every guide gets it.

```powershell
docfx build "<repo>\guides\<site-folder>\docfx.json"
docfx serve "<repo>\guides\<site-folder>\_site" -p <port>
```

`_site/` is generated on every build and never committed.

## Links: there is always a way back

A reader who follows a link must always find an explicit link to return. Two mechanisms, both
required on every site of every guide:

1. **The parent link, in the page.** Every page except the home page has, on the line under
   its `#` title, a link to the page above it:

   ```markdown
   # Configurazione

   [← Introduzione](index.md)
   ```

   - The page above is the landing page of its `toc.yml` group; a page with no group, or whose
     group has no landing page, points to the home page (`index.md`).
   - The link text is `←` and the **title of that page as `toc.yml` names it**, in the page's
     language. Not "Indietro", not "Home".
   - A page in a sub-folder uses the right relative path (`[← Panoramica](../index.md)`).
   - The home page has none.
2. **The way back, from the site script.** `dsc-nav.js` adds a **← Torna indietro / ← Back**
   link at the top of the article whenever the reader arrived from another page of the site or
   jumped to a section of the same page; it returns to the exact point they left. It needs
   `main.js`, `dsc-nav.js` and `_lang` as described under *docfx*. Nothing to write in the
   pages for it.

Rules for the links you write:

- A link to a section of another page (`page.md#anchor`) is fine: the way back covers it. Do
  not add hand-written "torna su" or "torna a …" lines inside or at the end of sections.
- A page must be reachable from `toc.yml`: never link to a page that is not in it.
- Link text says where the link goes (`[Configurazione](setup.md)`), never "qui" or "clicca".
- After writing or moving pages, check every link and anchor in the built HTML.

## Secrets are never written, not even as examples

An API key, password, token, client secret, webhook secret or connection string never appears
in a guide: not a real one, and not a realistic invented one either. A value that looks real
gets copied, pasted into the wrong place and reported by secret scanners.

- In a tutorial step write what to do, not a value: "incolla la tua chiave API", "paste your
  API key".
- When the reader needs to recognise the **form** of the value, show it masked, with `x` for
  every secret character and only the non-secret part in clear:
  `PROD-xxxxxxxxxxxxxxxxxxxxxxxxxxxx`.
- The same holds for screenshots: a field that holds a secret goes in `mask` of `capture.json`.
- Example data that is not secret (customer numbers, item codes, a price list code) stays
  concrete, as the tutorial rules require.

The leak check of the customer guide fails on a value that looks like a secret.

## Flow diagrams

Read `references/diagrams.md` before drawing one. In short: Mermaid in a ` ```mermaid ` block,
which the `modern` template renders; never an image of a diagram.

## Screenshots

Only bc-tutorial-kit writes screenshots, for both functional guides, from the Page Scripting
recordings in `app-pagescripting/`. The mechanics are in `bc-dev:skill-functional-docfx`
Phase 7. The kit takes the guide folder as its argument, so it works on `guides/customer` the
same way; that folder needs its own `capture.json`. Its pending area is shared by the whole
repo: capture and review **one guide at a time**.
