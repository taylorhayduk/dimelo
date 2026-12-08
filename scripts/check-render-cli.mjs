// Preflight for `npm run dev:workflows`: is the Render CLI installed, and new
// enough for `render workflows dev`? Prints install steps instead of
// "render: command not found".
import { spawnSync } from "node:child_process";

const MIN = [2, 35, 0]; // Workflows local dev requires Render CLI 2.35.0+ (render.com/docs/workflows)

const install = {
  darwin: "brew update && brew install render",
  win32: "winget install render.cli",
  linux: "curl -fsSL https://raw.githubusercontent.com/render-oss/cli/refs/heads/main/bin/install.sh | sh",
}[process.platform] ?? "see https://render.com/docs/cli";

const res = spawnSync("render", ["--version"], { encoding: "utf8", shell: process.platform === "win32" });

if (res.error?.code === "ENOENT" || (process.platform === "win32" && res.status !== 0 && !res.stdout)) {
  console.error(`The Render CLI isn't installed, and \`render workflows dev\` needs it (version ${MIN.join(".")} or later).

  Install it:  ${install}
  Then rerun:  npm run dev:workflows

More: https://render.com/docs/cli`);
  process.exit(1);
}

const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
const match = out.match(/(\d+)\.(\d+)\.(\d+)/);
if (!match) {
  console.warn(`Couldn't read the Render CLI version from \`render --version\`. Continuing; if \`render workflows dev\` fails, upgrade to ${MIN.join(".")}+.`);
  process.exit(0);
}

const version = match.slice(1, 4).map(Number);
const i = version.findIndex((v, j) => v !== MIN[j]);
const tooOld = i !== -1 && version[i] < MIN[i];
if (tooOld) {
  const upgrade = process.platform === "darwin" ? "brew update && brew upgrade render" : install;
  console.error(`Render CLI ${version.join(".")} is too old for \`render workflows dev\` (needs ${MIN.join(".")}+).

  Upgrade it:  ${upgrade}`);
  process.exit(1);
}
