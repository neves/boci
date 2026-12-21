type Ref = { ref: string; sha: string; repo: { full_name: string } | null };
type Pull = {
  number: number;
  node_id: string;
  state: string;
  body: string | null;
  draft: boolean;
  head: Ref;
  base: Ref;
  merged_at: string | null;
  merge_commit_sha: string | null;
};
type Review = { user: { login: string }; state: string; commit_id: string };
type Stack = { number: number; pull_requests: { number: number }[] };
type Commit = { tree: { sha: string }; parents: { sha: string }[] };
type Check = {
  name: string;
  status: string;
  conclusion: string | null;
  app: { slug: string } | null;
};

const required = [
  "agent-instructions",
  "lint",
  "pack",
  "build-binaries / build (ubuntu-24.04, bun-linux-x64)",
  "build-binaries / build (ubuntu-24.04-arm, bun-linux-arm64)",
  "build-binaries / build (ubuntu-24.04, bun-linux-x64-musl)",
  "build-binaries / build (ubuntu-24.04-arm, bun-linux-arm64-musl)",
  "build-binaries / build (macos-26-intel, bun-darwin-x64)",
  "build-binaries / build (macos-26, bun-darwin-arm64)",
  "build-binaries / build (windows-latest, bun-windows-x64)",
  ...["ubuntu-latest", "macos-26", "windows-latest"].map(
    (os) => `verify (${os})`,
  ),
  ...["ubuntu-latest", "macos-26-intel", "windows-latest"].map(
    (os) => `install (${os})`,
  ),
];

async function read<T>(path: string): Promise<T> {
  return Bun.$`gh api -H 'X-GitHub-Api-Version: 2026-03-10' ${path}`
    .quiet()
    .json();
}

async function pages<T>(path: string): Promise<T[]> {
  const result: T[][] =
    await Bun.$`gh api --paginate --slurp -H 'X-GitHub-Api-Version: 2026-03-10' ${path}`
      .quiet()
      .json();
  return result.flat();
}

async function write(path: string, method: string, body: object) {
  const token = process.env.OCI_UPDATE_TOKEN;
  if (!token) throw new Error("Missing OCI_UPDATE_TOKEN");
  const input = Buffer.from(JSON.stringify(body));
  const result =
    await Bun.$`gh api -H 'X-GitHub-Api-Version: 2026-03-10' -X ${method} ${path} --input - < ${input}`
      .env({ ...process.env, GH_TOKEN: token })
      .quiet();
  if (method === "PUT" && result.json().merged !== true)
    throw new Error("GitHub did not confirm the merge.");
}

async function green(repo: string, sha: string) {
  const [runs, status] = await Promise.all([
    read<{ total_count: number; check_runs: Check[] }>(
      `${repo}/commits/${sha}/check-runs?filter=latest&per_page=100`,
    ),
    read<{ total_count: number; state: string }>(
      `${repo}/commits/${sha}/status`,
    ),
  ]);
  if (status.total_count && status.state !== "success") return false;
  if (runs.total_count !== runs.check_runs.length) return false;
  const passed = new Set<string>();
  for (const check of runs.check_runs) {
    if (check.status !== "completed") return false;
    if (check.conclusion === "success") {
      if (check.app?.slug === "github-actions") passed.add(check.name);
    } else if (
      check.conclusion !== "skipped" &&
      check.conclusion !== "neutral"
    ) {
      return false;
    }
  }
  return required.every((name) => passed.has(name));
}

async function approved(repo: string, code: Pull) {
  const reviews = await pages<Review>(
    `${repo}/pulls/${code.number}/reviews?per_page=100`,
  );
  const latest = reviews
    .filter(
      (r) =>
        r.user.login === "coderabbitai[bot]" &&
        r.commit_id === code.head.sha &&
        ["APPROVED", "COMMENTED", "CHANGES_REQUESTED", "DISMISSED"].includes(
          r.state,
        ),
    )
    .at(-1);
  return latest?.state === "APPROVED";
}

async function advance(repository: string, data: Pull) {
  const repo = "repos/" + repository;
  const marker = data.body?.match(
    /^<!-- boci-oci-stack:([a-f0-9]{40}):([a-f0-9]{40}) -->$/m,
  );
  if (
    data.state !== "open" ||
    !marker ||
    data.head.repo?.full_name !== repository ||
    data.base.ref !== "main" ||
    !/^automation\/oci-cli-\d+\.\d+\.\d+$/.test(data.head.ref)
  )
    return;
  const branch = data.head.ref + "-code";
  const owner = repository.split("/")[0];
  const [code] = await read<Pull[]>(
    `${repo}/pulls?state=all&head=${encodeURIComponent(owner + ":" + branch)}&sort=created&direction=desc&per_page=1`,
  );
  if (
    !code ||
    code.head.repo?.full_name !== repository ||
    code.head.ref !== branch ||
    code.base.ref !== data.head.ref
  )
    return;
  const merged = code.state === "closed" && !!code.merged_at;
  if (
    merged
      ? code.merge_commit_sha !== data.head.sha
      : code.state !== "open" ||
        data.head.sha !== marker[1] ||
        code.base.sha !== data.head.sha
  )
    return;
  if (!(await approved(repo, code))) return;
  const target = merged ? data : code;
  const sha = target.head.sha;
  if (!(await green(repo, sha))) return;
  if (merged) {
    const [combined, reviewed] = await Promise.all([
      read<Commit>(`${repo}/git/commits/${sha}`),
      read<Commit>(`${repo}/git/commits/${code.head.sha}`),
    ]);
    if (
      combined.tree.sha !== reviewed.tree.sha ||
      combined.parents[0]?.sha !== marker[1] ||
      combined.parents[1]?.sha !== code.head.sha
    )
      return;
  } else {
    const initial = await read<Commit>(`${repo}/git/commits/${marker[2]}`);
    if (initial.parents[0]?.sha !== data.head.sha) return;
    if (marker[2] !== sha) {
      const comparison = await read<{ status: string }>(
        `${repo}/compare/${marker[2]}...${sha}?per_page=1`,
      );
      if (comparison.status !== "ahead") return;
    }
    const stacks = await pages<Stack>(`${repo}/stacks?per_page=100`);
    const stack = stacks.find((s) =>
      s.pull_requests.some(
        (p) => p.number === code.number || p.number === data.number,
      ),
    );
    if (stack) {
      if (
        stack.pull_requests.map((p) => p.number).join(",") !==
        `${data.number},${code.number}`
      )
        return;
      await write(`${repo}/stacks/${stack.number}/unstack`, "POST", {});
    }
  }
  if (target.draft) {
    await write("graphql", "POST", {
      query:
        "mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{id}}}",
      variables: { id: target.node_id },
    });
  }
  const fresh = await read<Pull>(`${repo}/pulls/${target.number}`);
  if (
    fresh.draft ||
    fresh.state !== "open" ||
    fresh.head.sha !== sha ||
    fresh.head.ref !== target.head.ref ||
    fresh.head.repo?.full_name !== repository ||
    fresh.base.ref !== target.base.ref ||
    fresh.base.sha !== target.base.sha ||
    !(await approved(repo, code)) ||
    !(await green(repo, sha))
  )
    return;
  await write(`${repo}/pulls/${target.number}/merge`, "PUT", {
    sha,
    merge_method: "merge",
  });
  console.log(`Merged #${target.number} at ${sha} into ${target.base.ref}.`);
}

const repository = process.env.GITHUB_REPOSITORY;
if (!repository) throw new Error("Missing GITHUB_REPOSITORY");
const pulls = await pages<Pull>(
  `repos/${repository}/pulls?state=open&base=main&per_page=100`,
);
for (const pull of pulls) await advance(repository, pull);
