#!/usr/bin/env bash
# Keep the report available even on forks without Issues or label permissions.
set -euo pipefail
export GH_REPO="${GITHUB_REPOSITORY:?}"
title="$1"
body="$2"
{
  echo "### Merge Conflicts Detected"
  echo
  cat "$body"
  echo
} >> "$GITHUB_STEP_SUMMARY"

if [[ "$(gh api "repos/$GH_REPO" --jq '.has_issues')" != true ]]; then
  echo "::error::Upstream merge hit conflicts. Issues unavailable on $GH_REPO. See the job summary and resolve with ForkSync."
  exit 1
fi

# Match by title even if label creation failed during a previous run.
number="$(gh issue list --state open --limit 100 --json number,title |
  ISSUE_TITLE="$title" node -e '
    const items = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const found = items.find(item => item.title === process.env.ISSUE_TITLE);
    if (found) process.stdout.write(String(found.number));
  ')"
if [[ -n "$number" ]]; then
  gh issue edit "$number" --body-file "$body"
  url="$(gh issue view "$number" --json url --jq '.url')"
else
  url="$(gh issue create --title "$title" --body-file "$body")"
fi
echo "Conflict details recorded at: $url" >> "$GITHUB_STEP_SUMMARY"

# Tagging is optional. Never retry issue creation when only the label failed.
if ! gh api "repos/$GH_REPO/labels/upstream-sync" >/dev/null 2>&1; then
  gh label create upstream-sync --color 1d76db --description "Upstream minor release merge tracking" ||
    echo "::warning::Cannot create the upstream-sync label."
fi
gh issue edit "$url" --add-label upstream-sync ||
  echo "::warning::Could not label the tracking issue. Details are saved at $url."

echo "::error::Upstream merge hit conflicts. See tracking issue: $url"
exit 1
