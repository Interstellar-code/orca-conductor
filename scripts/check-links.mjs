import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

// Keep the line numbers and allow a closing fence only of the same kind and at least the opening length.
function markdown(file) {
  let fence;
  return readFileSync(file, "utf8").split(/\r?\n/).map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      return "";
    }
    if (marker && (marker[1][0] === "~" || !marker[2].includes("`"))) {
      fence = marker[1];
      return "";
    }
    return line;
  });
}

const inlineLink = /!?\[(?:\\.|\[[^\]]*\]|[^\]\\])*\]\(\s*(?:<([^<>\n]*)>|((?:\\.|\([^()]*\)|[^\s()\\])*))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const unescape = value => value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g, "$1");

function headings(lines) {
  const anchors = new Set();
  const next = new Map();
  for (const [i, line] of lines.entries()) {
    for (const match of line.matchAll(/<a\b[^>]*\b(?:name|id)=["']([^"']+)["'][^>]*>/gi)) anchors.add(match[1]);
    const atx = /^ {0,3}#{1,6}(?:[ \t]+(.*)|$)/.exec(line);
    const text = atx ? (atx[1] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "") :
      /^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[i + 1] ?? "") && /^ {0,3}\S/.test(line) ? line : null;
    if (text === null) continue;
    const slug = unescape(text.replace(inlineLink, match => match.slice(match.startsWith("!") ? 2 : 1, match.indexOf("](")))
      .replace(/<[^>]*>/g, "").replace(/[\*~`]/g, "")).trim().toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replace(/ /g, "-");
    let id = slug;
    let n = next.get(slug) ?? 0;
    while (anchors.has(id)) id = `${slug}-${++n}`;
    next.set(slug, n);
    anchors.add(id);
  }
  return anchors;
}

function broken(root, source, target, cache) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) return false;
  const [path, fragment] = unescape(target).split(/#(.*)/s);
  try {
    const clean = decodeURIComponent(path.split("?")[0]);
    const file = clean ? (clean.startsWith("/") ? resolve(root, `.${clean}`) : resolve(dirname(source), clean)) : source;
    const entry = statSync(file);
    if (!fragment || extname(file).toLowerCase() !== ".md") return false;
    if (!entry.isFile()) return true;
    if (!cache.has(file)) cache.set(file, headings(markdown(file)));
    return !cache.get(file).has(decodeURIComponent(fragment));
  } catch (error) {
    if (error instanceof URIError || error.code === "ENOENT" || error.code === "ENOTDIR") return true;
    throw error;
  }
}

try {
  // Inline Markdown links and images are the form used by these documents.
  const root = process.cwd();
  const releases = "docs/releases";
  const cache = new Map();
  const inputs = ["README.md", "AGENTS.md", "CHANGELOG.md", ...readdirSync(releases).sort().filter(file => file.endsWith(".md")).map(file => join(releases, file))];
  for (const input of inputs) {
    const file = resolve(root, input);
    for (const [i, line] of markdown(file).entries()) {
      const prose = line.replace(/(?<!`)(`+)(?!`)(.*?)\1(?!`)/g, "");
      for (const [, angled, plain] of prose.matchAll(inlineLink)) {
        const target = angled ?? plain;
        if (broken(root, file, target, cache)) {
          console.log(`${relative(root, file).split(sep).join("/")}:${i + 1} ${target}`);
          process.exitCode = 1;
        }
      }
    }
  }
  if (!process.exitCode) console.log(`Markdown links OK (${inputs.length} files).`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
