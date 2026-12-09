# Template — Plan Completion Report

`app/requirements/in-progress/{req}/{req}-complete.md`, written once by al-conductor at the end
(the folder is then moved to `archived/`). Short on purpose: the wave log in `{req}.plan.md`
holds the per-wave detail — reference it, don't copy it.

```markdown
# Complete: {req} — {title}

{2–3 sentences: what was built and the value delivered.}

**Waves:** {W} · **WPs:** {N} · **Fix rounds:** {n} · **Branch:** {the spec's Branch} · **Base → head:** {sha}..{sha}
**Tests:** {passed}/{total} on {environment} ({date}) | **tests not executed** (no environment — accepted by user)

## Objects
- {Type} {ID} "{Name}" — {created|modified}

## Event subscribers / publishers
- {Proc} → {Base object} `{Event}`

## Deviations from spec / architecture
- {… | none}

## Deferred
- {… | none}

## Documentation
- Internal guide: {pages added/changed in guides/functional | none}
- Customer guide: {pages added/changed in guides/customer | none | no customer guide}
- Developer site: {articles added/changed in guides/developer | none}
- Validate: {0 errors · N warnings} · Leak check: {0 errors | N errors left | not run}
- Findings for the developer: {none | list}
- Languages: Italian updated · English behind for {guides | none} → PM validation, then `al-documentation-conductor`
- Screenshots: {N approved · N rejected | waiting for recording `<file>` from <who> | capture after release on the product sandbox | sign-in needed} {→ /bc-dev:al-docs-capture when something is left}

## Skills & knowledge
| Skill | WPs | Patterns |
|-------|-----|----------|
| skill-events | WP-2 | IsHandled, EventSub |

🟢 BCQuality {sha} · 📚 {P} prescribed / {C} newly cited / {D} deviated

## Next
- {PR, deployment, follow-ups}
```
