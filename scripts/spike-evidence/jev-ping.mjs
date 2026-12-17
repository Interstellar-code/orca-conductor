import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

const fixedBody = {
  model: "jev-latest",
  state: "The sky is blue on a clear day.",
  questions: {
    color: {
      type: "choice",
      instructions: "What color is the sky in this statement?",
      criteria: { blue: "Blue", green: "Green" },
    },
  },
};
const dummyKey = "spike-dummy-key";
const invalidKey = "spike-invalid-key";

class ProbeError extends Error {}

async function main() {
  const args = process.argv.slice(2);
  let bodyFile;
  let address = "https://api.typesafe.ai";
  let dryRun = false;
  let yes = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--body-file" || arg === "--url") {
      if (!args[i + 1] || args[i + 1].startsWith("--")) throw new ProbeError("Missing option value");
      if (arg === "--body-file") bodyFile = args[++i];
      else address = args[++i];
    } else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--yes") yes = true;
    else throw new ProbeError("Unknown option");
  }
  if (!bodyFile) throw new ProbeError("--body-file is required");
  let body;
  try {
    body = JSON.parse(await readFile(bodyFile, "utf8"));
  } catch {
    throw new ProbeError("Cannot read valid JSON body");
  }
  if (!isDeepStrictEqual(body, fixedBody)) throw new ProbeError("Body must match the bundled harmless body");

  let url;
  try {
    url = new URL(address);
  } catch {
    throw new ProbeError("Invalid URL");
  }
  const production = url.protocol === "https:" && url.hostname === "api.typesafe.ai" && !url.port;
  const loopback = (url.protocol === "http:" || url.protocol === "https:") &&
    (url.hostname === "127.0.0.1" || url.hostname === "[::1]");
  if ((!production && !loopback) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new ProbeError("URL must be the production HTTPS origin or an explicit loopback origin");
  }
  const requests = [
    ["GET", "/v1/models", false],
    ...Array.from({ length: 5 }, () => ["POST", "/v1/systemone", false]),
    ["POST", "/v1/systemone", true],
  ];
  if (dryRun) {
    for (const [method, path, invalid] of requests) {
      console.log(`${method} ${url.origin}${path} Authorization: Bearer ***${invalid ? " (invalid key)" : ""}`);
      if (method === "POST") console.log(JSON.stringify(fixedBody));
    }
    return;
  }
  if (!yes) throw new ProbeError("Pass --yes to make requests");
  const key = process.env.JEV_SPIKE_KEY;
  if (!key) throw new ProbeError("JEV_SPIKE_KEY is required");
  if (loopback && key !== dummyKey) throw new ProbeError("Loopback requires JEV_SPIKE_KEY=spike-dummy-key");

  // Never print transport errors or untrusted response text without removing key echoes.
  const redact = (value) => {
    let text = String(value);
    for (const secret of [key, invalidKey]) {
      for (const form of [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret), Buffer.from(secret).toString("base64")]) {
        if (form) text = text.split(form).join("***");
      }
    }
    return text;
  };
  const times = [];
  for (const [method, path, invalid] of requests) {
    const start = performance.now();
    let response;
    let text;
    try {
      response = await fetch(new URL(path, url), {
        method,
        headers: {
          authorization: `Bearer ${invalid ? invalidKey : key}`,
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        body: method === "POST" ? JSON.stringify(fixedBody) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(30000),
      });
      text = await response.text();
    } catch {
      throw new ProbeError("Request failed or timed out");
    }
    const elapsed = performance.now() - start;
    if (method === "POST" && !invalid) times.push(elapsed);
    console.log(redact(`${method} ${path}${invalid ? " (invalid key)" : ""}: status ${response.status}, ${elapsed.toFixed(1)} ms`));
    console.log(`Response headers: ${redact([...response.headers.keys()].join(", "))}`);
    if (response.status >= 300 && response.status < 400) throw new ProbeError("Redirect refused");
    let parsed;
    try {
      parsed = JSON.parse(text);
      // Normalizing JSON also exposes escaped key echoes before redaction.
      text = JSON.stringify(parsed);
    } catch {
      // Non-JSON errors are useful to the spike too.
    }
    if (path === "/v1/models" && Array.isArray(parsed?.models)) {
      console.log(`Model names: ${redact(JSON.stringify(parsed.models.map((model) => model.name)))}`);
    }
    console.log(`Response body: ${redact(text)}`);
  }
  times.sort((a, b) => a - b);
  console.log(`POST median: ${times[2].toFixed(1)} ms; slowest: ${times[4].toFixed(1)} ms`);
}

main().catch((error) => {
  // Only locally defined, constant errors reach the terminal; no URL, key, or OS errors.
  console.error(error instanceof ProbeError ? error.message : "Probe failed");
  process.exitCode = 1;
});
