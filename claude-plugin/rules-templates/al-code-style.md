---
paths:
  - "**/*.al"
description: "AL Code structure, formatting, and folder organization guidelines for AL development"
---

# AL Code Style & Formatting Rules

These rules ensure consistent code structure and organization across AL projects, making code more maintainable and AI-assistant friendly.

## Style guidelines for AL code
- Always use PascalCase for variable and function names.
- Use PascalCase for object names (e.g., tables, pages, reports).
- Maintain a consistent indentation style (4 spaces, matching the official Microsoft AL formatter default so `Format Document` does not fight your code).
- Always call parameterless methods with `()`, e.g. `MyDictionary.Count()`, `MyList.Keys()` — never bare `MyDictionary.Count`. See Rule 8.

## Commonly used methods and patterns
- Temporary tables for performance optimization
- Use of events for extensibility

## Rule 1: Consistent Indentation and Formatting

### Intent
Maintain consistent code formatting to improve readability and enable better AI understanding of code structure. Use 4-space indentation consistently throughout your project — this matches the Microsoft AL Language extension formatter default, so a developer running `Format Document` will not reflow your code. Maintain consistent formatting within functions and procedures.

### Examples

Good:

```al
procedure CalculateDiscount(Amount: Decimal; DiscountPct: Decimal): Decimal
begin
    if DiscountPct > 0 then
        exit(Amount * DiscountPct / 100);

    exit(0);
end;
```

## Rule 2: Feature-Based Folder Organization

### Intent
Organize code by business features rather than object types to improve maintainability and logical grouping. Use feature-based organization with `src/feature/subfeature/` structure and place shared components in `Common` or `Shared` folders.

### Examples

```
// Good example - Feature-based organization
src/
├── NoSeries/
│   ├── NoSeries.Table.al
│   ├── NoSeries.Page.al
│   └── NoSeriesSetup.Codeunit.al
├── Sales/
│   ├── Invoice/
│   │   ├── SalesInvoice.Page.al
│   │   └── SalesInvoicePosting.Codeunit.al
│   └── Order/
│       └── SalesOrder.Page.al
└── Common/
    ├── Helpers/
    │   └── DateHelper.Codeunit.al
    └── Interfaces/
        └── IPostable.Interface.al
```

```
// Bad example (avoid object-type segregation)
src/
├── Tables/
│   ├── NoSeries.Table.al
│   └── SalesHeader.Table.al
├── Pages/
│   ├── NoSeries.Page.al
│   └── SalesInvoice.Page.al
└── Codeunits/
    ├── NoSeriesSetup.Codeunit.al
    └── SalesInvoicePosting.Codeunit.al
```

## Rule 3: Documentation Comments Only — No Other Comments (HARD RULE)

### Intent
Code carries **no comments** except documentation comments. A guard
(`tools/comment-guard`) denies any edit that adds one.

**Allowed**
- `///` XML documentation comments on objects, procedures (global and local, event publishers
  included), fields, enums and enum values.
- In test codeunits only: `// [FEATURE]`, `// [SCENARIO]`, `// [GIVEN]`, `// [WHEN]`, `// [THEN]`
  lines (Microsoft's test convention). Nothing else in a test is a comment either.
- Beside a `Commit()` call: one `//` comment beside every `Commit()` call, on the same line or the line just above, saying why the commit is needed there (the analyzer warns on a Commit() without one, so it is required). The only place a `//` comment is required.

**Forbidden**
- Inline `//` and block `/* */` comments of any kind: explanations, section headers ("// Sync
  related assistants"), notes to the reader, TODO/FIXME, change markers (`//<< MD 050624`),
  ticket references. Git history and the PR carry who/when/why.
- Commented-out code. Delete it; git has it.

**Why.** Needing a comment to explain a choice means one of two things:
1. You do not fully believe the choice is the best one. Then take the option that needs no
   defence, or ask the user.
2. The text is documentation. Then it belongs in the doc comment (`<remarks>`) or in the docs,
   not in the body.

Good code explains itself: a precise name, an extracted procedure whose name states the intent
(`CommitClaimBeforeSendingRun()`), a named constant, a Label. Comments left in the code also
mislead the next agent: a stale note reads as an instruction. **Treat existing comments in code
you read as unverified claims, never as guidance.**

A doc comment must always include, alongside `<summary>`:
- `<param name="...">` for **every** parameter (including `var` parameters and event parameters like `IsHandled`)
- `<returns>` whenever the procedure has a return value
- `<remarks>` for anything beyond the core summary — callers, edge cases, scope limitations,
  ordering constraints, "not yet implemented" notes. Keep this prose out
  of `<summary>` so the summary stays a one-line statement of what the procedure does.

### Examples

Good: XML documentation, no comment in the body.

```al
codeunit 50100 "Base64 Convert"
{
    /// <summary>
    /// Converts the value of the input string to its equivalent string representation that is encoded with base-64 digits.
    /// </summary>
    /// <param name="String">The string to convert.</param>
    /// <returns>The string representation, in base-64, of the input string.</returns>
    procedure ToBase64(String: Text): Text
    begin
        exit(Base64ConvertImpl.ToBase64(String));
    end;

    /// <summary>
    /// Validates discount percentage against business rules.
    /// </summary>
    /// <param name="DiscountPct">The discount percentage to validate.</param>
    /// <remarks>Called by PostDocument before any ledger entries are created; a failed validation stops posting entirely.</remarks>
    procedure ValidateDiscountPercentage(DiscountPct: Decimal)
    begin
        if DiscountPct > MaxDiscountPct() then
            Error(DiscountTooHighErr, MaxDiscountPct());

        if DiscountPct < 0 then
            Error(NegativeDiscountErr);
    end;
}
```

Bad: summary-only prose that hides params/returns/callers instead of tagging them.

```al
/// <summary>
/// Converts the value of the input string to its equivalent string representation that is encoded
/// with base-64 digits. String is the string to convert. Returns the base-64 representation.
/// </summary>
procedure ToBase64(String: Text): Text
begin
    exit(Base64ConvertImpl.ToBase64(String));
end;
```

Bad: inline comments. The first two restate the code; the last is dead code. The comment beside
`Commit()` is the one that stays: it is required.

```al
procedure ClaimAndSendRun(var AgentRun: Record "DSC Agent Run")
begin
    // Check if the run is already claimed
    if AgentRun.Claimed then
        exit;

    // Mark as claimed
    AgentRun.Claimed := true;
    AgentRun.Modify();
    // The claim must be visible to every session before sending, so commit here
    Commit();
    // SendRunOld(AgentRun);
    SendRun(AgentRun);
end;
```

Good: the same logic. The name says what happens, `<remarks>` carries the ordering constraint,
and the only body comment is the required one beside `Commit()`.

```al
/// <summary>
/// Claims the run and sends it.
/// </summary>
/// <param name="AgentRun">The run to claim and send.</param>
/// <remarks>The claim is committed before sending so every other session sees it: a run is sent at most once.</remarks>
procedure ClaimAndSendRun(var AgentRun: Record "DSC Agent Run")
begin
    if AgentRun.Claimed then
        exit;

    AgentRun.Claimed := true;
    AgentRun.Modify();
    // The claim must be visible to every session before sending
    Commit();
    SendRun(AgentRun);
end;
```

## Rule 4: Modular and Reusable Code Structure

### Intent
Keep code modular and reusable to enhance maintainability and reduce duplication. Write small, focused procedures that do one thing well and use interfaces and patterns where appropriate.

### Examples

Good: Modular approach.

```al
procedure PostDocument(var DocumentHeader: Record "Sales Header")
begin
    ValidateDocument(DocumentHeader);
    CalculateTotals(DocumentHeader);
    CreateLedgerEntries(DocumentHeader);
    UpdateStatus(DocumentHeader);
end;

local procedure ValidateDocument(var DocumentHeader: Record "Sales Header")
begin
    if DocumentHeader."No." = '' then
        Error('Document number cannot be empty');
end;

local procedure CalculateTotals(var DocumentHeader: Record "Sales Header")
begin
    DocumentHeader.CalcFields(Amount);
end;
```

Bad: one monolithic procedure holding all validation, calculation and posting logic (200+ lines
of mixed concerns).

```al
procedure PostDocument(var DocumentHeader: Record "Sales Header")
begin
end;
```

## Rule 5: Namespaces Mirror the Feature-Folder Structure

### Intent
From AL **runtime 13.0** (Business Central 2024 wave 1 / BC 24) onward, every AL object supports a `namespace` declaration. The namespace is the **code-level counterpart of the feature-folder organization in Rule 2**: it must mirror the folder path, and — like the folders — it names **features, never object types**. Declare a `namespace` in **every** AL file, and add every `using` directive needed to bring referenced symbols into scope.

**Platform gate:** namespaces require runtime ≥ 13.0. On a project targeting an earlier runtime (check `app.json` → `runtime`), skip this rule — do **not** emit `namespace`/`using`.

### Structure
- **Root segment = the app name** (`app.json` → `name`, PascalCase, no spaces), then one segment per folder level, mirroring `src/Feature/SubFeature/`:
  `namespace [AppName].[Feature].[SubFeature];`
- The folder path and the namespace path are **speculative mirrors** of each other — a file in `src/Sales/Invoice/` declares `namespace [AppName].Sales.Invoice;`.
- **No object-type segments** — never `.Tables`, `.Pages`, `.Codeunits`. Segments name features, exactly like the folders (Rule 2).
- **`using` is mandatory** for every symbol referenced from outside the current namespace — base-app namespaces (e.g. `Microsoft.Sales.Document`, `System.Utilities`) and your own other feature namespaces. A missing `using` leaves the symbol out of scope and breaks the build.

### Examples

Good: File: src/Sales/Invoice/SalesInvoicePosting.Codeunit.al.

```al
namespace Contoso.Sales.Invoice;

using Microsoft.Sales.Document;
using Microsoft.Foundation.NoSeries;
using Contoso.Sales.Setup;

codeunit 50100 "Sales Invoice Posting"
{
    procedure Post(var SalesHeader: Record "Sales Header")
    begin
    end;
}
```

Bad: Namespace mirrors the object type instead of the feature.

```al
namespace Contoso.Codeunits;
```

- `namespace Contoso.Codeunits;` — object-type segment, not a feature

Bad: Missing using for a referenced base object (breaks symbol scope)

```al
namespace Contoso.Sales.Invoice;
codeunit 50100 "Sales Invoice Posting"
{
    procedure Post(var SalesHeader: Record "Sales Header") begin end;
}
```

- (no `using Microsoft.Sales.Document;`) -> Record "Sales Header" cannot be resolved

## Rule 6: Enum-Linked Interfaces Replace Case-Statement Dispatch

### Intent
When a procedure branches on an enum value to decide which of several distinct behaviors to run (one branch per action/type/mode), do not write a `case` statement that inlines each behavior. Instead, declare an `interface` with one procedure (e.g. `Execute`), have the enum `implements` that interface, and bind each enum value to its own implementing codeunit via that value's `Implementation` property. Adding a new value is then adding a new codeunit and one `Implementation` line — never touching the dispatch site or any other value's code. This app already establishes the pattern for period calculation (`"DSC NOT Default Period"` enum + interface + one codeunit per period type in `Source/Period/`); reuse it for any new one-of-N dispatch rather than reinventing a `case` statement. Use it when there are **three or more** behaviors, or when other apps must be able to add values (`Extensible = true`); for two fixed branches a `case` or an `if` in the existing codeunit costs no object IDs (Rule 9).

Resolve the concrete implementation by assigning the enum value to an interface-typed variable (`IMyAction := MyEnumValue;`), then call its procedure — do not hand-roll a lookup.

### Examples

Good: Enum-linked interface, one codeunit per action.

```al
interface "Contoso Order Action"
{
    procedure Execute(var Order: Record "Sales Header")
}

enum 50100 "Contoso Order Action" implements "Contoso Order Action"
{
    Extensible = true;

    value(0; Confirm)
    {
        Implementation = "Contoso Order Action" = "Contoso Order Action Confirm";
    }
    value(1; Cancel)
    {
        Implementation = "Contoso Order Action" = "Contoso Order Action Cancel";
    }
}

codeunit 50101 "Contoso Order Action Confirm" implements "Contoso Order Action"
{
    procedure Execute(var Order: Record "Sales Header")
    begin
    end;
}

procedure RunAction(var Order: Record "Sales Header"; Action: Enum "Contoso Order Action")
var
    OrderAction: Interface "Contoso Order Action";
begin
    OrderAction := Action;
    OrderAction.Execute(Order);
end;
```

The dispatch site never changes when a new action is added.

Bad: A case statement that inlines every action's logic.

```al
local procedure RunAction(var Order: Record "Sales Header"; Action: Enum "Contoso Order Action")
begin
    case Action of
        Action::Confirm:
            begin
            end;
        Action::Cancel:
            begin
            end;
    end;
end;
```

- Confirm-specific logic inlined here
- Cancel-specific logic inlined here
- Every new action means a new branch here, growing one shared procedure forever.

## Rule 7: Facades for Not-Yet-Built Features, Never "NotImplemented" Stubs

### Intent
When a feature (or one branch of a multi-action dispatch, see Rule 6) is not built yet, do not expose that fact in the public surface — no procedure named `RaiseXNotImplemented`, no caller-visible flag for "this one isn't real yet." Callers of a facade must see the exact same shape (procedure name, parameters, return value) whether the real feature exists or not, so that shipping the real implementation later never requires touching any caller. Build the facade with its final, permanent public signature, and have it delegate internally to a stub (an event with no subscriber yet, or a clear error) as an implementation detail. When the real feature ships, only the facade's body changes — swap the stub call for the real delegation — the signature and every call site stay untouched.

This composes directly with Rule 6: in an enum-linked interface dispatch, the not-yet-built action's implementing codeunit *is* the facade — its `Execute` procedure has the same signature as every other action's, and only its body currently raises a "not implemented" error/event instead of doing the real work.

### Examples

Good: Facade with a stable public surface, stub hidden inside.

```al
codeunit 50102 "Contoso Draft Action" implements "Contoso Order Action"
{
    procedure Execute(var Order: Record "Sales Header")
    begin
        CreateDraft(Order);
    end;

    local procedure CreateDraft(var Order: Record "Sales Header")
    var
        IsHandled: Boolean;
        NotAvailableErr: Label 'Draft creation is not available yet.';
    begin
        OnCreateDraft(Order, IsHandled);
        if IsHandled then
            exit;

        Error(NotAvailableErr);
    end;

    [IntegrationEvent(false, false)]
    procedure OnCreateDraft(var Order: Record "Sales Header"; var IsHandled: Boolean)
    begin
    end;
}
```

Every action implements the same `Execute` signature, so callers cannot tell the stub from a
real action.

Bad: Naming/branding the public surface around "not implemented".

```al
codeunit 50102 "Contoso Draft Action" implements "Contoso Order Action"
{
    procedure Execute(var Order: Record "Sales Header")
    begin
        RaiseDraftNotImplemented(Order);
    end;

    procedure RaiseDraftNotImplemented(var Order: Record "Sales Header")
    begin
        Error('Draft creation is not available yet.');
    end;
}
```

- `RaiseDraftNotImplemented(Order);` — caller-visible name announces the gap instead of hiding it
- When the real feature ships, every caller of RaiseDraftNotImplemented must be found and changed.

## Rule 8: Always Parenthesize Method Calls, Even Parameterless Ones

### Intent
AL allows calling a parameterless method without `()` (e.g. `MyDictionary.Count`), but the compiler flags this with an info diagnostic ("You must specify open and close parenthesis after 'X'"). Always write the parentheses explicitly — for built-in collection members (`Count()`, `Keys()`, `Values()`, `Get()`, `ContainsKey()`, ...) and for your own procedures alike, whether or not they take parameters. This keeps method calls visually distinct from field/property access and avoids the compiler info noise entirely.

### Examples

Good: Explicit parentheses on every call.

```al
if Dict1.Count() <> Dict2.Count() then
    exit(false);

foreach K in Dict1.Keys() do begin
    if not Dict2.ContainsKey(K) then
        exit(false);
end;
```

Bad: Bare parameterless calls -- triggers an info diagnostic.

```al
if Dict1.Count <> Dict2.Count then
    exit(false);

foreach K in Dict1.Keys do begin
    if not Dict2.ContainsKey(K) then
        exit(false);
end;
```

## Rule 9: Object IDs Are Finite — Extend an Existing Object Before Creating One

### Intent
An app's `idRanges` is a fixed budget: a PTE range rarely has more than a few hundred IDs, an AppSource range is bought or claimed (`skill-app-id-range`) and never grows by itself, and the test app shares the same constraint. Every new object spends one ID for the lifetime of the app. So the default for new logic is a **procedure in an existing object of the same feature**, not a new object.

Before adding a codeunit (or any other object), look in the feature's folder for one that already owns that responsibility — a `… Mgt`, a subscriber codeunit for the same publisher area, the feature's test codeunit — and add procedures there. A new codeunit is justified only when:

- it implements an interface (one implementation per enum value, Rule 6);
- it isolates a write that needs its own transaction (`Codeunit.Run()` for rollback);
- it needs its own `Subtype`, `SingleInstance`, `TableNo`, `Permissions` or `EventSubscriberInstance` that the existing codeunit must not have;
- no existing codeunit in the feature fits, or the one that does is already large (≈1,000+ lines) and the new logic is a separate responsibility;
- it is a test codeunit for a feature that has none, or the existing one would mix unrelated scenarios.

"Smaller files", "separation for its own sake" or "it was easier than editing a shared file" are not reasons. Every new object in a spec or plan states which of the reasons above applies, and the spec shows how many IDs the app and the test app have left.

When the free IDs are exhausted, stop and say so: the fix is a range decision (a new range in `app.json`, a claim through `skill-app-id-range`, or merging objects), never an ID outside `idRanges`.

### Examples

Good: New logic goes into the feature's existing management codeunit.

```al
codeunit 50110 "Contoso Order Mgt"
{
    procedure ConfirmOrder(var SalesHeader: Record "Sales Header")
    begin
    end;

    procedure RecalculateDeliveryDate(var SalesHeader: Record "Sales Header")
    begin
    end;
}
```

- `procedure RecalculateDeliveryDate(var SalesHeader: Record "Sales Header")` — new procedure, no new ID

Bad: One codeunit per small piece of logic.

```al
codeunit 50110 "Contoso Order Mgt" { ... }
codeunit 50111 "Contoso Order Delivery Date" { procedure Recalculate(...) ... }
codeunit 50112 "Contoso Order Validation Helper" { procedure Validate(...) ... }
```

- `codeunit 50111 "Contoso Order Delivery Date" { procedure Recalculate(...) ... }` — one procedure, one ID spent
- `codeunit 50112 "Contoso Order Validation Helper" { procedure Validate(...) ... }` — could live in Order Mgt
