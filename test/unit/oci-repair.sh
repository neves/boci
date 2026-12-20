#!/usr/bin/env bash
set -euo pipefail
repair="$PWD/scripts/oci-repair.sh"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export HOME="$dir" PATH="$dir:$PATH" RUNNER_TEMP="$dir" GITHUB_STEP_SUMMARY="$dir/summary"
export OCI_VERSION=1.0.0 PLAN=e30= CLIPROXY_URL=https://proxy.invalid/v1
export CLIPROXY_TOKEN=test-only CODEX_MODEL=example REPAIR_MINUTES=1 REPAIR_ATTEMPTS=3
mkdir "$dir/repo"
cd "$dir/repo"
mkdir -p src node_modules dist .agents/skills/parity-change
touch .agents/skills/parity-change/SKILL.md
echo before > src/example.ts
echo protected > test.ts
printf '#!/bin/bash\necho 1.0.0\n' > dist/boci
cat > "$dir/bun" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ -z ${CLIPROXY_TOKEN:-} ]]
if [[ $1 == scripts/oci-diagnostics.ts ]]; then cat "$2"
elif [[ $1 == lint ]]; then echo lint-ok
elif ! grep -q fixed src/example.ts; then echo retry-needed; exit 1
fi
STUB
cat > "$dir/codex" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ $CLIPROXY_TOKEN == test-only ]]
while [[ $1 != -C ]]; do shift; done
cd "$2"
case "$2" in
  *attempt-1) echo changed > test.ts ;;
  *attempt-2) grep -q 'Rejected edits' && echo partial > src/example.ts ;;
  *attempt-3) grep -q retry-needed && grep -q partial src/example.ts && echo fixed > src/example.ts ;;
esac
STUB
chmod +x dist/boci "$dir/bun" "$dir/codex"
git init -q
git add -A
git -c user.name=Test -c user.email=test@example.invalid commit -qm init
bash "$repair" repair
grep -qx lint-ok "$dir/oci-verify.log"
grep -qx protected test.ts
grep -qx fixed src/example.ts
if REPAIR_ATTEMPTS=1 bash "$repair" repair; then exit 1; fi
grep -q exhausted "$GITHUB_STEP_SUMMARY"
