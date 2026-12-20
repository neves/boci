import { appendFile } from "node:fs/promises";
import index from "../spec/index.json" with { type: "json" };

const repository = process.env.GITHUB_REPOSITORY;
const output = process.env.GITHUB_OUTPUT;
if (!repository || !output)
  throw new Error("Run this script in GitHub Actions.");

const stableVersion = /^\d+\.\d+\.\d+$/;
const reviewer = "coderabbitai[bot]";
const reviewEvent = process.env.GITHUB_EVENT_NAME === "pull_request_review";

async function api<T>(path: string): Promise<T> {
  return Bun.$`gh api ${path}`.quiet().json();
}

async function pages<T>(path: string): Promise<T[]> {
  const result: T[][] = await Bun.$`gh api --paginate --slurp ${path}`
    .quiet()
    .json();
  return result.flat();
}

function compareVersion(left: string, right: string): number {
  const parts = right.split(".").map(Number);
  for (const [i, part] of left.split(".").entries()) {
    const diff = Number(part) - (parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

type Release = { tag_name: string; html_url: string };
type Issue = { number: number; title: string; state: string; body: string };
type Pull = {
  number: number;
  state: string;
  body: string | null;
  base: { ref: string };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
};
type Review = {
  id: number;
  body: string;
  commit_id: string;
  state: string;
  user: { login: string };
};
type Finding = {
  path: string;
  line: number | null;
  body: string;
  commit_id: string;
  pull_request_review_id: number;
  user: { login: string };
};

type ReviewNotice = {
  author_association: string;
  user: { login: string };
  body: string;
  updated_at: string;
};

async function quotaRetry() {
  const pulls = await pages<Pull>(
    `repos/${repository}/pulls?state=open&per_page=100`,
  );
  for (const pull of pulls) {
    if (
      pull.head.repo?.full_name !== repository ||
      !/^automation\/oci-cli-\d+\.\d+\.\d+$/.test(pull.base.ref) ||
      pull.head.ref !== `${pull.base.ref}-code`
    )
      continue;
    const notices = await pages<ReviewNotice>(
      `repos/${repository}/issues/${pull.number}/comments?per_page=100`,
    );
    const notice = notices
      .filter(
        (n) =>
          n.user.login === reviewer && /review limit reached/i.test(n.body),
      )
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
    if (!notice) continue;
    const wait =
      /next included review available in (\d+) (minute|hour|day)/i.exec(
        notice.body,
      );
    const units = new Map([
      ["day", 86400],
      ["hour", 3600],
      ["minute", 60],
    ]);
    const seconds = wait
      ? Number(wait[1]) * (units.get(wait[2]?.toLowerCase() ?? "") ?? 3600)
      : 3600;
    const reset = Date.parse(notice.updated_at) + seconds * 1000;
    if (
      !Number.isFinite(reset) ||
      Date.now() < reset ||
      notices.some(
        (n) =>
          ["OWNER", "MEMBER", "COLLABORATOR"].includes(n.author_association) &&
          n.body.includes(`<!-- boci-oci-review:${pull.head.sha}:${reset} -->`),
      )
    )
      continue;
    const reviews = await pages<Review>(
      `repos/${repository}/pulls/${pull.number}/reviews?per_page=100`,
    );
    if (
      reviews.some(
        (r) =>
          r.user.login === reviewer &&
          r.commit_id === pull.head.sha &&
          ["COMMENTED", "CHANGES_REQUESTED", "APPROVED"].includes(r.state),
      )
    )
      continue;
    return { branch: pull.head.ref, sha: pull.head.sha, reset };
  }
}

const retryOnly = process.env.RETRY_ONLY === "true";
const retry = retryOnly ? await quotaRetry() : undefined;
if (retryOnly && !retry) process.exit(0);
const release =
  reviewEvent || retry
    ? undefined
    : await api<Release>("repos/oracle/oci-cli/releases/latest");
const version = release
  ? release.tag_name.replace(/^v/, "")
  : /^automation\/oci-cli-(\d+\.\d+\.\d+)-code$/.exec(
      retry?.branch ?? process.env.REVIEW_BRANCH ?? "",
    )?.[1];
if (
  !version ||
  !stableVersion.test(version) ||
  !stableVersion.test(index.referenceVersion)
) {
  throw new Error("Expected a stable OCI CLI version of the form X.Y.Z.");
}
if (compareVersion(version, index.referenceVersion) <= 0) process.exit(0);

if (release) {
  const packageInfo = await fetch(
    `https://pypi.org/pypi/oci-cli/${version}/json`,
    {
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (packageInfo.status === 404) {
    console.log(`Waiting for OCI CLI ${version} on PyPI.`);
    process.exit(0);
  }
  if (!packageInfo.ok) throw new Error(`PyPI returned ${packageInfo.status}.`);
  const published = await packageInfo.json();
  if (
    typeof published !== "object" ||
    published === null ||
    !("urls" in published) ||
    !Array.isArray(published.urls)
  )
    throw new Error("Invalid PyPI release metadata.");
  if (
    !published.urls.some(
      (file: unknown) =>
        typeof file === "object" &&
        file !== null &&
        "yanked" in file &&
        file.yanked === false,
    )
  )
    process.exit(0);
}

const title = `Update boci for OCI CLI ${version}`;
let issue = (
  await pages<Issue & { pull_request?: object }>(
    `repos/${repository}/issues?state=all&per_page=100`,
  )
).find((item) => !item.pull_request && item.title === title);
if (!issue && release) {
  issue =
    await Bun.$`gh api --method POST ${`repos/${repository}/issues`} -f title=${title} -f body=${[
      `Update the Reference CLI from ${index.referenceVersion} to ${version}.`,
      release.html_url,
      `Automation: https://github.com/${repository}/actions/workflows/oci-update.yml`,
    ].join("\n\n")}`
      .quiet()
      .json();
}
if (!issue || issue.state !== "open") process.exit(0);

const dataBranch = `automation/oci-cli-${version}`;
const branch = `${dataBranch}-code`;
const owner = repository.split("/")[0];
async function latestPull(head: string) {
  const [pull] = await api<Pull[]>(
    `repos/${repository}/pulls?state=all&head=${encodeURIComponent(`${owner}:${head}`)}&sort=created&direction=desc&per_page=1`,
  );
  if (pull && pull.head.repo?.full_name !== repository)
    throw new Error("The update branch must belong to this repository.");
  return pull;
}

const [data, pr] = await Promise.all([
  latestPull(dataBranch),
  latestPull(branch),
]);
if (
  (data && (data.state !== "open" || data.base.ref !== "main")) ||
  (pr && (!data || pr.state !== "open" || pr.base.ref !== dataBranch))
) {
  console.log(
    "The upgrade stack was closed or retargeted. Leaving it unchanged.",
  );
  process.exit(0);
}
if (
  reviewEvent &&
  (!pr ||
    String(pr.number) !== process.env.REVIEW_PR ||
    pr.head.sha !== process.env.REVIEW_SHA)
) {
  console.log("Ignoring a review for an outdated upgrade head.");
  process.exit(0);
}
if (retry && pr?.head.sha !== retry.sha) process.exit(0);
const pending = data?.body?.match(
  /^<!-- boci-oci-stack:([a-f0-9]{40}):([a-f0-9]{40}) -->$/m,
);
if (data && !pr && pending?.[1] !== data.head.sha) {
  console.log(
    "No matching pending code branch. Leaving the existing PR unchanged.",
  );
  process.exit(0);
}
const target = {
  version,
  branch,
  issue: issue.number,
  dataPr: data?.number ?? 0,
  pr: pr?.number ?? 0,
  base: pr?.head.sha ?? pending?.[2] ?? process.env.GITHUB_SHA,
};
let findings: { location: string; body: string }[] = [];
let mode = data ? "resume" : "prepare";

let reviewId = 0;
if (pr) {
  const reviews = (
    await pages<Review>(
      `repos/${repository}/pulls/${pr.number}/reviews?per_page=100`,
    )
  ).filter(
    (item) =>
      item.user.login === reviewer &&
      item.commit_id === pr.head.sha &&
      ["COMMENTED", "APPROVED", "CHANGES_REQUESTED"].includes(item.state),
  );
  const latest = reviews.at(-1);
  if (reviewEvent && (!latest || String(latest.id) !== process.env.REVIEW_ID)) {
    console.log("Ignoring a superseded or unrelated review.");
    process.exit(0);
  }
  if (retry && latest) process.exit(0);
  if (!latest) {
    mode = "request";
  } else if (latest.state === "APPROVED") {
    mode = "approved";
  } else {
    reviewId = latest.id;
    const comments = await pages<{ body: string; author_association: string }>(
      `repos/${repository}/issues/${pr.number}/comments?per_page=100`,
    );
    if (
      comments.some(
        (comment) =>
          ["OWNER", "MEMBER", "COLLABORATOR"].includes(
            comment.author_association,
          ) &&
          comment.body
            .split("\n")
            .includes(
              `<!-- boci-oci-review-no-change:${pr.head.sha}:${reviewId} -->`,
            ),
      )
    ) {
      console.log(
        "No verified correction for this review. Waiting for new feedback.",
      );
      process.exit(0);
    }
    const ids = new Set(
      reviews
        .slice(reviews.findLastIndex((r) => r.state === "APPROVED") + 1)
        .map((r) => r.id),
    );
    findings = (
      await pages<Finding>(
        `repos/${repository}/pulls/${pr.number}/comments?per_page=100`,
      )
    )
      .filter(
        (item) =>
          item.user.login === reviewer &&
          item.commit_id === pr.head.sha &&
          ids.has(item.pull_request_review_id),
      )
      .map((item) => ({
        location: `${item.path}:${item.line ?? 0}`,
        body: item.body,
      }));
    if (
      latest.state === "CHANGES_REQUESTED" ||
      /outside diff range comments|nitpick comments|actionable comments|actionable-findings-layout/i.test(
        latest.body,
      )
    ) {
      findings.push({ location: "Review summary", body: latest.body });
    }
    mode = findings.length ? "repair" : "awaiting-approval";
  }
}

const payload = Buffer.from(
  JSON.stringify({ ...target, mode, findings }),
).toString("base64");
if (payload.length > 90_000)
  throw new Error("Review exceeds the automatic repair limit.");
await appendFile(
  output,
  `mode=${mode}\nversion=${version}\nbranch=${branch}\ndata_pr=${target.dataPr}\nissue=${target.issue}\npr=${target.pr}\nreview=${reviewId}\nretry=${retry?.reset ?? ""}\nbase=${target.base}\npayload=${payload}\n`,
);
console.log(
  `OCI CLI ${version}: ${mode} (issue #${target.issue}${pr ? `, PR #${pr.number}` : ""}).`,
);
