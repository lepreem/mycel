// The desktop app: one window, and the server running quietly behind it for as long as the app is open.
const { app, BrowserWindow, Menu, dialog, nativeTheme, session, shell } = require("electron");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MAC = process.platform === "darwin";
const DATA = process.env.MYCEL_DATA || path.join(os.homedir(), "Mycel");
const KEY = randomBytes(32).toString("base64url");
const PORT = "47474"; // the usual one; the server picks another if it's taken
/** Files safe to open with whatever app you normally use. Anything else is only shown in its folder. */
const OPENABLE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|flac|pdf|zip|csv|txt|md|json|docx|xlsx|pptx|epub)$/i;

let win = null, server = null, base = "", quitting = false;

// The window can't look up any address but this computer's. Google Drive goes through the server.
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1");
app.commandLine.appendSwitch("disable-background-networking");
if (process.env.MYCEL_PROFILE) app.setPath("userData", process.env.MYCEL_PROFILE);

/* ---------- the server ---------- */

function startServer(port) {
  return new Promise((ready, fail) => {
    const log = fs.createWriteStream(path.join(app.getPath("userData"), "server.log"), { flags: "w" });
    const p = spawn(path.join(__dirname, process.platform === "win32" ? "server.exe" : "server"), [], {
      cwd: app.getPath("userData"), stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PORT: port, HOST: "127.0.0.1", NODE_ENV: "production", MYCEL_DATA: DATA, MYCEL_KEY: KEY, MYCEL_WEB: path.join(__dirname, "web") },
    });
    server = p;
    let out = "", err = "", up = false;
    p.stdin.on("error", () => {});
    p.stdout.on("data", (d) => {
      log.write(d);
      if (String(d).includes("signed-in")) show();
      if (!up) { out += d; const m = out.match(/http:\/\/localhost:(\d+)/); if (m) { up = true; base = `http://localhost:${m[1]}`; ready(); } }
    });
    p.stderr.on("data", (d) => { log.write(d); err = (err + d).slice(-1500); });
    p.on("error", fail);
    p.on("exit", (code) => {
      if (quitting || server !== p) return;
      if (!up) return fail(new Error(err || `The server stopped (${code}).`));
      // It died while in use. Bring it back on the same port; the window keeps retrying its saves.
      const port = new URL(base).port, was = base;
      setTimeout(() => startServer(port).then(() => { if (base !== was) win?.loadURL(base); }, broken), 500);
    });
  });
}

function broken(e) {
  dialog.showErrorBox("Mycel can't open your notes", `They're still in ${DATA}.\n\n${e.message}`);
  quitting = true;
  app.quit();
}

/* ---------- the window ---------- */

const boundsFile = () => path.join(app.getPath("userData"), "window.json");
const readBounds = () => { try { return JSON.parse(fs.readFileSync(boundsFile(), "utf8")); } catch { return {}; } };

function show() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
}

function openOutside(url) {
  let u;
  try { u = new URL(url); } catch { return; }
  if (u.origin === base && u.pathname.startsWith("/assets/")) {
    const root = path.join(DATA, "assets"), file = path.normalize(path.join(root, decodeURIComponent(u.pathname.slice("/assets/".length))));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return;
    if (OPENABLE.test(file)) void shell.openPath(file); else shell.showItemInFolder(file);
  } else if (["http:", "https:", "mailto:"].includes(u.protocol) && u.origin !== base) void shell.openExternal(u.href);
}

function createWindow() {
  const { x, y, width = 1320, height = 860, full } = readBounds();
  win = new BrowserWindow({
    x, y, width, height, minWidth: 420, minHeight: 400, show: false, title: "Mycel",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#111512" : "#fcfcf9",
    ...(MAC ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 15, y: 15 } } : { autoHideMenuBar: true }),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const w = win, page = w.webContents;
  if (full) w.maximize();
  w.once("ready-to-show", () => w.show());
  w.loadURL(base);

  page.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: "deny" }; });
  page.on("will-navigate", (e) => { if (new URL(e.url).origin !== base) { e.preventDefault(); openOutside(e.url); } });

  // The page holds the window open while something is still being written. Give it a moment, then go.
  let tries = 0;
  page.on("will-prevent-unload", (e) => {
    if (++tries <= 12) return void setTimeout(() => (quitting ? app.quit() : !w.isDestroyed() && w.close()), 250);
    const pick = dialog.showMessageBoxSync(w, { type: "warning", message: "Your last changes haven't been saved", detail: "Mycel couldn't write them to disk.", buttons: ["Keep it open", "Close anyway"], defaultId: 0, cancelId: 0 });
    tries = 0;
    if (pick === 1) e.preventDefault(); else quitting = false;
  });
  w.on("close", () => { try { fs.writeFileSync(boundsFile(), JSON.stringify({ ...w.getNormalBounds(), full: w.isMaximized() })); } catch {} });
  w.on("closed", () => { if (win === w) win = null; });

  page.on("context-menu", (_e, p) => {
    const items = [];
    for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => page.replaceMisspelling(s) });
    if (p.misspelledWord) items.push({ label: "Add to Dictionary", click: () => page.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: "separator" });
    if (p.isEditable) items.push({ role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" }, { type: "separator" }, { role: "selectAll" });
    else if (p.selectionText) items.push({ role: "copy" });
    if (p.linkURL && /^https?:/.test(p.linkURL) && !p.linkURL.startsWith(base)) items.push({ type: "separator" }, { label: "Open Link in Browser", click: () => openOutside(p.linkURL) });
    if (p.mediaType === "image") items.push({ label: "Copy Image", click: () => page.copyImageAt(p.x, p.y) });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: w });
  });
}

/* ---------- the menu bar ---------- */

function send(command) {
  const tell = () => win?.webContents.executeJavaScript(`dispatchEvent(new CustomEvent("mycel-menu", { detail: ${JSON.stringify(command)} }))`).catch(() => {});
  if (win) { show(); void tell(); } else { createWindow(); win.webContents.once("did-finish-load", () => setTimeout(tell, 400)); }
}
const item = (label, command, accelerator) => ({ label, accelerator, click: () => send(command) });

function menu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(MAC ? [{ label: "Mycel", submenu: [{ role: "about" }, { type: "separator" }, item("Settings…", "settings", "Cmd+,"), { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] }] : []),
    { label: "File", submenu: [
      item("New Note", "new", "CmdOrCtrl+N"), item("Today's Note", "today", "CmdOrCtrl+D"), { type: "separator" },
      item("Import…", "import"), item("Export to Google Drive", "export?go"), { label: "Show Notes Folder", click: () => void shell.openPath(DATA) }, { type: "separator" },
      { role: "close" }, ...(MAC ? [] : [{ role: "quit" }]),
    ] },
    { role: "editMenu" },
    { label: "Go", submenu: [
      item("Search", "search"), { type: "separator" }, item("Home", "home", "CmdOrCtrl+1"), item("Graph", "graph", "CmdOrCtrl+2"), item("Flashcards", "cards", "CmdOrCtrl+3"), item("LaTeX Preamble", "preamble", "CmdOrCtrl+4"), { type: "separator" },
      { label: "Back", accelerator: "CmdOrCtrl+[", click: () => win?.webContents.navigationHistory.goBack() }, { label: "Forward", accelerator: "CmdOrCtrl+]", click: () => win?.webContents.navigationHistory.goForward() },
    ] },
    { label: "View", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
  ]));
}

/* ---------- start and stop ---------- */

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", show);
  app.on("activate", () => { if (base) show(); });
  app.on("window-all-closed", () => { if (!MAC) app.quit(); });
  app.on("before-quit", () => { quitting = true; });
  app.on("will-quit", () => { server?.stdin.end(); server?.kill(); });

  app.whenReady().then(async () => {
    const s = session.defaultSession;
    if (!MAC) s.setSpellCheckerEnabled(false); // elsewhere it would download dictionaries
    s.webRequest.onBeforeRequest((d, done) => done({ cancel: /^(https?|wss?|ftp):/.test(d.url) && new URL(d.url).origin !== base }));
    s.webRequest.onBeforeSendHeaders((d, done) => done({ requestHeaders: d.url.startsWith(base + "/") ? { ...d.requestHeaders, "x-mycel-key": KEY } : d.requestHeaders }));
    s.setPermissionRequestHandler((_w, what, done) => done(what === "clipboard-sanitized-write" || what === "fullscreen"));
    menu();
    try { await startServer(PORT); createWindow(); } catch (e) { broken(e); }
  });
}
