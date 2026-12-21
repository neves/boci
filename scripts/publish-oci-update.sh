#!/usr/bin/env bash
set -euo pipefail

comment_once() {
  local marker=$1 body=$2 comments
  comments=$(gh api --paginate "repos/$GITHUB_REPOSITORY/issues/$PR/comments?per_page=100" \
    --jq '.[] | select(.author_association == "OWNER" or .author_association == "MEMBER" or .author_association == "COLLABORATOR") | .body')
  if grep -Fx -- "$marker" <<< "$comments" >/dev/null; then
    return
  fi
  gh pr comment "$PR" --repo "$GITHUB_REPOSITORY" --body "$body"
}

data_branch="automation/oci-cli-$OCI_VERSION"
[[ $BRANCH == "$data_branch-code" ]]
export GIT_AUTHOR_NAME='boci automation' GIT_COMMITTER_NAME='boci automation'
export GIT_AUTHOR_EMAIL='boci-automation@users.noreply.github.com' GIT_COMMITTER_EMAIL='boci-automation@users.noreply.github.com'

# A job retry may find one or both drafts already created.
draft() {
  local head=$1 base=$2 sha=$3 title=$4 body=$5 info url
  info=$(gh pr list --repo "$GITHUB_REPOSITORY" --state all --head "$head" --limit 1 \
    --json number,state,baseRefName,headRefOid --jq '.[0] | select(.) | [.number,.state,.baseRefName,.headRefOid] | @tsv') || return 1
  if [[ -n $info ]]; then
    local number state target oid
    IFS=$'\t' read -r number state target oid <<< "$info"
    [[ $state == OPEN && $target == "$base" && $oid == "$sha" ]] || return 1
    echo "$number"
  else
    url=$(gh pr create --repo "$GITHUB_REPOSITORY" --base "$base" --head "$head" \
      --draft --title "$title" --body "$body") || return 1
    echo "${url##*/}"
  fi
}

stack_prs() {
  local stacks
  [[ $DATA_PR =~ ^[1-9][0-9]*$ && $PR =~ ^[1-9][0-9]*$ ]]
  stacks=$(gh api --paginate -H 'X-GitHub-Api-Version: 2026-03-10' "repos/$GITHUB_REPOSITORY/stacks?per_page=100" \
    --jq '.[] | [.pull_requests[].number] | join(",")')
  if ! grep -Fxq "$DATA_PR,$PR" <<< "$stacks"; then
    gh api --method POST -H 'X-GitHub-Api-Version: 2026-03-10' "repos/$GITHUB_REPOSITORY/stacks" \
      -F "pull_requests[]=$DATA_PR" -F "pull_requests[]=$PR" --silent
  fi
}

if [[ $MODE == repair ]]; then
  [[ $REVIEW_ID =~ ^[1-9][0-9]*$ && $BASE =~ ^[a-f0-9]{40}$ ]]
  head=$(gh pr view "$PR" --repo "$GITHUB_REPOSITORY" --json state,headRefName,baseRefName,headRefOid \
    --jq '[.state,.headRefName,.baseRefName,.headRefOid] | join(" ")')
  latest=$(gh api --paginate "repos/$GITHUB_REPOSITORY/pulls/$PR/reviews?per_page=100" \
    --jq ".[] | select(.user.login == \"coderabbitai[bot]\" and .commit_id == \"$BASE\" and (.state == \"COMMENTED\" or .state == \"CHANGES_REQUESTED\" or .state == \"APPROVED\")) | .id" | tail -1)
  if [[ $head != "OPEN $BRANCH $data_branch $BASE" || $latest != "$REVIEW_ID" ]]; then
    echo 'The PR or its review changed during verification. Discarding stale edits.'
    exit 0
  fi
fi

case "$MODE" in
  prepare|repair)
    patch="$RUNNER_TEMP/oci-update.patch"
    if [[ ! -s $patch ]]; then
      if [[ $MODE == repair ]]; then
        comment_once "<!-- boci-oci-review-no-change:$BASE:$REVIEW_ID -->" \
          "$(printf 'No verified correction was produced. The review remains open.\n\n<!-- boci-oci-review-no-change:%s:%s -->' "$BASE" "$REVIEW_ID")"
        exit
      fi
      exit 1
    fi
    git apply --cached "$patch"
    while IFS= read -r -d '' file; do
      if [[ $MODE == repair && $file != src/*.ts ]]; then
        echo "Unexpected repair path: $file" >&2
        exit 1
      fi
      case "$file" in
        src/*|spec/*.json|tools/extract/*|.agents/skills/fuzzing/SKILL.md|test/parity/*|test/unit/*|test/fixtures/*|README.md|CONTRIBUTING.md|AGENTS.md|PLAN.md|DIVERGENCES.md|CHANGELOG.md|mise.toml|site/index.html|bench/bench.ts|scripts/live-parity.ts|scripts/*-baseline.json) ;;
        *) printf 'Unexpected update path: %s\n' "$file" >&2; exit 1 ;;
      esac
    done < <(git diff --cached --no-renames --name-only -z)
    verified=$(git write-tree)
    gh auth setup-git
    if [[ $MODE == prepare ]]; then
      # Keep every TypeScript and Python change, including deletions, in the top layer.
      git reset --quiet HEAD -- '*.ts' '*.py'
      data_tree=$(git write-tree)
      [[ $data_tree != "$verified" && $data_tree != "$(git rev-parse HEAD^{tree})" ]]
      remote=$(git ls-remote origin "refs/heads/$data_branch" "refs/heads/$BRANCH")
      if [[ -z $remote ]]; then
        data_sha=$(git commit-tree "$data_tree" -p "$BASE" -m "Refresh OCI CLI $OCI_VERSION reference data and documentation")
        BASE=$(git commit-tree "$verified" -p "$data_sha" -m "Update boci for OCI CLI $OCI_VERSION")
        git push --atomic origin "$data_sha:refs/heads/$data_branch" "$BASE:refs/heads/$BRANCH"
      else
        git fetch --no-tags origin "refs/heads/$data_branch:refs/remotes/origin/$data_branch" "refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"
        data_sha=$(git rev-parse "origin/$data_branch")
        BASE=$(git rev-parse "origin/$BRANCH")
        [[ $(git rev-parse "$data_sha^{tree}") == "$data_tree" &&
           $(git rev-parse "$BASE^{tree}") == "$verified" &&
           $(git rev-parse "$BASE^") == "$data_sha" ]]
      fi
      DATA_PR=$(draft "$data_branch" main "$data_sha" "[1/2] Refresh OCI CLI $OCI_VERSION reference data and docs" \
        "$(printf 'The generated data, configuration and docs need the code PR on `%s`. Automation merges that PR here after CodeRabbit approval and passing checks, then waits for combined CI before merging into main. Base checks alone may fail.\n\nCloses #%s\n\n<!-- boci-oci-stack:%s:%s -->' "$BRANCH" "$ISSUE" "$data_sha" "$BASE")")
    else
      BASE=$(git commit-tree "$verified" -p "$BASE" -m "Apply CodeRabbit findings for OCI $OCI_VERSION")
      git push origin "$BASE:refs/heads/$BRANCH"
    fi
    ;;
esac

if [[ $MODE == prepare || $MODE == resume ]]; then
  test "$(git ls-remote origin "refs/heads/$BRANCH" | cut -f1)" = "$BASE"
  PR=$(draft "$BRANCH" "$data_branch" "$BASE" "[2/2] Update boci for OCI CLI $OCI_VERSION" \
    "Review the TypeScript and Python changes here. Full offline verification and lint passed on the combined tree. Automation merges this PR into #$DATA_PR once CodeRabbit approves this commit and all checks pass. It then waits for fresh checks on #$DATA_PR before merging into main. Tracks #$ISSUE.")
fi

# GitHub can return the previous PR head briefly after accepting a push.
for delay in 0 1 2 4 8 16; do
  if ((delay)); then sleep "$delay"; fi
  actual=$(gh pr view "$PR" --repo "$GITHUB_REPOSITORY" --json headRefOid --jq .headRefOid)
  if [[ $actual == "$BASE" ]]; then break; fi
  echo "Waiting for PR #$PR to reflect $BASE (currently $actual)."
done
if [[ $actual != "$BASE" ]]; then
  echo "PR #$PR does not match the verified commit. Skipping review request." >&2
  exit 1
fi
stack_prs
review_key="$BASE${RETRY:+:$RETRY}"
comment_once "<!-- boci-oci-review:$review_key -->" \
  "$(printf '@coderabbitai review\n\n<!-- boci-oci-review:%s -->' "$review_key")"
