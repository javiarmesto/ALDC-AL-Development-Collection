---
name: skill-customer-docfx
description: >
  Full workflow for writing the customer guide of a DSC Group Business Central extension: the
  simplified, bilingual (it-IT + en-US) docfx site under guides/customer/ that customers use to
  learn the app through tutorials and that AppSource links as the app's help, where a prospect
  must see clearly what the app solves and what it offers. The guide is derived from the
  internal guide (guides/functional/), never written straight from the code, and a leak check
  keeps internal content out of it. Use this skill whenever the user mentions: customer
  documentation, user guide for customers, AppSource documentation or help URL, the public
  guide, a simplified guide, feature list for prospects, 'guida clienti', 'guida utente per il
  cliente', 'documentazione AppSource'. For the complete guide DSC consultants study, use
  skill-functional-docfx instead.
---

# Customer guide — docfx (bilingual)

> Load `bc-dev:skill-guides-common` first: the three guides and their readers, the layout,
> the docfx base (`docfx-base.json`, `main.css`) and the diagram rules live there.
> Leak check: `${CLAUDE_PLUGIN_ROOT}/tools/docs/check_customer_guide.py`

---

## Overview

Two people read this guide:

- a **prospect** who arrived from AppSource and decides in a few minutes whether the app is for
  them. They read the first page, the feature list and the requirements;
- a **customer's user** who has the app and wants to get a task done. They follow a tutorial.

Neither is a developer or a consultant. The guide is short, positive and exact: it says what
the app does, never how it is built, and never promises what the app does not do.

**The source is the internal guide, not the code.** `guides/functional/` is already verified
against the code; this guide selects from it and rewrites it shorter. If the internal guide
does not exist or does not cover a feature, stop: `bc-dev:skill-functional-docfx` runs first.

```
guides/customer/
├── capture.json        ← same environment as guides/functional/capture.json
├── .guidecheck.json    ← optional: exceptions for the leak check
├── it-IT/              ← Italian site (master)
│   ├── docfx.json
│   ├── toc.yml
│   ├── index.md
│   ├── images/         ← reviewed screenshots, written only by the capture
│   ├── public/         ← main.css, icon
│   └── *.md
└── en-US/              ← same pages, same sections
```

---

## Phase 1 — Read the internal guide

Read every page of `guides/functional/it-IT/`. For
each one, list:

- what the feature lets the user **do**, in one line (it becomes a row of the feature list);
- the tutorial(s) it carries;
- what the user must have or set up before it works (it becomes a requirement or a first step);
- everything that is internal: the *Regole* a user never needs, *Limiti di questa versione*,
  *Diagnostica*, technical-references boxes.

Do not open the AL source to add content. Open it only to check a caption you doubt.

---

## Phase 2 — Decide what passes

| In the internal guide | In the customer guide |
|---|---|
| What a feature is for, what result it gives | **Yes**, shorter, benefit first |
| Tutorial | **Yes**, the main case only; drop second tutorials for rare paths |
| Field and action tables | Only the fields and actions the tutorial does not already explain and a user will touch |
| A rule the user must know to get the result ("only released orders are sent") | **Yes**, as a plain sentence in the tutorial or the FAQ |
| A rule about how the app works inside (retries, batch sizes, queue order) | No |
| Something the customer must have or do (a licence, an external service, a setup step, a permission) | **Yes**, in `requirements.md`, as a requirement |
| A limit of the version that is a defect or an unfinished part | **No**. Do not document the feature as working either: leave the unfinished part out |
| Diagnostics, log pages, error codes, payloads | No. One FAQ answer may say "contact your DSC consultant" |
| Object IDs, AL names, permission set IDs, operation codes | No. Name the thing by its caption |
| "To be confirmed", open questions, notes for colleagues | No |
| Another customer's name, an environment name, a person's name | Never |
| An API key, password, token or secret as an example value | Never: say what to paste; show the form masked (`PROD-xxxx…`) |

**The rule for limits.** A limit that is a requirement stays, as a requirement. A limit that
is a defect leaves, together with any sentence that would let the reader believe the
unfinished part works. When leaving it out would make a tutorial wrong, the tutorial stops
before that step. If a whole feature is unusable in this version, it is not in the feature
list: say so in your report, so the developer decides.

---

## Phase 3 — Site map and toc.yml

```
1. index.md             what the app solves, for whom, the app in one diagram
2. features.md          the feature list
3. requirements.md      what you need before you start
4. getting-started.md   first setup, as one tutorial
5. [task].md            one page per main task, each a tutorial
6. faq.md               short
7. whats-new.md         what changed for the user, per version
```

```yaml
- name: Panoramica            # Overview
  href: index.md
- name: Funzionalità          # Features
  href: features.md
- name: Requisiti             # Requirements
  href: requirements.md
- name: Primi passi           # Getting started
  href: getting-started.md
- name: Come fare             # How to
  items:
    - name: [Registrare un reso]
      href: [register-return].md
- name: Domande frequenti     # FAQ
  href: faq.md
- name: Novità                # What's new
  href: whats-new.md
```

Task pages are named after what the user wants to do (`register-return.md`), not after the
app's areas (`returns.md`). File names are kebab-case and the same in both languages. A task
page keeps the file name of the internal page it comes from only when the two cover the same
thing.

---

## Phase 4 — Write the pages

**Italian only.** The customer guide is drafted in Italian and the project manager validates
that draft (`bc-dev:skill-guides-common` § *The process*). Do not create or touch `en-US/`
while drafting.

**English pass, only after the PM validated the Italian** (your caller says `language: en-US`):
translate each validated page into `en-US/`, same file names, same sections. Take every UI
name from `guides/functional/en-US/` when it exists, otherwise from the AL `Caption`; never
free-translate a caption. Nothing left out of the Italian guide may reappear. Then run the
leak check and `python "${CLAUDE_PLUGIN_ROOT}/tools/docs/check_guide_parity.py" guides/customer`.

### Writing standard

- Short. A page a user reads in two minutes; a tutorial they finish in ten.
- Start from the problem the user has, then what the app does about it.
- Present tense, active voice, "you" (`tu` in Italian, as the internal tutorials do).
- Captions in **bold**, example values in `code`, exactly as in the internal guide.
- No version numbers in the text except in `whats-new.md` and the info table.
- No "in this version", "currently", "not yet", "will be": the guide describes what is there.
- No internal words: queue internals, batch, retry, payload, log entry, object, table.
- Every page except `index.md` has the parent link on the line under its title
  (`skill-guides-common` § *Links: there is always a way back*).

### index.md

```markdown
# [App Name]

[Una frase: quale problema risolve, per chi.]

## Cosa puoi fare

- **[Risultato 1]** — [una riga, dal punto di vista dell'utente]
- **[Risultato 2]** — [...]

## Come funziona

[Tre righe, poi al massimo uno schema semplice: la app in cinque o sei riquadri.]

## Da dove partire

- Vuoi capire se fa per te → [Funzionalità](features.md) e [Requisiti](requirements.md)
- L'hai appena installata → [Primi passi](getting-started.md)

## Informazioni

| | |
|---|---|
| Publisher | DSC Group Srl |
| Versione | [da app.json] |
| Compatibilità | [da app.json] |
| Lingue | [dalle lingue dell'app] |
```

### features.md

One table per area. Every row is something the user can do today.

```markdown
# Funzionalità

## [Area, con il nome che usa l'utente]

| Funzionalità | Cosa ti permette di fare |
|---|---|
| **[Nome]** | [Risultato, in una riga.] |
```

### requirements.md

Licences, external accounts and services, Business Central version, permissions to assign,
anything that must exist before the first step. Each requirement says what it is, why it is
needed and where to get it. This is where a limit that is a requirement goes.

### getting-started.md and task pages

One tutorial per page, in the internal guide's own format, so bc-academy and bc-tutorial-kit
read it the same way:

```markdown
# [Cosa vuoi fare — verbo all'infinito]

[Due righe: quando ti serve, cosa ottieni.]

## Prima di iniziare

- [Cosa deve essere già pronto, con il link alla pagina che lo spiega.]

## Tutorial: come [verbo all'infinito + oggetto]

**Scenario:** [...]

**Dati dell'esempio:** [...]

1. Apri **Cerca (Alt+Q)**, digita `[caption della pagina]` e scegli il risultato.
2. [...]

**Risultato atteso:** [...]

**Come verificare:** [...]

## Buono a sapersi

- [Le poche regole che l'utente deve conoscere per ottenere il risultato.]
```

Take the tutorial from the internal page and shorten it; never invent steps. The "Se qualcosa
va storto" table keeps only the messages a user can fix alone. English headings:
`## Before you start`, `## Tutorial: how to …`, `## Good to know`.

### faq.md

Ten questions at most, the ones a new user asks. No troubleshooting trees.

### whats-new.md

Per version: what the user can do now that they could not do before. Not the changelog of the
internal guide: no fixes, no refactorings, no internal names.

### Diagrams

At most one, on `index.md`, following `skill-guides-common/references/diagrams.md`.

---

## Phase 5 — docfx.json, icon and CSS

As `bc-dev:skill-guides-common` § *docfx: one base for every site*, into
`guides/customer/<lang>/`. `_appTitle`: `[App Name] — Guida utente` / `[App Name] — User guide`.
Use the same palette as the internal guide.

---

## Phase 6 — Screenshots

The customer guide uses the **same recordings** as the internal guide and its own markers:
copy the marker from the internal tutorial step when the step survives. Copy
`guides/functional/capture.json` to `guides/customer/capture.json` if it is not there.

The kit takes the folder as its argument (commands and marker syntax:
`bc-dev:skill-functional-docfx` Phase 7):

```bash
npx -y github:DSC-Group-Srl/bc-tutorial-kit#v0.3.0 validate guides/customer --json
npx -y github:DSC-Group-Srl/bc-tutorial-kit#v0.3.0 capture  guides/customer --lang it-IT
```

The kit's pending area is one per repo: finish the review of the internal guide's screenshots
before you capture the customer guide's. The same rules hold: an agent never writes an image
line, never sets `reviewed=true`.

A Global app's customer guide is public: capture it on the product sandbox with the demo
company only. Nothing personal and no customer data may be on a screenshot.

---

## Phase 7 — Leak check (required)

```bash
python "${CLAUDE_PLUGIN_ROOT}/tools/docs/check_customer_guide.py" guides/customer --app-json app/app.json
```

It reads every page of both languages and fails on: values that look like a secret (an API
key or token written out, even an invented one), version-limit phrases, "to be confirmed"
phrases, numbers inside the app's ID ranges, AL keywords and the names of the app's own
objects, technical-references boxes, links into `../functional/` or `../developer/`, and
capture markers still `reviewed=false` (a warning until release, an error with `--release`).

Fix the page, not the check. An exception is allowed only when the finding is a false
positive (a caption that happens to contain the word "table"): add it to
`guides/customer/.guidecheck.json` with the reason.

```json
{
  "allow": [
    { "file": "it-IT/features.md", "text": "tabella", "reason": "caption del campo" }
  ],
  "forbid": ["TestSetup2"]
}
```

`forbid` adds words that must never appear in this app's customer guide: environment names,
customer names, internal project codes.

The guide is not done until the check prints `0 errors`.

---

## Phase 8 — Build and preview

```powershell
docfx build "C:\<repo>\guides\customer\it-IT\docfx.json"
docfx serve "C:\<repo>\guides\customer\it-IT\_site" -p 8083
docfx build "C:\<repo>\guides\customer\en-US\docfx.json"
docfx serve "C:\<repo>\guides\customer\en-US\_site" -p 8084
```

---

## Publishing and AppSource

Where the site is hosted is the user's decision; this skill does not publish. Once it has a
public URL, that URL is the app's help:

- `app.json` `help` → the customer guide's home, **two path levels at most** after the domain
  (AppSourceCop AS0051/AS0052 family; a placeholder URL is rejected);
- `app.json` `contextSensitiveHelpUrl` → the same site's base URL.

Tell the user when those two values are still empty. Do not edit `app.json` yourself.

---

## Keeping it in step

The customer guide follows the internal guide. When an internal page changes:

| Change in the internal guide | Customer guide |
|---|---|
| A tutorial step, value or message | Update the same step |
| A new feature | New row in `features.md`; a task page if it is a main task; a line in `whats-new.md` |
| A limit removed (the code now does it) | Add what was left out because of it |
| A new limit, a diagnostic note, a rule about internals | Nothing |

---

## Self-review checklist

- [ ] Every sentence comes from the internal guide; nothing was added from the code or invented
- [ ] Every page except `index.md` has the parent link under its title; `main.js` and `dsc-nav.js` are in `public/`; `_lang` is set
- [ ] `index.md` says what the app solves in its first sentence
- [ ] `features.md` lists only what works in this version
- [ ] `requirements.md` carries every limit that is a requirement
- [ ] Every task page has one tutorial in the standard format, starting from **Cerca (Alt+Q)**
- [ ] Captions match the internal guide (and so the BC UI) in both languages
- [ ] Italian pass: `en-US/` was not created or touched. English pass: the parity check prints `0 differences`
- [ ] The leak check prints `0 errors`
- [ ] `docfx build` gives 0 errors and 0 warnings for the language written
- [ ] The report names what was left out because of a limit, and whether `help` and
  `contextSensitiveHelpUrl` in `app.json` are still empty
