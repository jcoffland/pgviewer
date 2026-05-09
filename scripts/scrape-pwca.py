#!/usr/bin/env python3
"""Scrape PWCA scoring archives.

Walks https://scoring.pwca.org/, finds every competition slug, probes
T1/T2/... in each comp, downloads the per-task ZIP archive, and
extracts the IGC files into igc/pwca/<comp-slug>/T<n>/.

Already-extracted tasks are skipped. Comps with no scored tasks
(e.g. only pilots.html) are silently skipped.

Usage:
    python3 scripts/scrape-pwca.py [--out PATH] [--comp SLUG ...]

Options:
    --out PATH       output root directory (default: igc/pwca)
    --comp SLUG      only fetch this comp slug; may repeat. If omitted
                     all comps on the index are scraped.
"""
import argparse
import io
import os
import re
import sys
import urllib.request
import urllib.error
import zipfile

ROOT = "https://scoring.pwca.org"
UA   = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
TIMEOUT = 30


def fetch(url):
    """GET url, return (status, body_bytes). body is None on non-200."""
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, None
    except (urllib.error.URLError, TimeoutError) as e:
        print(f"  network error: {e}", file=sys.stderr)
        return 0, None


def list_comps():
    """Return list of comp slugs from the root index."""
    status, body = fetch(ROOT + "/")
    if status != 200:
        sys.exit(f"failed to fetch root: HTTP {status}")
    text = body.decode("utf-8", errors="replace")
    return re.findall(r'href="([a-z0-9-]+-\d{4})"', text)


def find_zip(comp, task_idx):
    """Return zip filename inside <comp>/T<task_idx>/, or None."""
    url = f"{ROOT}/{comp}/T{task_idx}/"
    status, body = fetch(url)
    if status != 200:
        return None  # task doesn't exist
    text = body.decode("utf-8", errors="replace")
    matches = re.findall(r'href="(T\d+_[\d-]+\.zip)"', text)
    return matches[0] if matches else None


def download_and_extract(comp, task_idx, zip_name, out_root):
    """Download task zip and extract any *.igc files."""
    out_dir = os.path.join(out_root, comp, f"T{task_idx}")
    if os.path.isdir(out_dir):
        existing = [f for f in os.listdir(out_dir) if f.endswith(".igc")]
        if existing:
            print(f"  T{task_idx}: skip ({len(existing)} igc already on disk)")
            return
    url = f"{ROOT}/{comp}/T{task_idx}/{zip_name}"
    status, body = fetch(url)
    if status != 200 or body is None:
        print(f"  T{task_idx}: failed to fetch {zip_name} (HTTP {status})")
        return
    try:
        zf = zipfile.ZipFile(io.BytesIO(body))
    except zipfile.BadZipFile:
        print(f"  T{task_idx}: {zip_name} is not a valid zip ({len(body)} bytes)")
        return
    igc_names = [n for n in zf.namelist() if n.lower().endswith(".igc")]
    if not igc_names:
        print(f"  T{task_idx}: zip contained no .igc files")
        return
    os.makedirs(out_dir, exist_ok=True)
    for name in igc_names:
        # Strip any leading directory components from the archive entry.
        base = os.path.basename(name)
        if not base:
            continue
        with zf.open(name) as src, open(os.path.join(out_dir, base), "wb") as dst:
            dst.write(src.read())
    print(f"  T{task_idx}: extracted {len(igc_names)} igc → {out_dir}")


def scrape_comp(comp, out_root, max_tasks=20):
    """Probe T1..max_tasks; download each task that has a zip."""
    print(f"[{comp}]")
    found_any = False
    for n in range(1, max_tasks + 1):
        zip_name = find_zip(comp, n)
        if zip_name is None:
            if not found_any and n == 1:
                print(f"  no tasks found")
            break
        found_any = True
        download_and_extract(comp, n, zip_name, out_root)


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default="igc/pwca",
                    help="output root directory (default: %(default)s)")
    ap.add_argument("--comp", action="append", default=[],
                    help="restrict to this comp slug (repeatable)")
    args = ap.parse_args()

    comps = args.comp if args.comp else list_comps()
    if not comps:
        sys.exit("no comps found")
    print(f"{len(comps)} comp(s) to process")
    for c in comps:
        scrape_comp(c, args.out)


if __name__ == "__main__":
    main()
