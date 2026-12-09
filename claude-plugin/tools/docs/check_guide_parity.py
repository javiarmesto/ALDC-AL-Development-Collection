#!/usr/bin/env python3
"""Parity check between the Italian and the English site of one guide.

English is a translation of the validated Italian pages: same pages, same sections, same
tables, steps, diagrams and capture markers. This script compares the two structurally.

    python check_guide_parity.py guides/functional [--master it-IT] [--other en-US] [--json]

Exit code: 0 = no differences, 1 = differences found, 2 = bad usage.
Generated folders are ignored: _site, reference, template, public, images.
"""
import argparse
import json
import re
import sys
from pathlib import Path

SKIP = {"_site", "reference", "template", "public", "images", "obj"}
MARKER = re.compile(r"<!--\s*capture:(.*?)-->")
KEY = re.compile(r'(\w+)=("[^"]*"|\S+)')
TRANSLATED_KEYS = {"pins", "menu", "focus"}


def pages(root):
    out = {}
    for f in root.rglob("*"):
        if f.is_file() and f.suffix.lower() in (".md", ".yml") and not (set(f.relative_to(root).parts[:-1]) & SKIP):
            out[f.relative_to(root).as_posix()] = f
    return out


def shape(path):
    text = path.read_text(encoding="utf-8-sig")
    if path.suffix.lower() == ".yml":
        # The generated reference exists in English only: its toc entry is not a difference.
        hrefs = [h for h in re.findall(r"^\s*href\s*:\s*(\S+)", text, re.M) if not h.startswith("reference/")]
        return {"toc hrefs": sorted(hrefs)}
    counts = {"h1": 0, "h2": 0, "h3": 0, "h4": 0, "table rows": 0, "numbered steps": 0,
              "bullets": 0, "mermaid blocks": 0, "code blocks": 0, "capture markers": 0, "images": 0}
    markers, mermaid, in_code, fence = [], [], False, ""
    for line in text.splitlines():
        stripped = line.strip()
        m = re.match(r"^(`{3,}|~{3,})(.*)$", stripped)
        if m and (not in_code or (stripped.startswith(fence) and not m.group(2).strip())):
            if not in_code:
                in_code, fence = True, m.group(1)
                kind = "mermaid blocks" if m.group(2).strip().lower() == "mermaid" else "code blocks"
                counts[kind] += 1
                if kind == "mermaid blocks":
                    mermaid.append([])
                    capture = True
                else:
                    capture = False
            else:
                in_code = False
            continue
        if in_code:
            if capture:
                arrows = len(re.findall(r"-->|---|-\.->|==>|->>|-->>|--o|--x|\|\|--|\}o--|o\{", line))
                mermaid[-1].append(arrows)
            continue
        h = re.match(r"^(#{1,4})\s", line)
        if h:
            counts["h%d" % len(h.group(1))] += 1
        elif stripped.startswith("|") and not re.match(r"^\|[\s:|-]+\|?$", stripped):
            counts["table rows"] += 1
        elif re.match(r"^\d+\.\s", stripped):
            counts["numbered steps"] += 1
        elif re.match(r"^[-*]\s", stripped):
            counts["bullets"] += 1
        if re.search(r"!\[[^\]]*\]\(", line):
            counts["images"] += 1
        for mk in MARKER.finditer(line):
            counts["capture markers"] += 1
            keys = {k: v for k, v in KEY.findall(mk.group(1))}
            markers.append(tuple(sorted((k, "" if k in TRANSLATED_KEYS else v) for k, v in keys.items())))
    counts["marker keys"] = markers
    counts["mermaid arrows"] = [sum(b) for b in mermaid]
    counts["mermaid lines"] = [len([x for x in b]) for b in mermaid]
    return counts


def compare(guide_dir, master, other):
    a_root, b_root = Path(guide_dir) / master, Path(guide_dir) / other
    a, b = pages(a_root), pages(b_root)
    diffs = []
    for rel in sorted(set(a) - set(b)):
        diffs.append((rel, "missing in " + other, "", ""))
    for rel in sorted(set(b) - set(a)):
        diffs.append((rel, "only in " + other, "", ""))
    for rel in sorted(set(a) & set(b)):
        sa, sb = shape(a[rel]), shape(b[rel])
        for key in sa:
            if sa[key] != sb.get(key):
                diffs.append((rel, key, sa[key], sb.get(key)))
    return diffs, len(a), len(b)


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="Structural parity between two languages of a guide")
    ap.add_argument("guide_dir")
    ap.add_argument("--master", default="it-IT")
    ap.add_argument("--other", default="en-US")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    root = Path(args.guide_dir)
    for lang in (args.master, args.other):
        if not (root / lang).is_dir():
            print(f"Folder not found: {root / lang}", file=sys.stderr)
            return 2
    diffs, na, nb = compare(root, args.master, args.other)
    if args.json:
        print(json.dumps({"master_files": na, "other_files": nb, "differences": [
            {"file": f, "what": w, args.master: x, args.other: y} for f, w, x, y in diffs]}, ensure_ascii=False, default=str))
    else:
        for f, w, x, y in diffs:
            print(f"diff  {f}  {w}" + (f": {args.master}={x} {args.other}={y}" if x != "" or y != "" else ""))
        print(f"{na} files in {args.master}, {nb} in {args.other}, {len(diffs)} differences")
    return 1 if diffs else 0


if __name__ == "__main__":
    sys.exit(main())
