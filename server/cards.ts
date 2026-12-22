// Flashcards: any block can be one. Scheduling is FSRS, the same algorithm SiYuan uses.
import { createEmptyCard, fsrs, type Card, type Grade } from "ts-fsrs";
import { db } from "./db";
import { getBlock, HttpError } from "./docs";

const scheduler = fsrs({ enable_fuzz: true });
const revive = (s: string): Card => {
  const c = JSON.parse(s);
  return { ...c, due: new Date(c.due), ...(c.last_review ? { last_review: new Date(c.last_review) } : {}) };
};

export function addCard(blockId: string) {
  if (!db.query("SELECT 1 FROM blk WHERE id = ?").get(blockId)) throw new HttpError(404, "Save the note first, then make the card");
  const c = createEmptyCard();
  db.query("INSERT INTO cards (block_id, state, due, created) VALUES (?,?,?,?) ON CONFLICT (block_id) DO NOTHING").run(blockId, JSON.stringify(c), c.due.toISOString(), new Date().toISOString());
}
export const removeCard = (blockId: string) => void db.query("DELETE FROM cards WHERE block_id = ?").run(blockId);

export function nextCard() {
  const now = new Date();
  const row = db.query<{ block_id: string; state: string }, [string]>(
    "SELECT c.block_id, c.state FROM cards c JOIN blocks b ON b.id = c.block_id WHERE c.due <= ? ORDER BY c.due LIMIT 1").get(now.toISOString());
  const left = db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM cards c JOIN blocks b ON b.id = c.block_id WHERE c.due <= ?").get(now.toISOString())!.n;
  const total = db.query<{ n: number }, []>("SELECT count(*) AS n FROM cards c JOIN blocks b ON b.id = c.block_id").get()!.n;
  if (!row) {
    const next = db.query<{ due: string }, []>("SELECT c.due FROM cards c JOIN blocks b ON b.id = c.block_id ORDER BY c.due LIMIT 1").get();
    return { card: null, left, total, next: next?.due ?? null };
  }
  const preview = scheduler.repeat(revive(row.state), now);
  return {
    card: { ...getBlock(row.block_id)!, intervals: ([1, 2, 3, 4] as Grade[]).map((g) => preview[g].card.due.getTime() - now.getTime()) },
    left, total, next: null,
  };
}

export function review(blockId: string, rating: number) {
  if (![1, 2, 3, 4].includes(rating)) throw new HttpError(400, "Bad rating");
  const row = db.query<{ state: string }, [string]>("SELECT state FROM cards WHERE block_id = ?").get(blockId);
  if (!row) throw new HttpError(404, "Card not found");
  const { card } = scheduler.next(revive(row.state), new Date(), rating as Grade);
  db.transaction(() => {
    db.query("UPDATE cards SET state = ?, due = ? WHERE block_id = ?").run(JSON.stringify(card), card.due.toISOString(), blockId);
    db.query("INSERT INTO reviews (block_id, rating, at) VALUES (?,?,?)").run(blockId, rating, new Date().toISOString());
  })();
}
