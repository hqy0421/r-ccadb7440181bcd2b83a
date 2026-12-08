import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, join, extname, relative, sep } from "node:path";

const webDirectories = [
  "archive", "attribution", "capture", "editor", "release", "workbench", "samples"
];

const mediaTypes = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

async function publicFiles(root) {
  const names = ["index.html", "main.js", "workbench.css"];
  for (const directory of webDirectories) {
    const entries = await readdir(join(root, directory), { withFileTypes: true });
    for (const entry of entries) {
      const expected = directory === "samples" ? ".json" : ".js";
      if (entry.isFile() && extname(entry.name) === expected) {
        names.push(directory + "/" + entry.name);
      }
    }
  }
  return names.sort();
}

function moduleEdges(name, text) {
  const edges = [];
  const references = /^import\s+[^;\n]+?\s+from\s+["']([^"']+)["'];?/gm;
  for (const [, reference] of text.matchAll(references)) {
    if (!reference.startsWith(".")) {
      throw new Error("Public module imports must resolve locally: " + name);
    }
    const base = new URL(name, "http://localhost/");
    edges.push(new URL(reference, base).pathname.slice(1));
  }
  return edges;
}

export async function openAssets(directory) {
  const root = resolve(directory);
  const names = await publicFiles(root);
  const files = new Map();
  for (const name of names) {
    const filename = resolve(root, name);
    if (relative(root, filename).split(sep).includes("..")) {
      throw new Error("Invalid asset name");
    }
    const data = await readFile(filename);
    const type = mediaTypes[extname(name)];
    const digest = createHash("sha256").update(data).digest("hex");
    const edges = name.endsWith(".js") ? moduleEdges(name, data.toString("utf8")) : [];
    files.set("/" + name, { name, data, type, digest, edges });
  }
  for (const file of files.values()) {
    for (const edge of file.edges) {
      if (!files.has("/" + edge)) {
        throw new Error(file.name + " imports missing asset " + edge);
      }
    }
  }
  const reachable = new Set();
  const visit = name => {
    if (reachable.has(name)) {
      return;
    }
    reachable.add(name);
    for (const edge of files.get("/" + name).edges) {
      visit(edge);
    }
  };
  visit("main.js");
  for (const file of files.values()) {
    if (file.name.endsWith(".js") && !reachable.has(file.name)) {
      throw new Error("Unreferenced browser module " + file.name);
    }
  }
  return files;
}
