// Builds the desktop app into dist/. `bun run app` on your Mac, or `bun run app darwin-arm64` from
// anywhere. RCODESIGN points at rcodesign when signing a Mac app somewhere other than a Mac.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const ELECTRON = "44.9.3";
const SHA: Record<string, string> = {
  "darwin-arm64": "4af51382278d00291dfcda265eddd9bab6e98cebb09f46aadc8438bf606de162",
  "darwin-x64": "451363b59bb7d2c1c9e0c4baa99106004eaabe724aa21a0c6b4c87469293531a",
  "linux-arm64": "8e70d53d920d84db869023280e5a1fbda82ecc58fea4443748e58309a3c80238",
  "linux-x64": "6e7fd2d450d442507b846ace4ae6e2bd17e1b1653e86a033b5231abfc23e6df4",
};
const ROOT = join(import.meta.dir, ".."), target = process.argv[2] ?? `${process.platform}-${process.arch}`, mac = target.startsWith("darwin");
if (!SHA[target]) throw new Error(`Can't build for ${target}. Pick one of ${Object.keys(SHA).join(", ")}.`);
const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version as string;
const run = (...cmd: string[]) => { const r = Bun.spawnSync(cmd, { cwd: ROOT, stdout: "ignore", stderr: "pipe" }); if (r.exitCode) throw new Error(`${cmd[0]} failed: ${r.stderr}`); };

/* ---------- Electron ---------- */

const cache = process.env.ELECTRON_CACHE ?? join(tmpdir(), "mycel-electron"), zipName = `electron-v${ELECTRON}-${target}.zip`, zip = join(cache, zipName);
mkdirSync(cache, { recursive: true });
const sum = () => createHash("sha256").update(readFileSync(zip)).digest("hex");
if (!existsSync(zip) || sum() !== SHA[target]) {
  console.log("Downloading Electron");
  const r = await fetch(`https://github.com/electron/electron/releases/download/v${ELECTRON}/${zipName}`);
  if (!r.ok) throw new Error(`Couldn't download Electron (${r.status})`);
  await Bun.write(zip, r);
  if (sum() !== SHA[target]) throw new Error("The Electron download isn't the file it should be. Nothing was built.");
}

// Put it together in a temporary folder, then move the finished app into place.
const work = join(tmpdir(), `mycel-build-${process.pid}`), dist = join(ROOT, "dist");
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
try {
  run("unzip", "-q", zip, "-d", work);
  const bundle = mac ? join(work, "Electron.app") : work;
  const resources = mac ? join(bundle, "Contents/Resources") : join(bundle, "resources");
  rmSync(join(resources, "default_app.asar"), { force: true });

  /* ---------- our part ---------- */

  console.log("Building Mycel");
  const out = join(resources, "app"), web = join(out, "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(out, "package.json"), JSON.stringify({ name: "mycel", productName: "Mycel", version, main: "main.js" }));
  copyFileSync(join(ROOT, "desktop/main.js"), join(out, "main.js"));
  const page = await Bun.build({ entrypoints: [join(ROOT, "web/index.html")], target: "browser", minify: true, define: { "process.env.NODE_ENV": '"production"' }, naming: { asset: "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]", entry: "[name].[ext]" } });
  if (!page.success) throw new Error(page.logs.map(String).join("\n"));
  for (const o of page.outputs) await Bun.write(join(web, basename(o.path)), o);
  copyFileSync(join(ROOT, "node_modules/mermaid/dist/mermaid.min.js"), join(web, "mermaid.js"));
  const server = join(out, "server");
  run(process.execPath, "build", "--compile", `--target=bun-${target}`, "--minify", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", "server/index.ts", "--outfile", server);
  chmodSync(server, 0o755);

  let name = "Mycel";
  if (mac) {
    name = "Mycel.app";
    renameSync(join(bundle, "Contents/MacOS/Electron"), join(bundle, "Contents/MacOS/Mycel"));
    rmSync(join(resources, "electron.icns"), { force: true });
    copyFileSync(join(ROOT, "desktop/icon.icns"), join(resources, "icon.icns"));
    const file = join(bundle, "Contents/Info.plist");
    let plist = readFileSync(file, "utf8");
    const set = (key: string, value: string) => {
      const re = new RegExp(`(<key>${key}</key>\\s*)<string>[^<]*</string>`);
      plist = re.test(plist) ? plist.replace(re, `$1<string>${value}</string>`) : plist.replace(/<\/dict>\s*<\/plist>/, `<key>${key}</key><string>${value}</string></dict></plist>`);
    };
    for (const [k, v] of Object.entries({ CFBundleExecutable: "Mycel", CFBundleName: "Mycel", CFBundleDisplayName: "Mycel", CFBundleIdentifier: "local.mycel.app", CFBundleIconFile: "icon.icns", CFBundleVersion: version, CFBundleShortVersionString: version, LSApplicationCategoryType: "public.app-category.productivity" })) set(k, v);
    plist = plist.replace(/<key>ElectronAsarIntegrity<\/key>\s*<dict>[\s\S]*?<\/dict>\s*<\/dict>/, "").replace(/<key>NS(Camera|Microphone|Bluetooth\w*|AudioCapture)UsageDescription<\/key>\s*<string>[^<]*<\/string>/g, "");
    writeFileSync(file, plist);
    // Apple Silicon refuses to run unsigned code. This signature is a local one, with no Apple account behind it.
    if (process.platform === "darwin") run("codesign", "--force", "--deep", "--sign", "-", bundle);
    else if (process.env.RCODESIGN) run(process.env.RCODESIGN, "sign", bundle);
    else throw new Error("Building a Mac app away from a Mac needs rcodesign. Set RCODESIGN to its path.");
  } else renameSync(join(bundle, "electron"), join(bundle, "mycel"));

  mkdirSync(dist, { recursive: true });
  const final = join(dist, name);
  rmSync(final, { recursive: true, force: true });
  cpSync(bundle, final, { recursive: true, verbatimSymlinks: true });
  console.log(`Built ${final}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
