#!/usr/bin/env python3
"""Leak check for the customer guide (guides/customer/<lang>/*.md).

The customer guide is public: customers and AppSource prospects read it. It is derived from
the internal guide, so internal content can slip in. This script fails when it finds any.

    python check_customer_guide.py guides/customer [--app-json app/app.json] [--release] [--json]

Exit code: 0 = no errors, 1 = errors found, 2 = bad usage.
Exceptions and extra forbidden words: guides/customer/.guidecheck.json
    {"allow": [{"file": "it-IT/faq.md", "text": "tabella", "reason": "..."}], "forbid": ["TestSetup2"]}
"""
import argparse
import json
import re
import sys
from pathlib import Path

PHRASES = [
    ("secret-like-value", "error", r"(?<![0-9a-z-])(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{20,}(?:-[a-z]{2}[0-9]{1,3})?(?![0-9a-z])"),
    ("version-limit", "error", r"in questa versione|in this version|nella versione attuale|in the current version"),
    ("unconfirmed", "error", r"da verificare|da confermare|ancora confermat|ancora da (?:definire|chiarire)|to be confirmed|to be verified|to be defined|\bTBD\b|\bTODO\b|\[DA CHIARIRE"),
    ("not-yet", "warning", r"non (?:è |sono |viene |vengono )?ancora\b|not yet\b|coming soon|prossimamente"),
    ("internal-section", "error", r"^#{1,6}\s*(?:limiti di questa versione|limits of this version|diagnostica|diagnostics)\s*$"),
    ("technical-box", "error", r"riferimenti tecnici\s*:|technical references\s*:"),
    ("internal-link", "error", r"\]\(\s*(?:\.\./)+(?:functional|developer|word)/"),
    ("al-keyword", "error", r"\b(?:codeunit|pageextension|tableextension|enumextension|permissionsetextension|xmlport|IntegrationEvent|BusinessEvent|EventSubscriber|TryFunction|SetRange|SetFilter|FindSet|JsonObject)\b"),
    ("support-internals", "error", r"\bpayload\b|\bHTTP \d{3}\b|\bstack ?trace\b"),
]
MARKER = re.compile(r"<!--\s*capture:(.*?)-->")
OBJECT_DECL = re.compile(r'^\s*(codeunit|interface|enum)\s+(?:\d+\s+)?("([^"]+)"|[A-Za-z_][\w]*)', re.I)


def id_ranges(app_json):
    try:
        data = json.loads(Path(app_json).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return []
    ranges = list(data.get("idRanges") or [])
    if data.get("idRange"):
        ranges.append(data["idRange"])
    return [(int(r["from"]), int(r["to"])) for r in ranges if "from" in r and "to" in r]


def object_names(app_dir):
    """Names of codeunits, interfaces and enums: never visible to a user, so never in the guide."""
    names = set()
    for f in Path(app_dir).rglob("*.al"):
        if ".alpackages" in f.parts:
            continue
        try:
            for line in f.read_text(encoding="utf-8-sig", errors="replace").splitlines():
                m = OBJECT_DECL.match(line)
                if m:
                    name = m.group(3) or m.group(2)
                    if len(name) >= 6:
                        names.add(name)
                    break
        except OSError:
            continue
    return names


def load_config(guide_dir):
    f = guide_dir / ".guidecheck.json"
    if not f.exists():
        return [], []
    cfg = json.loads(f.read_text(encoding="utf-8-sig"))
    return cfg.get("allow") or [], cfg.get("forbid") or []


def allowed(allow, rel, text):
    for a in allow:
        if a.get("file") in (None, "", rel) and a.get("text", "").lower() in text.lower() and a.get("text"):
            return True
    return False


def check(guide_dir, app_json=None, release=False):
    guide_dir = Path(guide_dir)
    allow, forbid = load_config(guide_dir)
    ranges = id_ranges(app_json) if app_json else []
    names = object_names(Path(app_json).parent) if app_json else set()
    rules = [(n, sev, re.compile(rx, re.I)) for n, sev, rx in PHRASES]
    if forbid:
        rules.append(("forbidden-word", "error", re.compile("|".join(re.escape(w) for w in forbid), re.I)))
    if names:
        rules.append(("object-name", "error", re.compile("|".join(re.escape(n) for n in sorted(names, key=len, reverse=True)))))
    number = re.compile(r"(?<![\w.,/-])\d{5,10}(?![\w/-])")
    findings, pages = [], 0
    for page in sorted(guide_dir.glob("*/*.md")):
        if page.parent.name.startswith(("_", ".")):
            continue
        pages += 1
        rel = page.relative_to(guide_dir).as_posix()
        for no, raw in enumerate(page.read_text(encoding="utf-8-sig").splitlines(), 1):
            marker = MARKER.search(raw)
            if marker and re.search(r"reviewed\s*=\s*false", marker.group(1)):
                findings.append(("error" if release else "warning", rel, no, "unreviewed-screenshot", "reviewed=false"))
            line = MARKER.sub("", raw)
            hits = [(n, sev, m.group(0)) for n, sev, rx in rules for m in rx.finditer(line)]
            hits += [("object-id", "error", m.group(0)) for m in number.finditer(line)
                     if any(lo <= int(m.group(0)) <= hi for lo, hi in ranges)]
            for name, sev, text in hits:
                if not allowed(allow, rel, text):
                    findings.append((sev, rel, no, name, text.strip()))
    return findings, pages


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="Leak check for guides/customer")
    ap.add_argument("guide_dir")
    ap.add_argument("--app-json")
    ap.add_argument("--release", action="store_true", help="unreviewed screenshots are errors")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    if not Path(args.guide_dir).is_dir():
        print(f"Folder not found: {args.guide_dir}", file=sys.stderr)
        return 2
    findings, pages = check(args.guide_dir, args.app_json, args.release)
    errors = sum(1 for f in findings if f[0] == "error")
    warnings = len(findings) - errors
    if args.json:
        print(json.dumps({"pages": pages, "errors": errors, "warnings": warnings, "findings": [
            {"severity": s, "file": f, "line": n, "rule": r, "text": t} for s, f, n, r, t in findings]}, ensure_ascii=False))
    else:
        for s, f, n, r, t in findings:
            print(f"{s:7} {f}:{n}  {r}: {t}")
        print(f"{pages} pages, {errors} errors, {warnings} warnings")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
