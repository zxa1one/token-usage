import { version, personalBuild } from "../../../package.json";

const repo = "zxa1one/token-usage";
const currentTag = `v${version}-personal.${personalBuild}`;

// Match the personal installer tag format. The upstream version alone can stay
// unchanged across multiple Personal builds.
function versionParts(tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)-personal\.(\d+)$/.exec(tag);
  if (!match) throw new Error("Invalid Token usage release tag");
  return match.slice(1).map(Number);
}

export async function checkPersonalUpdate() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      signal: controller.signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Token usage release check failed");
    const { tag_name: tag } = await response.json();
    const current = versionParts(currentTag);
    const latest = versionParts(tag);
    const diff = latest.findIndex((part, i) => part !== current[i]);
    if (diff === -1 || latest[diff] < current[diff]) return null;
    return { tag, url: `https://github.com/${repo}/releases/tag/${tag}` };
  } finally {
    clearTimeout(timeout);
  }
}
