// Sandboxed WebViews can have crypto.getRandomValues but no SubtleCrypto.
// Use the pinned age implementation's built-in portable backend there.
import { forceWebCryptoOff } from "./node_modules/age-encryption/dist/x25519.js";
if (!globalThis.crypto?.subtle) forceWebCryptoOff(true);
import { openArchive, openBytes } from "./archive.mjs";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};
const status = (text) => ($("status").textContent = text);
const when = (iso) => new Date(iso).toLocaleString();
const save = (file, bytes) => {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const a = el("a");
  a.download = file.replace(/[^a-zA-Z0-9-_. ]/g, "_").slice(-140);
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};
let data,
  key,
  active,
  position = 0,
  generation = 0;
const mobile = window.ReactNativeWebView;
const embedded = __T3_EMBEDDED__ && (!!mobile || window.parent !== window);
function show(id) {
  for (const name of ["setup", "list", "thread"]) $(name).hidden = name !== id;
  $("lock").hidden = id === "setup";
  status("");
  window.scrollTo(0, 0);
}
function lock() {
  generation++;
  data = key = active = null;
  for (const id of ["key", "archive", "query"]) $(id).value = "";
  for (const id of ["source", "stats", "rows", "title", "summary", "messages", "extra", "notice"])
    $(id).replaceChildren();
  $("unlock").disabled = false;
  show("setup");
}
$("lock").onclick = lock;
window.addEventListener("pagehide", lock);
function list() {
  const q = $("query").value.trim().toLowerCase();
  const rows = document.createDocumentFragment();
  for (const t of data.threads) {
    if (
      q &&
      ![t.title, t.project, ...t.messages.map((m) => m.text)].some((s) =>
        s?.toLowerCase().includes(q),
      )
    )
      continue;
    const row = el("button", t.title || "Untitled", "row");
    row.append(
      el(
        "small",
        [
          t.project || "No project",
          t.messages.length + " messages",
          when(t.updatedAt),
          t.archivedAt ? "Archived" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    row.onclick = () => {
      position = window.scrollY;
      view(t);
    };
    rows.append(row);
  }
  if (!rows.childNodes.length) rows.append(el("p", "No conversations match this search."));
  $("rows").replaceChildren(rows);
}
$("query").oninput = list;
$("unlock").onclick = async () => {
  const input = $("archive").files[0],
    candidate = $("key").value.trim(),
    token = ++generation;
  if (!input || !candidate)
    return status("Choose the encrypted backup and paste its recovery key.");
  if (input.size > 128 * 1024 * 1024)
    return status("Choose the Conversations.age file for this machine.");
  $("unlock").disabled = true;
  status("Reading the encrypted archive…");
  try {
    const archive = await openArchive(new Uint8Array(await input.arrayBuffer()), candidate);
    if (token !== generation) return;
    data = archive;
    key = candidate;
    $("key").value = "";
    $("source").textContent = data.source.name;
    $("stats").textContent =
      data.threads.length +
      " conversations · " +
      data.counts.messages.toLocaleString() +
      " messages · " +
      when(data.capturedAt) +
      (data.counts.missing ? " · " + data.counts.missing + " unavailable attachments" : "");
    list();
    show("list");
  } catch {
    lock();
    status("Could not unlock this archive. Check your key or try Previous.age.");
  } finally {
    $("unlock").disabled = false;
  }
};
$("key").onkeydown = (e) => {
  if (e.key === "Enter") $("unlock").click();
};
$("back").onclick = () => {
  active = null;
  $("messages").replaceChildren();
  $("extra").replaceChildren();
  show("list");
  window.scrollTo(0, position);
};
$("down").onclick = () => window.scrollTo(0, document.body.scrollHeight);
function view(t) {
  active = t;
  show("thread");
  $("title").textContent = t.title;
  $("summary").textContent = [data.source.name, t.project, t.messages.length + " messages"]
    .filter(Boolean)
    .join(" · ");
  $("restore").hidden = !embedded || !t.messages.length;
  $("restore").disabled = false;
  $("save").hidden = !!mobile;
  $("notice").textContent = embedded
    ? "Only this transcript will go to the chosen project. Files stay in the archive. No agent will run until you send a message."
    : "To continue on another server, open this backup in the destination project’s Recovery settings. A saved transcript is unencrypted.";
  const items = document.createDocumentFragment();
  for (const m of t.messages) {
    const row = el("article", undefined, m.role === "user" ? "user" : "assistant");
    row.append(
      el(
        "small",
        (m.role === "user" ? "You" : "Assistant") +
          " · " +
          when(m.createdAt) +
          (m.streaming ? " · In progress at backup" : ""),
      ),
      el("pre", m.text),
    );
    for (const a of m.attachments) {
      const link = el("button", "↳ " + a.name + (a.blob ? "" : " (unavailable)"), "link");
      link.disabled = !a.blob;
      link.onclick = () => pickAsset(a);
      row.append(link);
    }
    items.append(row);
  }
  $("messages").replaceChildren(items);
}
$("save").onclick = () =>
  save(
    "Conversation.txt",
    [
      active.title,
      ...active.messages.map((m) =>
        [
          m.role + " · " + m.createdAt,
          m.text,
          ...m.attachments.map((a) => "[Attachment: " + a.name + "]"),
        ].join("\n"),
      ),
    ].join("\n\n"),
  );
function pickAsset(a) {
  const pick = el("input");
  pick.type = "file";
  const prompt = el(
    "p",
    "Choose " +
      a.blob +
      ".age from the attachments folder to save an unencrypted copy of " +
      a.name +
      ".",
  );
  $("extra").replaceChildren(prompt, pick);
  $("extra").scrollIntoView();
  pick.onchange = async () => {
    const file = pick.files[0],
      token = generation;
    if (!file) return;
    try {
      if (file.size > 512 * 1024 * 1024 + 1024 * 1024) throw Error();
      const encrypted = new Uint8Array(await file.arrayBuffer());
      if (bytesToHex(sha256(encrypted)) !== a.blob) throw Error();
      const content = await openBytes(encrypted, key);
      if (token === generation) {
        save(a.name, content);
        prompt.textContent = "Decrypted " + a.name + ".";
      }
    } catch {
      prompt.textContent = "Wrong attachment or damaged file. Choose " + a.blob + ".age.";
    }
  };
}
$("restore").onclick = () => {
  if (!embedded || !active) return;
  const messages = active.messages.map((m) => ({
    role: m.role,
    createdAt: m.createdAt,
    text: [m.text, ...m.attachments.map((a) => "[Archived attachment: " + a.name + "]")].join("\n"),
  }));
  const request = {
    type: "t3-recovery",
    title: active.title || "Recovered conversation",
    sourceId: data.source.id,
    originalId: active.id,
    messages,
  };
  $("restore").disabled = true;
  if (mobile) {
    // The React Native bridge accepts a single string, unlike Window.postMessage.
    const sendToApp = mobile.postMessage.bind(mobile);
    sendToApp(JSON.stringify(request));
  } else window.parent.postMessage(request, "*");
};
window.addEventListener("message", (e) => {
  if (e.source === window.parent && e.data === "retry") $("restore").disabled = false;
});
