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

case "$MODE" in
  request-fix)
    test "$(gh pr view "$PR" --repo "$GITHUB_REPOSITORY" --json headRefOid --jq .headRefOid)" = "$BASE"
    comment_once "<!-- boci-oci-fix:$BASE -->" \
      "$(printf '@coderabbitai fix comments\n\n<!-- boci-oci-fix:%s -->' "$BASE")"
    exit
    ;;
  limit)
    comment_once "<!-- boci-oci-review-limit:$BASE -->" \
      "$(printf 'Automatic corrections reached the three-round limit. Maintainer review is needed.\n\n<!-- boci-oci-review-limit:%s -->' "$BASE")"
    exit
    ;;
  prepare|repair)
    patch="$RUNNER_TEMP/oci-update.patch"
    if [[ ! -s $patch ]]; then
      if [[ $MODE == repair ]]; then
        comment_once "<!-- boci-oci-review-no-change:$BASE -->" \
          "$(printf 'No automatic correction was made. Maintainer review is needed.\n\n<!-- boci-oci-review-no-change:%s -->' "$BASE")"
        exit
      fi
      exit 1
    fi
    git apply --cached "$patch"
    while IFS= read -r -d '' file; do
      case "$file" in
        src/*|spec/*.json|tools/extract/*|.agents/skills/fuzzing/SKILL.md|test/parity/*|test/unit/*|test/fixtures/*|README.md|CONTRIBUTING.md|AGENTS.md|PLAN.md|DIVERGENCES.md|CHANGELOG.md|mise.toml|site/index.html|bench/bench.ts|scripts/live-parity.ts|scripts/*-baseline.json) ;;
        *) printf 'Unexpected update path: %s\n' "$file" >&2; exit 1 ;;
      esac
    done < <(git diff --cached --no-renames --name-only -z)
    if [[ $MODE == prepare ]]; then
      title="Update boci for OCI CLI $OCI_VERSION"
    else
      title="Apply CodeRabbit findings for OCI $OCI_VERSION"
    fi
    git -c user.name='boci automation' -c user.email='boci-automation@users.noreply.github.com' commit -m "$title"
    gh auth setup-git
    remote=$(git ls-remote origin "refs/heads/$BRANCH")
    if [[ $MODE == prepare && -n $remote ]]; then
      git fetch --no-tags origin "$BRANCH"
      git diff --quiet HEAD FETCH_HEAD
      BASE=$(git rev-parse FETCH_HEAD)
    else
      git push origin "HEAD:refs/heads/$BRANCH"
      BASE=$(git rev-parse HEAD)
    fi
    if [[ $MODE == prepare ]]; then
      url=$(gh pr create --repo "$GITHUB_REPOSITORY" --base main --head "$BRANCH" \
        --draft --title "$title" \
        --body "$(printf 'Updates the pinned Reference CLI to %s.\n\nFull offline verification and lint passed.\n\nCloses #%s' "$OCI_VERSION" "$ISSUE")")
      PR=${url##*/}
    fi
    ;;
esac

test "$(gh pr view "$PR" --repo "$GITHUB_REPOSITORY" --json headRefOid --jq .headRefOid)" = "$BASE"
comment_once "<!-- boci-oci-review:$BASE -->" \
  "$(printf '@coderabbitai review\n\n<!-- boci-oci-review:%s -->' "$BASE")"
