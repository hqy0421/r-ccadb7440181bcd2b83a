import { mkdir, writeFile, rename, rm, mkdtemp, access } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openAssets } from "../host/assets.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const assets = await openAssets(root);
const destination = join(root, "dist");
const stage = await mkdtemp(join(root, ".build-"));
try {
  for (const file of assets.values()) {
    const target = join(stage, file.name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.data);
  }
  const manifest = Array.from(assets.values(), item => ({
    path: item.name, sha256: item.digest, bytes: item.data.length, imports: item.edges
  }));
  await writeFile(join(stage, "asset-manifest.json"), JSON.stringify(manifest, null, 2));
  await openAssets(stage);
  const exists = await access(destination).then(() => true, () => false);
  if (exists) {
    const { readFile } = await import("node:fs/promises");
    const expected = JSON.parse(await readFile(join(destination, "asset-manifest.json"), "utf8"));
    if (!Array.isArray(expected) || !expected.some(row => row.path === "main.js")) {
      throw new Error("Unrecognized dist directory");
    }
    const backup = stage + "-previous";
    await rename(destination, backup);
    try {
      await rename(stage, destination);
    } catch (error) {
      await rename(backup, destination);
      throw error;
    }
    await rm(backup, { recursive: true, force: true });
  } else {
    await rename(stage, destination);
  }
  console.log("Built " + assets.size + " local assets (" +
    manifest.reduce((total, item) => total + item.bytes, 0) + " bytes)");
} finally {
  await rm(stage, { recursive: true, force: true });
}
