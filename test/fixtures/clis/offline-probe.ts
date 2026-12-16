// Stand-in CLI for offline-isolation tests: prints the identity and transport
// environment it inherited, then tries to fetch the URL in argv[0]. A local
// capture proxy stands in for an escaped external destination, so a leak is
// observed without any real external I/O.
const [url] = Bun.argv.slice(2);
const configPath =
  process.env.OCI_CLI_CONFIG_FILE ?? `${process.env.HOME}/.oci/config`;
const tenancy = await Bun.file(configPath)
  .text()
  .then((config) => /^tenancy=(.*)$/m.exec(config)?.[1] ?? "")
  .catch(() => "<unreadable>");
let fetchResult = "skipped";
if (url) {
  try {
    const res = await fetch(url);
    fetchResult = `ok:${res.status}:${await res.text()}`;
  } catch {
    fetchResult = "error";
  }
}
process.stdout.write(
  `${JSON.stringify({
    home: process.env.HOME,
    userProfile: process.env.USERPROFILE,
    configFile: process.env.OCI_CLI_CONFIG_FILE,
    profile: process.env.OCI_CLI_PROFILE,
    httpsProxy: process.env.HTTPS_PROXY,
    allProxy: process.env.ALL_PROXY,
    noProxy: process.env.NO_PROXY,
    caBundle: process.env.REQUESTS_CA_BUNDLE,
    browser: process.env.BROWSER,
    tenancy,
    fetchResult,
  })}\n`,
);
