import { createServer } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { openAssets } from "./assets.js";

function reply(response, status, message, method) {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": Buffer.byteLength(message),
    "cache-control": "no-store"
  });
  response.end(method === "HEAD" ? undefined : message);
}

function handleAsset(request, response, files) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("allow", "GET, HEAD");
    reply(response, 405, "Read-only manuscript workbench", request.method);
    return;
  }
  let path;
  try {
    path = new URL(request.url, "http://127.0.0.1").pathname;
  } catch {
    reply(response, 400, "Invalid local path", request.method);
    return;
  }
  const asset = files.get(path === "/" ? "/index.html" : path);
  if (!asset) {
    reply(response, 404, "Unknown workbench asset", request.method);
    return;
  }
  const tag = '"' + asset.digest + '"';
  response.setHeader("etag", tag);
  response.setHeader("cache-control", "no-cache");
  if (request.headers["if-none-match"] === tag) {
    response.writeHead(304);
    response.end();
    return;
  }
  response.writeHead(200, {
    "content-type": asset.type,
    "content-length": asset.data.length,
    "x-content-type-options": "nosniff"
  });
  response.end(request.method === "HEAD" ? undefined : asset.data);
}

export async function serve({ root, port = 4173 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError("Invalid loopback port");
  }
  const directory = root ?? fileURLToPath(new URL("../", import.meta.url));
  const files = await openAssets(directory);
  const server = createServer((request, response) => handleAsset(request, response, files));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const url = "http://127.0.0.1:" + server.address().port;
  return {
    url,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    })
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const instance = await serve({
    root: process.env.INPUTSPAN_WEB_ROOT,
    port: Number(process.env.PORT ?? 4173)
  });
  console.log("InputSpan listening on " + instance.url);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => instance.close());
  }
}
