# Comms Job Scout site — update runbook

This repo is a site hosted on AWS Amplify. Amplify rebuilds and redeploys automatically on every push to `main`.
It has a small Amplify backend (`amplify/`: a SharedTag table holding the Interested / Applied tags,
read and written by the site without sign-in) and a Vite front end (`index.html`, `src/main.js`).

On a routine run, change ONLY `jobs.json` at the repo root. Never touch `amplify/`, `src/`, `index.html`,
`package*.json` or `amplify.yml`, and do not run npm install or a build: Amplify does that.

## Each run

1. Run the **comms-job-scout** skill as a full sweep on its defaults (London only, senior roles,
   all three sectors, with verification). Do not ask questions; this runs unattended.
2. Copy the current `jobs.json` to `/tmp/prev_jobs.json`, then write the new results to `jobs.json`
   in the schema below.
   - `updated`: the current time, ISO 8601 with a UTC offset.
   - `first_seen`: if a role (same title and employer) is in the previous file, keep its old
     `first_seen`; otherwise set it to `updated`. The site flags roles first seen in the last 36 hours as New.
   - A role whose closing date has passed moves to `recently_closed`, never `roles`.
   - Only URLs that came from search or fetch results. Never construct a link.
   - Briefs in your own words, never pasted job-description text.
   - Keep each role's `title` and `employer` wording the same as in the previous file when it is the same
     role: the site keys the user's Interested / Applied tags on title + employer.
   - Set `closes_on` to the closing date as YYYY-MM-DD (the earliest if sources disagree, the board-countdown
     date if that is all there is), or null when no date is known. The site's "Closing this week" filter uses it.
   - Give every `closing_soon` and `recently_closed` entry a `sector`. Senior adjacent roles (fan engagement, audience,
     brand, marketing and campaigns) that the skill returns go in `roles` with the brief saying they are adjacent.
     Junior roles are not shown on the site; leave them out.
3. Run `python3 scripts/validate_jobs.py jobs.json /tmp/prev_jobs.json`. If it fails, fix the file;
   if it still fails, restore the previous file and stop without pushing.
4. If the sweep clearly failed (most sources unreachable, or almost nothing found where the previous
   run had plenty), keep the previous `jobs.json` and stop. A stale list is better than a wrong one.
5. Commit with a message like `Update jobs: 2 live, 5 unconfirmed (2026-12-10 13:00 UTC)` and push to `main`.

## jobs.json schema

```json
{
  "updated": "2026-12-10T13:00:00Z",
  "headline": "One-line answer: how many confirmed roles, and the standout.",
  "roles": [{
    "sector": "Sport | Government | Other sectors",
    "status": "live | unconfirmed",
    "title": "", "employer": "", "location": "",
    "brief": "", "salary": "range or Not stated", "closes": "date or Not stated", "closes_on": "YYYY-MM-DD or null",
    "link": "https://...", "link_label": "View posting | View advert copy | ...",
    "note": "what was confirmed, what to check, clearance, reference number",
    "first_seen": "ISO 8601"
  }],
  "empty_notes": { "Sport": "Nothing confirmed live in London. Searched ..." },
  "closing_soon":    [{"label": "role, employer", "date": "", "note": "", "sector": "Sport | Government | Other sectors"}],
  "recently_closed": [{"label": "", "date": "", "note": "", "sector": "Sport | Government | Other sectors"}],
  "checked":         [{"label": "Sport | Government | Other sectors | Could not open", "note": ""}]
}
```
