import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "../host/server.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = join(root, ".inputspan-run");
const browserPaths = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
].filter(Boolean);
let binary;
for (const path of browserPaths) {
  if (await access(path).then(() => true, () => false)) {
    binary = path;
    break;
  }
}
if (!binary) throw new Error("Set CHROME_PATH to a local Chromium executable");
await mkdir(scratch, { recursive: true });
const folder = await mkdtemp(join(scratch, "chromium-"));
const host = await serve({ root: join(root, "dist"), port: 0 });
const chrome = spawn(binary, [
  "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
  "--disable-background-networking", "--no-first-run", "--no-default-browser-check",
  "--disable-component-update", "--disable-extensions", "--disable-sync",
  "--user-data-dir=" + folder, "--window-size=1400,1000", "about:blank"
], { stdio: "ignore", windowsHide: true });
const ended = once(chrome, "exit");
let socket;
const waitFor = async (fn, name, timeout = 20000) => {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = await fn();
    if (value) return value;
    await delay(75);
  }
  throw new Error("Timed out waiting for " + name);
};
try {
  const port = await waitFor(async () => {
    const file = await readFile(join(folder, "DevToolsActivePort"), "utf8").catch(() => "");
    return Number(file.split("\n")[0]);
  }, "Chromium startup");
  const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  socket = new WebSocket(targets.find(target => target.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const pending = new Map();
  let serial = 0;
  const errors = [];
  const resources = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message));
      else item.resolve(message.result);
    } else if (message.method === "Runtime.exceptionThrown") {
      errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    } else if (message.method === "Network.responseReceived") {
      const { url, status, mimeType } = message.params.response;
      if (url.startsWith(host.url + "/")) resources.push({ path: new URL(url).pathname, status, mimeType });
    }
  };
  function send(method, params = {}) {
    const id = ++serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("CDP timeout " + method));
      }, 15000);
      pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); }
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  }
  async function click(selector) {
    const point = await evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node || node.disabled) throw new Error("Unavailable control " + ${JSON.stringify(selector)});
      node.scrollIntoView({block:"center"});
      const rect = node.getBoundingClientRect();
      return {x:rect.left + rect.width / 2, y:rect.top + rect.height / 2};
    })()`);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point });
  }
  async function choose(selector, value) {
    await evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      node.value = ${JSON.stringify(value)};
      node.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
  }
  async function typeLetter(key) {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key, code: "Key" + key.toUpperCase(), text: key });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code: "Key" + key.toUpperCase() });
  }
  const message = () => evaluate('document.querySelector("#message").textContent');
  const version = await send("Browser.getVersion");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
  await send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await send("Page.navigate", { url: host.url });
  await waitFor(() => evaluate('Boolean(document.querySelector("#start:not(:disabled)"))'), "editor");
  await choose("#sample", "survey-ledger");
  await waitFor(() => evaluate('document.querySelector("#proof").children.length === 432'), "long proof");
  await choose("#budget-profile", "rehearsal");
  await click("#start");
  await click("#block-text");
  await typeLetter("e");
  await waitFor(() => evaluate('document.querySelector("#proof").dataset.revision === "1"'), "typed proof");
  await delay(180);
  await click('[data-control="heading"]');
  await waitFor(() => evaluate('document.querySelector("#proof").dataset.revision === "2"'), "heading revision");
  await delay(180);
  await click('[data-control="undo"]');
  await waitFor(() => evaluate('document.querySelector("#proof").dataset.revision === "3"'), "undo proof");
  await delay(240);
  await click("#finish");
  await waitFor(async () => {
    const text = await message();
    if (await evaluate('document.querySelector("#message").classList.contains("problem")')) throw new Error(text);
    return text.includes("archived");
  }, "archive");
  const extraction = await evaluate(`(async () => {
    const {CaptureLibrary} = await import("./archive/library.js");
    const library = new CaptureLibrary();
    const rows = await library.list();
    const record = await library.get(rows[0].id);
    const {analyseCapture} = await import("./attribution/report.js");
    return {run:record.run, report:analyseCapture(record.run), policy:record.policy};
  })()`);
  assert.equal(extraction.report.rows.length, 3);
  assert.deepEqual(extraction.report.rows.map(row => row.owner), ["writing","structure","history"]);
  assert.ok(extraction.report.rows.every(row => row.trusted && row.complete));
  assert.ok(extraction.report.totals.matched > 0, "Expect real Chromium Event Timing");
  assert.ok(extraction.report.totals.tasks > 0, "Expect a native long task during long proof");
  assert.ok(extraction.run.operations.every(row => row.receipt.nextFrame > row.receipt.firstFrame));
  const setLimit = async value => {
    await evaluate(`(() => {
      const form = document.querySelector(".budget-form");
      form.querySelector("[name=latency]").value = ${JSON.stringify(value)};
      form.requestSubmit();
    })()`);
  };
  await setLimit(0);
  const blocked = await evaluate('document.querySelector("#decision").dataset.status');
  assert.equal(blocked, "block");
  assert.ok(await evaluate('document.querySelector("#issue").disabled'));
  await setLimit(60000);
  const relaxed = await evaluate('document.querySelector("#decision").dataset.status');
  assert.equal(relaxed, "pass");
  await click("#issue");
  await waitFor(async () => (await message()).includes("Issued revision 3"), "edition");
  const issued = await evaluate(`(async () => {
    const {CaptureLibrary}=await import("./archive/library.js");
    const library=new CaptureLibrary();
    const [row]=await library.list();
    const [edition]=await library.editionsFor(row.id);
    return {revision:edition.document.revision, approval:edition.approval, id:edition.id};
  })()`);
  assert.equal(issued.revision, 3);
  assert.equal(issued.approval.decision.evidence, extraction.run.id);
  const download = await waitFor(async () => {
    const files = await readdir(folder);
    return files.find(file => file.startsWith("survey-ledger-r3-") && file.endsWith(".json"));
  }, "issued JSON download");
  const published = JSON.parse(await readFile(join(folder, download), "utf8"));
  assert.equal(published.id, issued.id);
  assert.equal(published.approval.evidenceDigest, issued.approval.evidenceDigest);
  await click('[data-control="note"]');
  assert.equal(await evaluate('document.querySelector("#decision").dataset.status'), "hold");
  assert.deepEqual(errors, []);
  const evidence = {
    capturedAt: new Date().toISOString(), binary, version, origin: host.url, cpuThrottlingRate: 4,
    resources: resources.filter(row => row.path !== "/favicon.ico"), errors,
    decisions: { zeroWritingLimit: blocked, relaxedWritingLimit: relaxed, afterFurtherEdit: "hold" },
    download, issued, ...extraction
  };
  const out = resolve(process.env.INPUTSPAN_EVIDENCE ?? join(scratch, "browser-evidence.json"));
  await writeFile(out, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ browser: version.product, ...extraction.report.totals, evidence: out }));
  await send("Browser.close").catch(() => {});
} finally {
  socket?.close();
  if (chrome.exitCode === null) chrome.kill();
  await ended;
  await host.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
