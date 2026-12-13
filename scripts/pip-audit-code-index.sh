#!/usr/bin/env bash
# Runs pip-audit on the code-index Python requirements and ignores only the advisories that
# .github/pip-audit/accepted-advisories.txt lists with a reason. Used by .github/workflows/pip-audit.yml;
# keep it compatible with bash 3.2, which macOS runners ship.
set -euo pipefail

requirements=${1:-packages/code-index/requirements.txt}
accepted=${2:-.github/pip-audit/accepted-advisories.txt}
python=${PIP_AUDIT_PYTHON:-python}

# A failed redirection on the loop below does not stop bash 3.2 under `set -e`.
if [ ! -f "$accepted" ]; then
  echo "pip-audit-code-index: accepted advisory list not found: $accepted" >&2
  exit 1
fi

ignored=()
while IFS= read -r line || [ -n "$line" ]; do
  line=${line%$'\r'}
  line=${line#"${line%%[![:space:]]*}"}
  advisory=${line%%[[:space:]]*}
  case "$advisory" in '' | '#'*) continue ;; esac
  ignored+=("--ignore-vuln=$advisory")
done < "$accepted"

# Expanding an empty array under `set -u` fails in bash 3.2.
exec "$python" -m pip_audit --strict --desc=on --progress-spinner=off \
  --requirement "$requirements" ${ignored[@]+"${ignored[@]}"}
