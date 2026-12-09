---
name: functional-doc-docfx
description: >
  Full workflow for writing the internal functional guide of a DSC Group Business Central
  extension: the guide DSC consultants study to learn the product and the logic rules behind
  every function, published as a bilingual (it-IT + en-US) docfx site under guides/functional/.
  Covers every area of the app with rules, edge cases, limits of the version, diagnostics, flow
  diagrams and tutorials with screenshots. Use this skill whenever the user mentions: writing
  functional docs, the internal guide, the consultants' guide, documenting how a feature works,
  docfx functional site, writing a feature page, setup documentation, workflow documentation.
  Also trigger when the user asks how to structure the toc.yml, what pages to write, how to
  document a setup table, or how to build and preview the functional site. Also covers tutorial
  screenshots: capture markers, Page Scripting recordings, bc-tutorial-kit capture and review
  ('aggiorna il tutorial', 'screenshot del tutorial', 'cattura le schermate'). For the simplified
  guide customers and AppSource prospects read, use skill-customer-docfx instead.
---

# Internal functional guide — docfx (bilingual)

> Load `bc-dev:skill-guides-common` first: the three guides and their readers, the layout,
> the docfx base (`docfx-base.json`, `main.css`) and the diagram rules live there.

---

## Overview

This is the **internal guide**: the one DSC consultants read to study the product before they
implement or support it. It is complete and frank: every area of the app, the logic rules
behind each function, the edge cases, what the current version does not do, and how to
diagnose a problem. It is **not** the guide customers read: that one is derived from this
guide by `bc-dev:skill-customer-docfx`, so what is written here must be true and verified
against the code.

It is written entirely in Markdown — no aldoc, no XML comments. All content is authored by
reading the AL source and mapping every user-facing workflow into the language of a functional
consultant.

Every app gets **two parallel sites**, built independently:

```
guides/functional/
├── capture.json    ← where screenshots are captured (Phase 7); one per repo
├── it-IT/          ← Italian site (primary)
│   ├── docfx.json
│   ├── toc.yml
│   ├── index.md
│   ├── images/     ← reviewed screenshots, written only by the capture (Phase 7)
│   ├── public/     ← main.css, icon
│   └── *.md        ← one .md per workflow + standard pages
└── en-US/          ← English site (same structure)
    ├── docfx.json
    ├── toc.yml
    ├── index.md
    ├── images/
    ├── public/
    └── *.md
```

**Italian first, alone.** The guide is drafted in Italian only and the project manager
validates that draft (`bc-dev:skill-guides-common` § *The process*). The English site is
written **only after that validation**, as a translation of the validated Italian pages: same
pages, same sections, same level of detail. Your caller tells you which of the two you are
doing: `language: it-IT` (write or update the Italian pages; do not create or touch `en-US/`)
or `language: en-US` (translate; do not change the Italian pages).

Each site is self-contained: its `docfx.json` is a copy of the shared base and its `public/`
folder holds its own `main.css` and icon. It does not depend on the developer site.

---

## Phase 1 — Source analysis

Before writing a single word of documentation, read the AL source.

### What to read

1. **Page objects** (`page`, `pageextension`) — these define the UI the user actually sees.
   Map every action, field group, and FastTab that is visible (i.e. not hidden by `Visible = false`).
2. **Setup table(s)** — identify every field that appears on a setup page. Document those fields only.
   Do not document internal/technical fields that are never exposed in the UI.
3. **Codeunits with public procedures** — identify user-triggered operations (posting, sending,
   generating, transferring). Each one likely maps to a workflow page.
4. **Enums** — understand the values a user can select in dropdowns and what each means in
   business terms.
5. **Reports** — each report is typically a standalone workflow page.
6. **app.json** — read for: `name`, `publisher`, `version`, `description`, object ID range.

### What to extract

For each page object, extract:
- Page type (Card, List, Document, etc.) and what BC table it covers
- All user-visible fields and their captions
- All actions and what they trigger
- Any conditional visibility or editability rules that matter to the user

For each workflow (and for the setup), also extract what its tutorial needs (Phase 3):
- How the user reaches the starting page — the page caption to type in **Cerca (Alt+Q)**, or the
  page and action that opens it
- The fields the user must fill in, in the order the page presents them, and which are mandatory
  (`ShowMandatory`, `TestField`, validation code)
- The action that completes the operation and what it produces (a posted document, a ledger entry,
  a status change, a file)
- The user-facing texts it can show: `Message`, `Confirm` and `Error` labels along the path

And what the consultant needs beyond the tutorial:
- The **logic rules**: every condition that decides whether something happens (eligibility
  checks, `if` branches on setup fields, filters on the records processed, limits and retries)
- The **flow**: the order of the steps the code runs, and where it branches (it becomes the
  page's diagram)
- The **limits of this version**: a field that has no effect, an option that is not handled, a
  status that never changes, a case the code skips
- The **traces** a consultant can check when something goes wrong: log pages, status fields,
  queue entries, error texts

If anything is ambiguous from the AL alone (business meaning of a field, when an action should
be used), ask the user before proceeding. Do not invent business context.

### Output of this phase

A mental (or written) inventory:

```
[ ] Setup page(s) + their fields
[ ] Core workflows (one per user-triggered operation)
[ ] Supporting list/card pages the user navigates to
[ ] Reports
[ ] Any integration points visible to the user (e.g. FactBoxes, related pages)
[ ] For each workflow: rules, flow, limits of this version, traces for diagnostics
```

This inventory becomes the site map in Phase 2.

---

## Phase 2 — Site map and toc.yml

### Standard section layout

Every functional site follows this structure. Add or remove sections only if the app genuinely
requires it — do not add sections just to fill space.

```
1. Introduzione / Introduction
   └── index.md  (landing page — also serves as intro)

2. Configurazione / Setup
   └── setup.md  (one page covering all setup tables and their fields)

3. Funzionalità / Features
   └── [one .md per user-facing workflow]
   └── [one .md per report, if any]

4. FAQ
   └── faq.md

5. Changelog
   └── changelog.md  (placeholder — humans fill in)
```

### toc.yml template (Italian)

```yaml
- name: Introduzione
  href: index.md
- name: Configurazione
  href: setup.md
- name: Funzionalità
  items:
    - name: [Nome workflow 1]
      href: [workflow-1].md
    - name: [Nome workflow 2]
      href: [workflow-2].md
- name: FAQ
  href: faq.md
- name: Changelog
  href: changelog.md
```

### toc.yml template (English)

```yaml
- name: Introduction
  href: index.md
- name: Setup
  href: setup.md
- name: Features
  items:
    - name: [Workflow name 1]
      href: [workflow-1].md
    - name: [Workflow name 2]
      href: [workflow-2].md
- name: FAQ
  href: faq.md
- name: Changelog
  href: changelog.md
```

Workflow page filenames use lowercase kebab-case, language-neutral (same filename in both sites):
`post-document.md`, `generate-report.md`, `transfer-stock.md`, etc.

---

## Phase 3 — Write all Markdown content

Write the Italian site. The English site is a separate, later pass (see *English pass* below),
never part of the same one.

### Writing standard

Audience: **DSC functional consultants**. They know Business Central well and are not
developers. They need to understand this extension well enough to configure it, explain it to
a customer and find out why something did not happen.

Rules:
- Say what the code does, including what it does not do. Never soften or omit a limit: this
  guide is where it is recorded.
- The language of a functional consultant. No AL terms and no object names in running text.
- Field names as they appear in the BC UI (Caption), wrapped in **bold**.
- Action names as they appear in the BC UI, wrapped in **bold**.
- A technical identifier the consultant really needs (the object ID to put in a job queue
  entry, a permission set name, an operation code to filter a log) goes in a
  `> **Riferimenti tecnici:**` / `> **Technical references:**` box, never in the sentence.
- State a rule as a rule: condition, then outcome ("Se il contatto non ha email, non viene
  accodato"). One rule per bullet.
- Step-by-step procedures use numbered lists.
- Every workflow page and `setup.md` teach by example: each one carries a **tutorial** section
  (see the templates below) that walks one concrete, realistic case from the starting page to a
  verified result. A tutorial is not a generic list of steps — it names the page to open, the
  values to type, the action to choose, what the user sees at the end and where to check it.
- Notes and warnings use blockquotes: `> **Nota:** ...` / `> **Note:** ...`
- Each page must be self-contained — a user landing on it directly must understand the context.
- Every page except `index.md` has the parent link on the line under its title
  (`skill-guides-common` § *Links: there is always a way back*).

### Page templates

#### index.md (landing page)

```markdown
# [App Name] — Guida interna

[App Name] è un'estensione per Microsoft Dynamics 365 Business Central sviluppata da DSC Group Srl
che [breve descrizione funzionale in linguaggio utente — cosa fa, quale problema risolve].

---

## Funzionalità principali

- [Funzionalità 1]
- [Funzionalità 2]
- ...

---

## Informazioni

| Proprietà | Valore |
|---|---|
| Publisher | DSC Group Srl |
| Versione | [da app.json] |
| Compatibilità BC | [da app.json application version] |
```

#### setup.md

```markdown
# Configurazione

Prima di utilizzare [App Name], è necessario completare la configurazione iniziale.

## [Nome della pagina di setup in BC]

Aprire [percorso BC per raggiungere la pagina, es. "Cerca → Impostazioni Dyna ARX"].

| Campo | Descrizione |
|---|---|
| **[Caption campo 1]** | [Cosa imposta questo campo. Valori possibili se enum.] |
| **[Caption campo 2]** | [Idem.] |

> **Nota:** [Eventuali avvertenze su campi obbligatori o dipendenze tra campi.]

## Tutorial: come configurare [App Name] per la prima volta

**Scenario:** [Situazione concreta, es. "L'azienda inizia a usare [App Name] e deve impostare
i parametri minimi per [primo workflow]".]

1. Apri **Cerca (Alt+Q)**, digita `[caption della pagina di setup]` e scegli il risultato.
2. Nel campo **[Caption]**, inserisci `[valore d'esempio]`. [Perché, se non ovvio.]
3. [...]

**Risultato atteso:** [Cosa è ora possibile fare, es. "il documento può essere inviato".]

**Come verificare:** [Dove controllare che la configurazione funzioni, es. "apri un ordine e
verifica che l'azione **[Azione]** sia disponibile".]
```

Document every user-visible field from the setup page object. For enum fields, list the
available values and what each one does in plain language.

The setup tutorial covers only the **minimum** configuration needed to run the first workflow,
in the order the user must do it — including any page outside setup that must be filled first
(e.g. number series). With more than one setup page, one tutorial walks them in sequence.

#### Workflow page ([workflow-name].md)

````markdown
# [Nome del workflow — come appare all'utente]

[Paragrafo introduttivo: cosa fa questo workflow, quando si usa, quale risultato produce.]

## Come funziona

[Due o tre frasi sul percorso, poi lo schema di flusso (regole in
`skill-guides-common/references/diagrams.md`).]

```mermaid
flowchart TD
    A["Primo passo"] --> B{"Condizione?"}
    B -- Sì --> C["Esito"]
    B -- No --> D["Esito alternativo"]
```

## Regole

- [Una regola per punto: condizione, poi esito. Comprende i casi limite.]

## Prerequisiti

- [Cosa deve essere configurato o presente prima di eseguire questo workflow.]

## Tutorial: come [verbo all'infinito + oggetto, es. "registrare un trasferimento parziale"]

**Scenario:** [Situazione concreta e realistica in cui l'utente si trova, in una o due frasi.]

**Dati dell'esempio:** [I valori usati nei passi, es. articolo `1896-S`, ubicazione `BLU`,
quantità `5`.]

1. Apri **Cerca (Alt+Q)**, digita `[caption della pagina]` e scegli il risultato.
2. Scegli l'azione **[Azione]**.
3. Nel campo **[Caption]**, inserisci `[valore dell'esempio]`. [Perché, se non ovvio.]
4. [...]
5. Scegli **[Azione conclusiva]**. [Se compare una richiesta di conferma, riportane il testo
   e cosa rispondere.]

**Risultato atteso:** [Cosa vede l'utente alla fine: messaggio di conferma, documento creato,
stato cambiato.]

**Come verificare:** [Dove controllare che l'operazione sia andata a buon fine — pagina,
movimento, campo da guardare.]

**Se qualcosa va storto:**

| Messaggio | Cosa fare |
|---|---|
| "[Testo del messaggio mostrato all'utente]" | [Come correggere e riprovare.] |

## Campi

| Campo | Descrizione |
|---|---|
| **[Caption]** | [Significato funzionale per l'utente.] |

## Azioni disponibili

| Azione | Descrizione |
|---|---|
| **[Nome azione]** | [Cosa fa, quando usarla.] |

> **Nota:** [Comportamenti particolari, vincoli, o avvertenze.]

## Limiti di questa versione

- [Cosa la versione attuale non fa o fa solo in parte, e cosa comporta per l'utente.]

## Diagnostica

| Sintomo | Dove guardare | Cosa fare |
|---|---|---|
| [Cosa nota l'utente] | [Pagina, campo, filtro] | [Come correggere] |

> **Riferimenti tecnici:** [Solo gli identificativi che servono al consulente.]
````

Section rules:
- **Come funziona** — required when the process has more than three steps or a decision; the
  diagram follows `diagrams.md`. A simple page (a list, a role centre) has no diagram.
- **Regole** — required on every workflow page. Read them from the code, never from the spec.
- **Limiti di questa versione** — one place per page for everything the version does not do,
  instead of notes scattered in the text. When the code fixes a limit, delete its line in both
  languages. No limits → no section.
- **Diagnostica** — what a consultant checks when the workflow did not do what was expected.
- English site: `## How it works`, `## Rules`, `## Limits of this version`, `## Diagnostics`
  (columns *Symptom* / *Where to look* / *What to do*), `> **Technical references:**`.

`skill-customer-docfx` drops *Regole* (beyond what the user must know), *Limiti di questa
versione*, *Diagnostica* and the technical-references boxes when it derives the customer
guide. Keeping that content inside those sections is what makes the derivation safe.

Omit any section that is genuinely empty (e.g. no actions on a read-only list page).
Do not add empty placeholder sections. The tutorial is the exception: every workflow page has one.

Tutorial rules:
- **Title** — always `Tutorial: come …` / `Tutorial: how to …` followed by the operation as a verb,
  so the `toc.yml` and search read as a list of things the user can learn to do.
- **One case, start to finish** — pick the most common real case, not the general one. If the
  workflow has genuinely different paths (e.g. full vs. partial transfer, with vs. without
  approval), add a second `## Tutorial: come …` section rather than branching inside the steps.
- **Concrete values** — every step that fills a field gives the example value in `code`. For
  standard BC records (customers, items, locations) use the CRONUS demo company's data; for this
  app's own records invent plausible values; for option/enum fields use a real option caption.
- **No secret values** — an API key, password, token or secret is never an example value, not
  even an invented one: the step says "incolla la tua chiave API" and, if the form matters,
  shows it masked (`PROD-xxxxxxxxxxxxxxxxxxxxxxxxxxxx`). See `skill-guides-common` § *Secrets
  are never written*.
- **Start from search** — step 1 always opens the starting page, even if it seems obvious.
- **Messages from the source** — copy `Confirm` and `Error` texts from their labels, translated
  in the en-US site; derive the "Se qualcosa va storto" rows from the `Error`/`TestField` calls on
  the tutorial's own path only (the general error list stays in `faq.md`). Drop the table when the
  path has no user-facing errors.
- **No overlap** — the tutorial replaces the old bare "Procedura" list; fields and actions it
  doesn't touch stay in the **Campi** / **Azioni disponibili** tables, not in the steps.
- **Screenshots** — where a step needs one, put a **capture marker** on its own line under the
  step (Phase 7), never an image you made up and never a bare `<!-- screenshot: … -->`
  placeholder. The marker names the Page Scripting recording and the step after which the
  screen is right; the capture writes the image line under it once the developer has reviewed
  it. A marker whose recording does not exist yet is fine: the plan or the spec says who
  records it.

English site: `## Tutorial: how to …`, **Scenario:**, **Example data:**, **Expected result:**,
**How to check:**, **If something goes wrong:** (columns *Message* / *What to do*), and
**Search (Alt+Q)** in step 1.

#### faq.md

```markdown
# Domande frequenti

## [Domanda 1?]

[Risposta.]

## [Domanda 2?]

[Risposta.]
```

Derive FAQ entries from: enum fields with non-obvious values, conditional behaviour in workflows,
common error conditions visible in the AL (e.g. Error() calls with user-facing messages),
and any setup dependency that is easy to misconfigure.

#### changelog.md

```markdown
# Changelog

## [Versione corrente — da app.json]

> Questa sezione verrà aggiornata ad ogni rilascio.

| Data | Versione | Descrizione |
|---|---|---|
| — | — | — |
```

---

### English pass (only after the PM validated the Italian)

Translate each validated Italian page into `en-US/` with the same file name. Take every UI
name from the AL `Caption` (the `<source>` of the it-IT XLF maps Italian back to English);
standard Business Central captions use Microsoft's English names. Keep the diagrams' nodes and
arrows, translate their labels. Copy each capture marker with its keys; `pins`, `menu` and
`focus` take the English captions. Then run
`python "${CLAUDE_PLUGIN_ROOT}/tools/docs/check_guide_parity.py" guides/functional` and fix
every mismatch. Do not improve or correct content while translating: a mistake you find in
the Italian page goes in your report.

---

## Phase 4 — docfx.json, icon and CSS

Follow `bc-dev:skill-guides-common` § *docfx: one base for every site*, for the language you
are writing:

- copy its `references/docfx-base.json` to `guides/functional/<lang>/docfx.json` and set
  `_appName`, `_appTitle` (`[App Name] — Guida interna` / `[App Name] — Internal guide`),
  `_appLogoPath` and `_appFavIconPath`;
- set `_lang` (`it` or `en`);
- copy its `references/main.css`, `references/main.js` and `references/dsc-nav.js` to
  `guides/functional/<lang>/public/` and adapt the colour variables of `main.css` to the app's
  palette;
- copy the app icon to `guides/functional/<lang>/public/`. If the icon is not in
  `app/Source/Media/` or at the `logo` path of `app.json`, **ask the user**.

---

## Phase 5 — Diagrams

For every workflow page with a *Come funziona* section, draw the flow from the code you read
in Phase 1, following `skill-guides-common/references/diagrams.md`. Same nodes and arrows in
both languages, labels translated.

---

## Phase 6 — Build and preview

```powershell
# Italian site
docfx build "C:\<repo>\guides\functional\it-IT\docfx.json"
docfx serve "C:\<repo>\guides\functional\it-IT\_site" -p 8081

# English site
docfx build "C:\<repo>\guides\functional\en-US\docfx.json"
docfx serve "C:\<repo>\guides\functional\en-US\_site" -p 8082
```

Use different ports if previewing both simultaneously. Open every page that has a diagram: a
Mermaid syntax error shows on the page, not in the build output.

---

## Phase 7 — Capture screenshots (bc-tutorial-kit)

Tutorial screenshots are not drawn or pasted by hand: **bc-tutorial-kit** replays the app's
Page Scripting recordings in Business Central, shoots the screen after the chosen step, draws
the numbered dots into the PNG and, after the developer's review, puts it in `images/`. All the
mechanics are in the kit; never reimplement them.

```bash
KIT="github:DSC-Group-Srl/bc-tutorial-kit#v0.3.0"     # pinned; bump only when told to
npx -y "$KIT" <command> …                             # the binary is `bc-tutorial`
```

| Command | Use |
|---|---|
| `recording app-pagescripting/<file>.yml` | numbered steps of a recording with their screen captions: pick `after` from here |
| `validate guides/functional [--lang it-IT] --json` | markers, recordings, image links, unreviewed screenshots; errors exit 1 |
| `capture guides/functional --lang it-IT [--page <page>.md] [--id <id>] [--no-interactive]` | replays and shoots into `.bc-tutorial-kit/pending/` (never into `images/`) |
| `review guides/functional --lang it-IT --approve <ids\|all>` / `--reject <ids\|all>` | approved shots move into `images/`, the image line is written, `reviewed=true` |

`capture` drives Microsoft Edge with Playwright; if npx cannot resolve `playwright`, ask the
developer to run `! npm i -g playwright@1.55.1` once. The first run on an environment opens a
sign-in window: tell the developer before launching it. The session is kept in
`~/.bc-tutorial-kit/auth/`, outside the repo. `--no-interactive` (for agents running in the
background) exits with code 3 instead of opening the window.

### Capture markers

One HTML comment on its own line under the step, indented like the step text. docfx ignores
it, so the page reads as plain Markdown until the image arrives:

```markdown
3. Scegli **Crea code processo**.
   <!-- capture: recording=setup-code-processo.yml after=7 pins="Crea code processo" reviewed=false -->
```

| Key | Meaning |
|---|---|
| `recording` | file in `app-pagescripting/` (saved as `.yml`: AL-Go runs `*.yml`) |
| `after` | the recording step after which the screen is right (from `recording`). Two markers may share it, e.g. the action bar, then the same bar with a group menu open |
| `pins` | comma-separated **on-screen captions** to mark with numbered dots, in order. An action pin uses the caption shown on the action bar (read the promoted `actionref` and its `group(...)`), which can differ from the action's own caption |
| `menu` | the action group to open first, when the pinned action sits inside it |
| `focus` | framing: absent = derived from the pins (their field group, the action bar up to the button, the dialog, the list up to the column); `full` = whole screen; or comma-separated captions |
| `id` | image name; default `<page>-NN` in marker order. Set it when steps may be reordered later |
| `reviewed` | always written `false`; only the kit's `review` flips it |

Steps that only open a page need no marker. Never write the image line, `reviewed=true`, crop
rectangles or coordinates yourself: the capture owns them.

### Recordings

A recording is made **by a developer or a consultant** in Business Central (Page Scripting),
never by an agent. Two rules, enforced by `recording`:

- it **starts from the role centre** (first step `navigate`); one started with the page already
  open fails at step 1;
- it is **re-runnable**: it undoes what it changes, or handles the confirmation a second run
  meets (e.g. answers "Sì" to "sovrascriverli con i valori di default?"). The capture replays it
  once in full before shooting and stops if that fails.

A recording that is not there yet is a warning, not an error: write the tutorial and its
markers anyway; the screenshot follows when the file lands in `app-pagescripting/`.

### capture.json

`guides/functional/capture.json`: `environment` (`{type: sandbox, tenant, name}` or
`{type: container, url}`), `company`, optional `profile`, `viewport`, `mask` (captions of fields
to hide). **No credentials**, ever.

- **Global app**: the product sandbox and its demo company (e.g. Dyna B2B v2 →
  `Products-Demo`, CRONUS IT), never a developer's own sandbox. Nothing personal may remain on
  a screenshot.
- **PTE**: the test environment from `.vscode/launch.json`; customer data will appear, so the
  review decides what to mask.
- When the environment is the **shared test environment**, take the test-lane lock around the
  capture (`bc-dev:skill-test-lane` §2: `acquire --wait`, then `release`, always).
- The version published there must be the version being documented: screenshots of an older
  build are wrong.

### Review (human gate)

Show the developer every pending screenshot (the capture prints the absolute paths) and every
warning it printed, then wait for an explicit answer:

- `testo sensibile visibile` → add the field caption to `mask` and capture again;
- `controllo … non trovato` → wrong caption or missing `menu` in the marker; fix and capture again;
- the developer's yes → `review --approve` those ids; a no on one → `review --reject` it (the
  marker stays `reviewed=false`, the page publishes with its text).

Unreviewed screenshots never reach a commit: they stay in `.bc-tutorial-kit/pending/`, which
the kit keeps out of git. Commit `guides/functional/**` and `app-pagescripting/*.yml` on the
current branch, with the change they document.

---

## What gets overwritten

| Path | Overwritten by docfx build? | Safe to edit manually? |
|---|---|---|
| `it-IT\_site\**` | Yes — every build | No |
| `en-US\_site\**` | Yes — every build | No |
| `it-IT\*.md` | Never | Yes |
| `en-US\*.md` | Never | Yes |
| `*/docfx.json` | Never | Yes |
| `*/toc.yml` | Never | Yes |
| `*/public\**` | Never | Yes |
| `*/images\**` | Never | No — written by `bc-tutorial review` (Phase 7) |

All markdown source files are hand-authored and never touched by docfx. Only `_site\` is
generated. The only edits the kit makes to a page are the image line under a marker and its
`reviewed` flag.

---

## Self-review checklist before building

- [ ] Every user-visible field from every setup page is documented in `setup.md`
- [ ] Every user-facing workflow has its own `.md` file and a `toc.yml` entry
- [ ] Every workflow page has: intro paragraph, prerequisites (if any), tutorial, fields table (if relevant), actions table (if relevant)
- [ ] `setup.md` has a first-time configuration tutorial
- [ ] Every tutorial has a scenario, example values in each data-entry step, step 1 opening the page from search, an expected result and a way to check it
- [ ] Tutorial messages (confirmations, errors) match the AL labels, translated in the en-US site
- [ ] Every workflow page has its rules, read from the code; a process with more than three steps or a decision has a flow diagram that renders
- [ ] Every limit of the version is under "Limiti di questa versione" on its page, not scattered in the text
- [ ] No AL object names, field numbers, or technical identifiers in running text: the ones a consultant needs are in a "Riferimenti tecnici" box
- [ ] Field and action names match exactly what appears in the BC UI (Caption values)
- [ ] FAQ entries cover enum fields, conditional behaviour, and common error conditions
- [ ] `changelog.md` placeholder is present
- [ ] Every page except `index.md` has the parent link under its title; `main.js` and `dsc-nav.js` are in `public\`; `_lang` is set
- [ ] Italian pass: `en-US/` was not created or touched
- [ ] English pass: the parity check prints `0 differences`, and no Italian page was changed
- [ ] Icon found and copied to `public\` of the language being written
- [ ] `main.css` copied from `skill-guides-common` and colour variables adapted for this app's palette
- [ ] `docfx.json` copied from the shared base, metadata updated; no path points outside the site's own folder
- [ ] `images\` folder exists
- [ ] Tutorial steps that need a screenshot carry a capture marker (Phase 7), and
  `bc-tutorial validate guides/functional` shows 0 errors

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `docfx serve` shows file browser | `_site` path not specified | `docfx serve "...\it-IT\_site" -p 8081` |
| Logo not showing | Icon not in `public\` or wrong filename in `docfx.json` | Verify `_appLogoPath` matches the actual filename |
| CSS not applied | `main.css` missing from `public\`, or `public/**` missing from `resource` | Check `public\main.css` exists and `docfx.json` matches the shared base |
| Diagram shows as text | Mermaid syntax error, or `modern` missing from `template` | Quote labels with punctuation; check the `template` array is `default`, `modern` |
| Page missing from nav | `.md` file exists but not in `toc.yml` | Add entry to `toc.yml` |
| Build error on missing file | `toc.yml` references a `.md` that does not exist yet | Create the file or remove the `toc.yml` entry |
