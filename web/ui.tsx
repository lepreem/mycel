import { FileText } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { localSrc } from "./editor/schema";
import { Popup } from "./editor/menus";

export function DocIcon({ icon, size = 16 }: { icon?: string; size?: number }) {
  if (!icon) return <FileText size={size} strokeWidth={1.7} className="doc-icon" />;
  if (icon.startsWith("emojis/")) return <img className="doc-icon" src={localSrc(icon)} width={size} height={size} alt="" />;
  return <span className="doc-icon emoji" style={{ fontSize: size * 0.95 }}>{icon}</span>;
}

const EMOJI = "📝 📓 📔 📚 📖 📌 📎 🗂️ 🗓️ ✅ 🎯 💡 🔥 ⭐ 🌱 🌿 🍄 🌳 🌊 🌙 ☀️ ⚡ 🧠 🧪 🔬 🧬 📐 ∑ 💻 🛠️ ⚙️ 🔒 🔑 🚀 ✈️ 🗺️ 🏠 🏔️ 🎨 🎵 🎬 📷 🎮 🏃 🏋️ 🍳 ☕ 💼 💰 📈 🎓 ✏️ 💬 ❤️ 👋 👥 🤖 👻 🐙 🦊 🐝 🦉".split(" ");
export function IconPicker({ value, onPick }: { value: string; onPick: (v: string) => void }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  const done = (v: string) => { onPick(v); setRect(null); };
  return <>
    <button ref={ref} type="button" className="icon-pick" aria-label="Change icon" title="Change icon" onClick={() => setRect(ref.current!.getBoundingClientRect())}><DocIcon icon={value} size={30} /></button>
    {rect && <Popup rect={rect} onClose={() => setRect(null)} className="emoji-pop">
      <div>{EMOJI.map((e) => <button key={e} type="button" onClick={() => done(e)}>{e}</button>)}</div>
      <footer><input aria-label="Any emoji" placeholder="Or paste any emoji" onKeyDown={(e) => { if (e.key === "Enter" && e.currentTarget.value.trim()) done([...new Intl.Segmenter().segment(e.currentTarget.value.trim())][0]!.segment); }} /><button type="button" className="chip-btn" onClick={() => done("")}>Remove</button></footer>
    </Popup>}
  </>;
}

export function Dialog({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className={wide ? "is-wide" : ""} aria-label={title} onClose={onClose} onPointerDown={(e) => e.target === ref.current && ref.current.close()}>
      <div className="dialog-body"><h2>{title}</h2>{children}</div>
    </dialog>
  );
}
