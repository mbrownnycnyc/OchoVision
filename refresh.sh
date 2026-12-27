#!/usr/bin/env bash
# Rebuild the listings. "./refresh.sh" adds new posts; "./refresh.sh full" (re)fills the history.
set -euo pipefail
cd "$(dirname "$0")"
PY=.venv/bin/python
[ -x $PY ] || { python3 -m venv .venv && .venv/bin/pip install -q yt-dlp==2026.12.12; }
if [ "${1:-}" = full ]; then $PY pipeline/fetch.py --since "${SINCE:-2016-01-01}"; else $PY pipeline/fetch.py --update; fi
$PY pipeline/verify.py
$PY pipeline/locate.py
$PY pipeline/build.py
$PY -m unittest discover -s tests
