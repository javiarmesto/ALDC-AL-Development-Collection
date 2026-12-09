# Flow diagrams in the guides

Diagrams are **Mermaid**, written in the page as a fenced block. docfx's `modern` template
renders it; the source stays readable and diffable. Never commit an image of a diagram, and
never draw one in another tool.

````markdown
```mermaid
flowchart TD
    A[Fattura registrata] --> B{Da inviare?}
    B -- Sì --> C[Riga in Coda invii]
    B -- No --> D[Nessuna azione]
    C --> E[Coda processi invia al servizio esterno]
```
````

## What each guide draws

| Guide | Diagram | When |
|---|---|---|
| Internal | `flowchart` | One per process with more than three steps or with a decision. It goes in the page's `## Come funziona` / `## How it works` section. |
| Internal | `stateDiagram-v2` | A record with a status field the user follows (queue entry, request, document). |
| Partner | `flowchart` | The logic flow of each subsystem, in `articles/flows.md`. |
| Partner | `sequenceDiagram` | Calls to an external service, and the exact point where each event is raised. |
| Partner | `erDiagram` | The data model, in `articles/data-model.md`. |
| Customer | `flowchart` | At most one, simple, on `index.md`: the app in five or six boxes. |
| Internals (PTE) | as the partner guide | Where the flow is not obvious from the text. |

## Rules

- **Read the code first.** Every box and every arrow is something the code does. A branch the
  code does not have is not drawn; a branch it has is not left out.
- **About 15 nodes at most.** A bigger flow is split: one overview diagram, then one per part.
- **Labels in the page's language.** Internal and customer guide: the captions the user sees
  (page, action, status names), never AL names. Partner guide: AL names (codeunit, procedure,
  event), in English.
- **Decisions are questions** with labelled exits (`Sì`/`No`, `Yes`/`No`), not bare diamonds.
- **One direction.** `flowchart TD` for a process, `flowchart LR` for a short pipeline. No
  crossing arrows if a reorder avoids them.
- **Same diagram in both languages**: same nodes and arrows, translated labels.
- **Text still carries the rule.** A diagram shows the path; the section under it states each
  rule in words. A reader who cannot see the diagram must lose nothing.
- **Quote labels with punctuation**: `A["Invia (batch)"]`. Parentheses, colons and quotes
  inside an unquoted label break the render.
- No colours, no styles, no icons: the site theme handles light and dark.

## Events in a sequence diagram (partner guide)

Show the event as a note at the point it is raised, so a partner sees what has already
happened and what has not:

````markdown
```mermaid
sequenceDiagram
    participant S as Export Engine
    participant M as External API
    S->>S: CheckEligibility
    Note over S: OnBeforeExportDocument (IsHandled)
    S->>M: POST /documents
    M-->>S: 200
    Note over S: OnAfterExportDocument
```
````

## Check

Build the site and open the page: a diagram with a syntax error shows as raw text or an error
box, and `docfx build` does not report it.
