import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Opens the SQLite database at `dbPath`, creating its parent directory if
 * needed. File-backed databases use WAL journaling; `:memory:` databases
 * (used in tests) skip both. Foreign key enforcement is always on, so
 * `ON DELETE CASCADE` and the `REFERENCES` constraints actually apply.
 */
export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('foreign_keys = ON');
  if (dbPath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  return db;
}

/** Applies `schema.sql` (next to this module) to an open database. */
export function initSchema(db) {
  const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  db.exec(sql);
}
