#!/usr/bin/env python3
"""Validate jobs.json before it is committed. Exit 1 on any problem.

Usage: python3 scripts/validate_jobs.py jobs.json [previous_jobs.json]
If a previous file is given, also refuses a run that silently wiped the list.
"""
import json, sys
from datetime import datetime

SECTORS = {"Sport", "Government", "Other sectors"}
STATUSES = {"live", "unconfirmed"}
ROLE_FIELDS = ["sector", "status", "title", "employer", "location", "brief",
               "salary", "closes", "link", "link_label", "note", "first_seen"]
LIST_KEYS = ["closing_soon", "recently_closed", "checked"]

def iso(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))

def main():
    errs = []
    d = json.load(open(sys.argv[1], encoding="utf-8"))
    try:
        iso(d["updated"])
    except Exception:
        errs.append("updated: missing or not ISO 8601")
    if not isinstance(d.get("headline"), str) or not d["headline"].strip():
        errs.append("headline: missing")
    roles = d.get("roles")
    if not isinstance(roles, list):
        errs.append("roles: must be a list")
        roles = []
    for i, r in enumerate(roles):
        for f in ROLE_FIELDS:
            if f not in r:
                errs.append(f"roles[{i}]: missing {f}")
        if r.get("sector") not in SECTORS:
            errs.append(f"roles[{i}]: bad sector {r.get('sector')!r}")
        if r.get("status") not in STATUSES:
            errs.append(f"roles[{i}]: bad status {r.get('status')!r}")
        co = r.get("closes_on")
        if co is not None:
            try: datetime.strptime(co, "%Y-%m-%d")
            except Exception: errs.append(f"roles[{i}]: closes_on must be YYYY-MM-DD or null")
        link = r.get("link", "")
        if link and not link.startswith(("http://", "https://")):
            errs.append(f"roles[{i}]: link is not a URL")
        try:
            iso(r.get("first_seen", ""))
        except Exception:
            errs.append(f"roles[{i}]: first_seen not ISO 8601")
    for k in LIST_KEYS:
        v = d.get(k, [])
        if not isinstance(v, list) or any(not isinstance(x, dict) or "label" not in x for x in v):
            errs.append(f"{k}: must be a list of objects with a label")
    for k in ["closing_soon", "recently_closed"]:
        for i, x in enumerate(d.get(k, [])):
            if isinstance(x, dict) and x.get("sector") not in SECTORS:
                errs.append(f"{k}[{i}]: missing or bad sector")
    if not d.get("checked"):
        errs.append("checked: must say what was searched")
    if len(sys.argv) > 2:
        prev = json.load(open(sys.argv[2], encoding="utf-8"))
        if prev.get("roles") and not roles and not d.get("empty_notes"):
            errs.append("roles went from non-empty to empty with no empty_notes; looks like a failed run")
    if errs:
        print("INVALID:\n- " + "\n- ".join(errs))
        sys.exit(1)
    print(f"OK: {len(roles)} roles, updated {d['updated']}")

if __name__ == "__main__":
    main()
