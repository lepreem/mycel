// Runs the importer over SiYuan's own user guide: hundreds of real notes using every block type.
// Set SIYUAN_GUIDE to siyuan's app/guide folder. Without it only the small cases run.
import { getSchema } from "@tiptap/core";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ID_TYPES, MARK_ORDER, plainText, toMarkdown, walk } from "../shared/pm";
import { mdToDoc } from "../shared/md";
import { convertDoc, convertedText, sourceText, type SyNode } from "../server/import/siyuan-convert";
import { extensions, safeHref, safeStyle } from "../web/editor/schema";

const schema = getSchema(extensions);
const p = (...c: SyNode[]): SyNode => ({ Type: "NodeDocument", ID: "20240101000000-aaaaaaa", Properties: { title: "T" }, Children: [{ Type: "NodeParagraph", ID: "20240101000001-aaaaaaa", Children: c }] });
const first = (d: SyNode) => convertDoc(d).content.content![0]!;

test("the shared mark order and id types match the editor", () => {
  expect(Object.keys(schema.marks)).toEqual(MARK_ORDER);
  for (const t of ID_TYPES) expect(schema.nodes[t]?.spec.attrs?.id, t).toBeDefined();
});

test("code text is unescaped once", () => {
  expect(plainText(first(p({ Type: "NodeTextMark", TextMarkType: "code", TextMarkTextContent: "&lt;b&gt; &amp;lt;" })))).toBe("<b> &lt;");
});

test("references keep their id, and siyuan:// links become references", () => {
  const c = first(p(
    { Type: "NodeTextMark", TextMarkType: "block-ref strong", TextMarkBlockRefID: "20230101000000-bbbbbbb", TextMarkBlockRefSubtype: "d", TextMarkTextContent: "Other" },
    { Type: "NodeTextMark", TextMarkType: "a", TextMarkAHref: "siyuan://blocks/20230101000000-ccccccc?focus=1", TextMarkTextContent: "link" },
  )).content!;
  expect(c[0]).toEqual({ type: "blockRef", attrs: { id: "20230101000000-bbbbbbb", label: "Other", dynamic: true }, marks: [{ type: "bold" }] });
  expect(c[1]!.attrs!.id).toBe("20230101000000-ccccccc");
});

test("dangerous styles and links are dropped", () => {
  expect(safeStyle("color: red; background-image: url(https://x); position: fixed; background-color: var(--b3-font-background1)")).toBe("color: red; background-color: var(--b3-font-background1)");
  expect(safeHref("javascript:alert(1)")).toBe("");
  expect(safeHref("https://a.b")).toBe("https://a.b");
});

describe("markdown", () => {
  const md = ["# Head", "", "Some **bold** and *it* with $a_1 * b_2$ and `co$de$`, costs $5 and $6.", "", "- one", "  - two", "- [ ] nope", "", "$$", "x < y", "$$", "", "| a | b |", "| --- | --- |", "| 1 | 2 |", "", "> [!TIP] Title", "> Body"].join("\n");
  test("parses into valid notes", () => {
    const d = mdToDoc(md);
    schema.nodeFromJSON(d).check();
    const kinds: string[] = [];
    walk(d, (n) => kinds.push(n.type));
    for (const k of ["heading", "mathInline", "mathBlock", "table", "callout", "taskList"]) expect(kinds).toContain(k);
    const maths: string[] = [];
    walk(d, (n) => { if (n.type === "mathInline") maths.push(n.attrs!.latex); });
    expect(maths).toEqual(["a_1 * b_2"]);
  });
  test("survives a round trip", () => {
    const once = toMarkdown(mdToDoc(md));
    expect(toMarkdown(mdToDoc(once))).toBe(once);
  });
});

const guide = process.env.SIYUAN_GUIDE;
test.skipIf(!guide)("the whole SiYuan guide converts without losing text", () => {
  const files = [...new Bun.Glob("**/*.sy").scanSync({ cwd: guide!, dot: true })];
  const avs = new Map([...new Bun.Glob("**/storage/av/*.json").scanSync({ cwd: guide!, dot: true })].map((f) => [f.match(/([^/]+)\.json$/)![1]!, JSON.parse(readFileSync(`${guide}/${f}`, "utf8"))]));
  const kinds = new Map<string, number>(), bad: string[] = [];
  for (const f of files) {
    const root = JSON.parse(readFileSync(`${guide}/${f}`, "utf8")) as SyNode;
    const c = convertDoc(root, { av: (id) => avs.get(id) ?? null });
    for (const n of c.notes) kinds.set(n.kind, (kinds.get(n.kind) ?? 0) + 1);
    try { schema.nodeFromJSON(c.content).check(); } catch (e) { bad.push(`${f} ${c.title}: ${e}`); }
    const av = new Set<string>();
    (function find(n: SyNode) { if (n.Type === "NodeAttributeView") av.add(n.ID!); n.Children?.forEach(find); })(root);
    const a = sourceText(root), b = convertedText(c.content, av);
    if (a !== b) { let i = 0; while (a[i] === b[i]) i++; bad.push(`${f} ${c.title}: text differs at "${a.slice(i - 20, i + 40)}" vs "${b.slice(i - 20, i + 40)}"`); }
    schema.nodeFromJSON(mdToDoc(toMarkdown(c.content))).check();
  }
  console.log(files.length, "notes;", Object.fromEntries(kinds));
  expect(files.length).toBeGreaterThan(400);
  expect(bad).toEqual([]);
});
