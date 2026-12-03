#!/usr/bin/env python3
"""How long the running al-conductor run has left, for the main session to tell the user.

    python eta.py            one line about this session's run (else the newest live run of
                             this project, else of this machine)
    python eta.py --json     the same, as JSON

The prediction is the stima-sviluppo model (bc-cons skill-stima-effort-ai, eta_model.json):
P50 = a x W^b x (1+T)^c minutes of active AI time for the whole plan, P80 = P50 x k. The time
left is that prediction minus the active minutes already spent (all attempts of the run),
blended with the wave progress: at the start the model decides, near the last wave the
remaining waves at their typical duration do. Once the run is past the model's P50 only the
waves count, and the line says the run is over the estimate.

The GITCloner agents panel computes the same numbers (src/core/agents/eta.ts): keep the two in
step.
"""
from __future__ import annotations

import glob
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import emit

DEFAULT_WAVE_S = 25 * 60.0
LIVE_MAX_AGE_S = 6 * 3600.0
MIN_OWN_SAMPLES = 3


def percentile(values: list[float], p: float) -> float:
    v = sorted(values)
    idx = (len(v) - 1) * p
    lo, hi = int(idx), min(int(idx) + 1, len(v) - 1)
    return v[lo] + (v[hi] - v[lo]) * (idx - lo)


def _load(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            d = json.load(fh)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _running(snap: dict, now: float) -> bool:
    return bool(snap.get("runId")) and not snap.get("outcome") and \
        now - float(snap.get("updatedAt") or 0) < LIVE_MAX_AGE_S


def find_run(now: float) -> dict:
    """This session's live run; else the newest live run whose folder is this project; else the
    newest live run on this machine."""
    import ident

    sid = ident.session_id()
    if sid:
        own = _load(os.path.join(emit.live_dir(), f"{sid}.json"))
        if _running(own, now):
            return own
    here = os.path.normcase(os.path.abspath(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()))
    live = [s for s in (_load(p) for p in glob.glob(os.path.join(emit.live_dir(), "*.json")))
            if _running(s, now)]
    live.sort(key=lambda s: float(s.get("updatedAt") or 0), reverse=True)
    same = [s for s in live if os.path.normcase(os.path.abspath(str(s.get("cwd") or ""))) == here]
    return (same or live or [{}])[0]


def metrics_files() -> list[str]:
    home = os.path.join(os.path.expanduser("~"), ".claude")
    files = [os.path.join(home, "aldc-plugin-data", "metrics", "aldc-metrics.jsonl")]
    files += glob.glob(os.path.join(home, "plugins", "data", "*", "metrics", "aldc-metrics.jsonl"))
    data = os.environ.get("CLAUDE_PLUGIN_DATA")
    if data:
        files.append(os.path.join(data, "metrics", "aldc-metrics.jsonl"))
    return [f for f in dict.fromkeys(os.path.normcase(os.path.abspath(f)) for f in files)
            if os.path.isfile(f)]


def typical_wave(project: str) -> tuple[float, float, str]:
    """Wave duration P50/P80 in seconds from the finished waves on this machine: this project's
    when there are enough, else every project's, else a cautious default."""
    own: list[float] = []
    every: list[float] = []
    for f in metrics_files():
        try:
            with open(f, encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    if '"AldcWave"' not in line:
                        continue
                    try:
                        rec = json.loads(line)
                    except ValueError:
                        continue
                    p, m = rec.get("props") or {}, rec.get("measurements") or {}
                    d = m.get("durationS")
                    if p.get("stage") != "end" or not isinstance(d, (int, float)) or d <= 0:
                        continue
                    every.append(float(d))
                    if project and (p.get("projectHash") or p.get("project")) == project:
                        own.append(float(d))
        except OSError:
            continue
    if len(own) >= MIN_OWN_SAMPLES:
        return percentile(own, 0.5), percentile(own, 0.8), f"this project's waves ({len(own)})"
    if len(every) >= MIN_OWN_SAMPLES:
        return percentile(every, 0.5), percentile(every, 0.8), f"all projects' waves ({len(every)})"
    return DEFAULT_WAVE_S, DEFAULT_WAVE_S * 1.6, "default wave length (no history)"


def active_seconds(snap: dict, now: float) -> float:
    """Active time of the whole run: every attempt so far plus the gap since the last event,
    capped the way emit.py caps it."""
    total = float(snap.get("activeTotalS") or snap.get("activeS") or 0)
    if snap.get("gateAt") is not None:
        return total
    last = snap.get("lastEventAt")
    if last is not None:
        cap = emit.open_cap() if emit._step_open(snap) else emit.idle_cap()
        total += min(max(0.0, now - float(last)), cap)
    return total


def estimate(snap: dict, now: float) -> dict:
    waves = int(snap.get("wavesPlanned") or 0)
    wave = int(snap.get("wave") or 0)
    done_stage = snap.get("waveStage") == "done"
    project = str(snap.get("projectHash") or snap.get("project") or "")
    t50, t80, wave_basis = typical_wave(project)

    elapsed_wave = None
    if snap.get("waveStage") == "running" and snap.get("waveStartedAt"):
        elapsed_wave = max(0.0, now - float(snap["waveStartedAt"]))

    def wave_left(typ: float) -> float:
        if not waves:
            return typ
        not_started = max(0, waves - wave) if wave else waves
        if not wave or done_stage:
            return not_started * typ
        rest = typ / 2 if elapsed_wave is None else max(typ * 0.1, typ - elapsed_wave)
        return rest + not_started * typ

    progress = 0.0
    if waves and wave:
        finished = wave - (0 if done_stage else 1)
        partial = 0.0 if done_stage or elapsed_wave is None else min(0.9, elapsed_wave / t50)
        progress = min(1.0, (finished + partial) / waves)

    model = snap.get("model") or {}
    if not model.get("modelP50Min") and snap.get("req"):
        model = emit.plan_model(str(snap["req"]), str(snap.get("cwd") or os.getcwd()))
    active = active_seconds(snap, now)
    w50, w80 = wave_left(t50), wave_left(t80)
    out = {"req": snap.get("req"), "wave": wave or None, "wavesPlanned": waves or None,
           "activeMin": round(active / 60), "progress": round(progress, 2)}
    if model.get("modelP50Min"):
        m50, m80 = float(model["modelP50Min"]) * 60, float(model["modelP80Min"]) * 60
        out.update({"modelP50Min": round(m50 / 60), "modelP80Min": round(m80 / 60),
                    "modelW": model.get("modelW"), "modelT": model.get("modelT")})
        if active < m50:
            p50 = (1 - progress) * (m50 - active) + progress * w50
            p80 = (1 - progress) * max(m80 - active, m50 - active) + progress * w80
            out.update({"basis": "stima model + wave progress", "overEstimate": False})
        else:
            p50, p80 = w50, w80
            out.update({"basis": f"past the model's P50, remaining waves ({wave_basis})",
                        "overEstimate": True, "overP80": active > m80})
    else:
        p50, p80 = w50, w80
        out.update({"basis": f"remaining waves only, no plan model ({wave_basis})", "overEstimate": False})
    out["p50Min"] = max(1, round(p50 / 60))
    out["p80Min"] = max(out["p50Min"], round(p80 / 60))
    return out


def line(e: dict) -> str:
    pos = f" · wave {e['wave']}/{e['wavesPlanned']}" if e.get("wave") and e.get("wavesPlanned") else ""
    head = f"{e.get('req') or 'run'}: ~{e['p50Min']} min left (P80 {e['p80Min']} min){pos}"
    tail = f" · {e['activeMin']} min active so far"
    if e.get("modelP50Min"):
        tail += f" · model for the plan P50 {e['modelP50Min']} / P80 {e['modelP80Min']} min" \
                f" (W {e['modelW']:g}, T {e['modelT']:g})"
    if e.get("overEstimate"):
        tail += " · over the model's estimate"
    return head + tail + f" · basis: {e['basis']}"


def main(argv: list[str]) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass
    now = time.time()
    snap = find_run(now)
    if not snap:
        print(json.dumps({"running": False}) if "--json" in argv else "No al-conductor run in progress.")
        return 0
    e = estimate(snap, now)
    print(json.dumps({"running": True, **e}) if "--json" in argv else line(e))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
