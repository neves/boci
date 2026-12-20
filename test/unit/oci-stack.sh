#!/usr/bin/env bash
set -euo pipefail
unset GITHUB_EVENT_NAME REVIEW_ID REVIEW_PR REVIEW_BRANCH REVIEW_SHA RETRY_ONLY RETRY
publish="$PWD/scripts/publish-oci-update.sh"
planner="$PWD/scripts/oci-update.ts"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export HOME="$dir" RUNNER_TEMP="$dir" PATH="$dir:$PATH" GITHUB_REPOSITORY=owner/boci
export OCI_VERSION=4.0.0 ISSUE=1 PR=0 DATA_PR=0 MODE=prepare
data=automation/oci-cli-$OCI_VERSION
export BRANCH=$data-code
git init -q --bare "$dir/remote"
git init -q -b main "$dir/repo"
cd "$dir/repo"
git remote add origin "$dir/remote"
mkdir -p src tools/extract spec
echo old > src/version.ts
echo old > tools/extract/old.py
git add .
git -c user.name=Test -c user.email=test@example.invalid commit -qm initial
BASE=$(git rev-parse HEAD)
export BASE
echo new > src/version.ts
echo new > tools/extract/new.py
rm tools/extract/old.py
echo new > spec/index.json
echo new > README.md
git add -A
verified=$(git write-tree)
git diff --cached --binary > "$dir/oci-update.patch"
git reset --hard -q HEAD

cat > "$dir/gh" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$*" in
  "auth setup-git") ;;
  "pr list "*)
    while [[ $1 != --head ]]; do shift; done
    if [[ -f "$HOME/${2##*/}" ]]; then cat "$HOME/${2##*/}"; fi ;;
  "pr create "*)
    [[ $* == *" --draft "* ]]
    while [[ $1 != --base ]]; do shift; done
    if [[ $4 == "$BRANCH" ]]; then
      [[ $2 == "${BRANCH%-code}" && $* == *"#2"* ]]
      [[ ! -e $HOME/interrupt ]] || exit 1
      id=3
    else
      [[ $2 == main && $* == *"Closes #1"* && $* == *"boci-oci-stack:"* ]]
      id=2
    fi
    printf '%s\tOPEN\t%s\t%s\n' "$id" "$2" "$(git rev-parse "origin/$4")" >> "$HOME/${4##*/}"
    echo "https://github.com/owner/boci/pull/$id" ;;
  "pr view 3 "*"--json state,"*) echo "OPEN $BRANCH ${BRANCH%-code} $(git rev-parse "origin/$BRANCH")" ;;
  "api --paginate "*"/pulls/3/reviews?"*) echo 42 ;;
  "pr view 3 "*)
    if [[ -f $HOME/stale ]]; then
      cat "$HOME/stale"
      rm "$HOME/stale"
    else
      git rev-parse "origin/$BRANCH"
    fi ;;
  "api --paginate "*"/stacks?"*) cat "$HOME/stacks" ;;
  "api --method POST "*"/stacks "*)
    [[ $* == *"pull_requests[]=2 -F pull_requests[]=3"* ]]
    echo 2,3 >> "$HOME/stacks" ;;
  "api --paginate "*"/issues/3/comments?"*) cat "$HOME/comments" ;;
  "pr comment 3 "*) echo "$*" >> "$HOME/comments" ;;
  *) echo "Unexpected gh call: $*" >&2; exit 1 ;;
esac
STUB
chmod +x "$dir/gh"
touch "$dir/interrupt" "$dir/stacks" "$dir/comments"
if bash "$publish"; then exit 1; fi
rm "$dir/interrupt"
base_sha=$(git rev-parse "origin/$data")
code_sha=$(git rev-parse "origin/$BRANCH")
[[ $(git rev-parse "$code_sha^") == "$base_sha" ]]
[[ $(git rev-parse "$code_sha^{tree}") == "$verified" ]]
[[ $(git diff --name-only HEAD "$base_sha") == $'README.md\nspec/index.json' ]]
[[ $(git diff --name-only "$base_sha" "$code_sha") == $'src/version.ts\ntools/extract/new.py\ntools/extract/old.py' ]]
MODE=resume DATA_PR=2 BASE=$code_sha bash "$publish"
git reset --hard -q HEAD
bash "$publish"
for file in stacks "${data##*/}" "${BRANCH##*/}"; do
  [[ $(wc -l < "$dir/$file") == 1 ]]
done
[[ $(grep -c '@coderabbitai review' "$dir/comments") == 1 ]]

git reset --hard -q HEAD
git checkout --quiet --detach "$code_sha"
echo reviewed > src/version.ts
git diff --binary > "$dir/oci-update.patch"
git restore src/version.ts
MODE=repair REVIEW_ID=41 PR=3 DATA_PR=2 BASE=$code_sha bash "$publish"
[[ $(git rev-parse "origin/$BRANCH") == "$code_sha" ]]
echo "$code_sha" > "$dir/stale"
MODE=repair REVIEW_ID=42 PR=3 DATA_PR=2 BASE=$code_sha bash "$publish"
[[ $(git rev-parse "origin/$data") == "$base_sha" ]]
[[ ! -e $dir/stale ]]
[[ $(git show "origin/$BRANCH:src/version.ts") == reviewed ]]
[[ $(grep -c '@coderabbitai review' "$dir/comments") == 2 ]]

# Exercise the scheduled planner without contacting GitHub or PyPI.
mkdir -p "$dir/scripts" "$dir/spec"
cp "$planner" "$dir/scripts/oci-update.ts"
echo '{"referenceVersion":"3.0.0"}' > "$dir/spec/index.json"
cat > "$dir/pypi.js" <<'STUB'
globalThis.fetch = async () => Response.json({urls:[{yanked:false}]});
STUB
cat > "$dir/gh" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$*" in
  "api repos/oracle/oci-cli/releases/latest") echo '{"tag_name":"4.0.0"}' ;;
  *"/issues?state=all"*) echo '[[{"title":"Update boci for OCI CLI 4.0.0","state":"open","number":1}]]' ;;
  *"/pulls?state=all&head=owner%3Aautomation%2Foci-cli-4.0.0-code&"*)
    if [[ $phase == resume ]]; then echo '[]'; exit; fi
    echo "[{\"number\":3,\"state\":\"$phase\",\"base\":{\"ref\":\"${BRANCH%-code}\"},\"head\":{\"repo\":{\"full_name\":\"owner/boci\"},\"sha\":\"$code_sha\"}}]" ;;
  *"/pulls?state=all&head=owner%3Aautomation%2Foci-cli-4.0.0&"*)
    echo "[{\"number\":2,\"state\":\"open\",\"body\":\"<!-- boci-oci-stack:$base_sha:$code_sha -->\",\"base\":{\"ref\":\"main\"},\"head\":{\"repo\":{\"full_name\":\"owner/boci\"},\"sha\":\"$base_sha\"}}]" ;;
  *"/pulls?state=open"*)
    printf '[[{"number":3,"base":{"ref":"%s"},"head":{"ref":"%s","sha":"%s","repo":{"full_name":"owner/boci"}}}]]' "${BRANCH%-code}" "$BRANCH" "$code_sha" ;;
  *"/issues/3/comments?"*) cat "$HOME/notices" ;;
  *"/pulls/3/reviews?"*) cat "$HOME/reviews" ;;
  *"/pulls/3/comments?"*) cat "$HOME/findings" ;;
  *) echo "Unexpected planner call: $*" >&2; exit 1 ;;
esac
STUB
echo '[[]]' > "$dir/reviews"
echo '[[]]' > "$dir/notices"
export base_sha code_sha GITHUB_OUTPUT="$dir/plan"
for phase in resume open closed; do
  : > "$GITHUB_OUTPUT"
  phase=$phase bun --preload "$dir/pypi.js" "$dir/scripts/oci-update.ts"
  if [[ $phase == closed ]]; then
    [[ ! -s $GITHUB_OUTPUT ]]
    continue
  fi
  grep -qx "branch=$BRANCH" "$GITHUB_OUTPUT"
  grep -qx "base=$code_sha" "$GITHUB_OUTPUT"
  grep -qx "data_pr=2" "$GITHUB_OUTPUT"
  if [[ $phase == open ]]; then
    grep -qx 'mode=request' "$GITHUB_OUTPUT"
    grep -qx 'pr=3' "$GITHUB_OUTPUT"
  else
    grep -qx 'mode=resume' "$GITHUB_OUTPUT"
  fi
done

export GITHUB_EVENT_NAME=pull_request_review REVIEW_BRANCH=$BRANCH REVIEW_PR=3 REVIEW_SHA=$code_sha REVIEW_ID=42 phase=open
plan() {
  : > "$GITHUB_OUTPUT"
  bun "$dir/scripts/oci-update.ts"
}
cat > "$dir/reviews" <<JSON
[[{"id":41,"state":"APPROVED","user":{"login":"coderabbitai[bot]"},"commit_id":"$base_sha","body":""},
  {"id":42,"state":"COMMENTED","user":{"login":"coderabbitai[bot]"},"commit_id":"$code_sha","body":""}]]
JSON
cat > "$dir/findings" <<JSON
[[{"user":{"login":"coderabbitai[bot]"},"commit_id":"$code_sha","pull_request_review_id":42,"body":"Keep retries enabled","path":"src/upload.ts","line":7},
  {"user":{"login":"someone-else"},"commit_id":"$code_sha","pull_request_review_id":42,"body":"untrusted","path":"src/upload.ts","line":7}]]
JSON
plan
grep -qx 'mode=repair' "$GITHUB_OUTPUT"
grep -qx 'review=42' "$GITHUB_OUTPUT"
payload=$(sed -n 's/^payload=//p' "$GITHUB_OUTPUT" | base64 -d)
[[ $payload == *"Keep retries enabled"* && $payload != *"untrusted"* ]]
REVIEW_SHA=$base_sha plan
[[ ! -s $GITHUB_OUTPUT ]]
REVIEW_PR=2 plan
[[ ! -s $GITHUB_OUTPUT ]]
REVIEW_ID=41 plan
[[ ! -s $GITHUB_OUTPUT ]]
echo '[[]]' > "$dir/findings"
plan
grep -qx 'mode=awaiting-approval' "$GITHUB_OUTPUT"
sed -i 's/COMMENTED/CHANGES_REQUESTED/' "$dir/reviews"
plan
grep -qx 'mode=repair' "$GITHUB_OUTPUT"
sed -i 's/CHANGES_REQUESTED/APPROVED/' "$dir/reviews"
plan
grep -qx 'mode=approved' "$GITHUB_OUTPUT"

unset GITHUB_EVENT_NAME REVIEW_ID REVIEW_PR REVIEW_BRANCH REVIEW_SHA
export RETRY_ONLY=true
echo '[[{"user":{"login":"coderabbitai[bot]"},"updated_at":"2020-01-01T00:00:00Z","body":"Review limit reached. Next included review available in 38 minutes."}]]' > "$dir/notices"
plan
[[ ! -s $GITHUB_OUTPUT ]]
echo '[[]]' > "$dir/reviews"
plan
grep -qx 'mode=request' "$GITHUB_OUTPUT"
grep -qx 'retry=1577839080000' "$GITHUB_OUTPUT"
sed -i 's/2020-01-01/2120-01-01/' "$dir/notices"
plan
[[ ! -s $GITHUB_OUTPUT ]]
