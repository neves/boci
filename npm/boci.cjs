// npm selects the native package via os, cpu and libc. Resolve its entry point
// without depending on the package name, binary filename or node_modules layout.
const { spawnSync } = require("node:child_process");
const {
  copyFileSync,
  linkSync,
  mkdtempSync,
  renameSync,
  rmSync,
} = require("node:fs");
const { join } = require("node:path");
const { bin, optionalDependencies, version } = require("./package.json");

function resolveBinary() {
  const installed = [];
  for (const [name, expected] of Object.entries(optionalDependencies)) {
    try {
      const pkg = require(`${name}/package.json`);
      if (
        pkg.version === expected &&
        pkg.os.includes(process.platform) &&
        pkg.cpu.includes(process.arch)
      )
        installed.push({ path: require.resolve(name), libc: pkg.libc });
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  if (installed.length === 1) return installed[0].path;
  // Older clients may ignore the libc constraint and install both variants.
  if (installed.length > 1 && process.platform === "linux") {
    const libc = process.report.getReport().header.glibcVersionRuntime
      ? "glibc"
      : "musl";
    const match = installed.find((pkg) => pkg.libc.includes(libc));
    if (match) return match.path;
  }
  throw new Error(
    `no matching binary for ${process.platform}/${process.arch}. Reinstall with npm install -g --include=optional boci-cli@${version}`,
  );
}

// Run before npm generates Windows shims. Other managers may already have
// generated shims that expect the Node fallback to remain in place.
function install() {
  const agent = process.env.npm_config_user_agent;
  // Bun on Windows records the script interpreter in its shim before this
  // hook runs. Keep the script so the shim never feeds a PE binary to Bun.
  if (agent?.startsWith("bun/") && process.platform === "win32") return;
  if (!/^(npm|bun)\//.test(agent)) return;
  const binary = resolveBinary();
  const dir = mkdtempSync(join(__dirname, ".boci-"));
  try {
    const temp = join(dir, bin.boci);
    try {
      linkSync(binary, temp);
    } catch {
      copyFileSync(binary, temp);
    }
    renameSync(temp, join(__dirname, bin.boci));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    install();
  } catch (error) {
    console.warn(`boci: using the Node.js launcher (${error.message})`);
  }
}

exports.run = function run() {
  try {
    const result = spawnSync(resolveBinary(), process.argv.slice(2), {
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    if (result.signal) process.kill(process.pid, result.signal);
    process.exitCode = result.status ?? 1;
  } catch (error) {
    console.error(`boci: ${error.message}`);
    process.exitCode = 1;
  }
};
