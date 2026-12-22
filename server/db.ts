import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Notes live outside the code folder, so deleting or re-cloning the app never touches them.
export const DATA_DIR = process.env.MYCEL_DATA ?? join(homedir(), "Mycel");
export const ASSET_DIR = join(DATA_DIR, "assets");
mkdirSync(ASSET_DIR, { recursive: true });

const file = join(DATA_DIR, "mycel.db");
export const db = new Database(file, { create: true, strict: true });
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");

db.exec(`
CREATE TABLE IF NOT EXISTS notebooks (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT '', sort REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS docs (
  id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL, parent_id TEXT, title TEXT NOT NULL, icon TEXT NOT NULL DEFAULT '',
  sort REAL NOT NULL DEFAULT 0, created TEXT NOT NULL, updated TEXT NOT NULL,
  content TEXT NOT NULL, ial TEXT NOT NULL DEFAULT '{}', words INTEGER NOT NULL DEFAULT 0,
  path TEXT NOT NULL DEFAULT '', hpath TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL DEFAULT 1,
  -- The revision an import wrote. While rev still equals it, a re-import may safely replace the note.
  imported_rev INTEGER, imported_updated TEXT,
  deleted_at TEXT, deleted_with TEXT
);
CREATE INDEX IF NOT EXISTS docs_parent ON docs (parent_id);

-- Derived from docs.content on every save. The "blocks" view below matches SiYuan's table, so
-- embedded SQL queries written for SiYuan keep working.
CREATE TABLE IF NOT EXISTS blk (
  rowid INTEGER PRIMARY KEY, id TEXT NOT NULL, parent_id TEXT NOT NULL, root_id TEXT NOT NULL, type TEXT NOT NULL,
  subtype TEXT NOT NULL, name TEXT NOT NULL, alias TEXT NOT NULL, memo TEXT NOT NULL, tag TEXT NOT NULL,
  content TEXT NOT NULL, markdown TEXT NOT NULL, ial TEXT NOT NULL, sort INTEGER NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS blk_id ON blk (id);
CREATE INDEX IF NOT EXISTS blk_root ON blk (root_id);
CREATE TABLE IF NOT EXISTS links (block_id TEXT NOT NULL, root_id TEXT NOT NULL, def_block_id TEXT NOT NULL, content TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS links_root ON links (root_id);
CREATE INDEX IF NOT EXISTS links_def ON links (def_block_id);
CREATE TABLE IF NOT EXISTS doc_tags (root_id TEXT NOT NULL, tag TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS doc_tags_root ON doc_tags (root_id);
CREATE INDEX IF NOT EXISTS doc_tags_tag ON doc_tags (tag);
CREATE TABLE IF NOT EXISTS attributes (id TEXT, name TEXT, value TEXT, type TEXT, block_id TEXT, root_id TEXT, box TEXT, path TEXT);
CREATE INDEX IF NOT EXISTS attributes_root ON attributes (root_id);
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(content, tokenize = 'trigram');

CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY, doc_id TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, created TEXT NOT NULL, reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS history_doc ON history (doc_id, id);
CREATE TABLE IF NOT EXISTS cards (
  block_id TEXT PRIMARY KEY, state TEXT NOT NULL, due TEXT NOT NULL, created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cards_due ON cards (due);
CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY, block_id TEXT NOT NULL, rating INTEGER NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS activity (day TEXT PRIMARY KEY, saves INTEGER NOT NULL DEFAULT 0);

CREATE VIEW IF NOT EXISTS blocks AS
  SELECT b.id, b.parent_id, b.root_id, '' AS hash, d.notebook_id AS box, d.path, d.hpath, b.name, b.alias, b.memo, b.tag,
         b.content, b.content AS fcontent, b.markdown, length(b.content) AS length, b.type, b.subtype, b.ial, b.sort, b.created, b.updated
  FROM blk b JOIN docs d ON d.id = b.root_id WHERE d.deleted_at IS NULL;
CREATE VIEW IF NOT EXISTS refs AS
  SELECT l.block_id || '-' || l.def_block_id AS id, l.def_block_id, t.root_id AS def_block_root_id, l.block_id, l.root_id,
         d.notebook_id AS box, d.path, l.content, l.content AS markdown, 'ref_id' AS type
  FROM links l JOIN docs d ON d.id = l.root_id LEFT JOIN blk t ON t.id = l.def_block_id WHERE d.deleted_at IS NULL;
`);

// Queries embedded in notes run here. The connection can't write, whatever the SQL says.
export const readonly = new Database(file, { readonly: true, strict: true });
readonly.exec("PRAGMA query_only = 1; PRAGMA busy_timeout = 5000;");
