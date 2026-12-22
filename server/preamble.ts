// The LaTeX preamble every formula uses. One for all notes, kept in the database so exports carry it.
import { fromSiyuanMacros, parsePreamble } from "../shared/preamble";
import { db } from "./db";
import { publish } from "./events";

export const getPreamble = () => db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'preamble'").get()?.value ?? "";

export function savePreamble(text: string, client?: string) {
  db.query("INSERT INTO settings (key, value) VALUES ('preamble', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(text);
  publish({ type: "preamble", client });
}

/** Adds the macros set up in SiYuan, leaving out any command you've already defined here. */
export function addSiyuanMacros(json: string): number {
  const now = getPreamble(), have = new Set(parsePreamble(now).commands.map((c) => c.name));
  const fresh = fromSiyuanMacros(json).filter((m) => !have.has(m.name));
  if (fresh.length) savePreamble(`${now.trim() ? now.trimEnd() + "\n\n" : ""}% From SiYuan\n${fresh.map((m) => m.tex).join("\n")}\n`);
  return fresh.length;
}
