import Database from 'better-sqlite3';
import { mkdirSync, accessSync, constants, statSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
export const SCHEMA=1;
export function defaultPath(cwd=process.cwd()):string {
  try{accessSync(cwd,constants.W_OK);return resolve(cwd,'.memolite.db')}
  catch{return join(homedir(),'.memolite','projects',createHash('sha256').update(resolve(cwd)).digest('hex').slice(0,24)+'.db')}
}
export function openDatabase(path:string):Database.Database {
  if(path!==':memory:')mkdirSync(dirname(resolve(path)),{recursive:true,mode:0o700});
  // Protect newly generated private data on POSIX; never weaken existing mode.
  const previous=process.umask(0o077);
  let db:Database.Database;
  try{db=new Database(path)}finally{process.umask(previous)}
  db.pragma('busy_timeout = 5000');db.pragma('foreign_keys = ON');db.pragma('journal_mode = WAL');
  const v=db.pragma('user_version',{simple:true}) as number;
  if(v>SCHEMA){db.close();throw new Error('Database schema is newer than this version');}
  if(v===0) db.transaction(()=>{
    db.exec(`
CREATE TABLE IF NOT EXISTS memories(
id TEXT PRIMARY KEY,content TEXT NOT NULL,lexical TEXT NOT NULL,hash TEXT NOT NULL,
category TEXT NOT NULL CHECK(category IN('architecture','pitfall','preference','convention','general')),
tags TEXT NOT NULL DEFAULT '[]',scope TEXT NOT NULL CHECK(scope IN('project','global')),
importance INTEGER NOT NULL CHECK(importance BETWEEN 1 AND 5),
embedding BLOB,embedding_model TEXT,embedding_dim INTEGER,
access_count INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,last_accessed_at INTEGER NOT NULL,
revision INTEGER NOT NULL DEFAULT 1,UNIQUE(scope,category,hash));
CREATE INDEX IF NOT EXISTS idx_category_scope ON memories(category,scope);
CREATE INDEX IF NOT EXISTS idx_updated ON memories(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_model ON memories(embedding_model,embedding_dim);
CREATE TABLE IF NOT EXISTS revisions(memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, changed_at INTEGER NOT NULL,PRIMARY KEY(memory_id,revision));
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(lexical,tags,category,content='memories',content_rowid='rowid',tokenize='unicode61');
CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN INSERT INTO memories_fts(rowid,lexical,tags,category) VALUES(new.rowid,new.lexical,new.tags,new.category);END;
CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN INSERT INTO memories_fts(memories_fts,rowid,lexical,tags,category) VALUES('delete',old.rowid,old.lexical,old.tags,old.category);END;
CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF lexical,tags,category ON memories BEGIN INSERT INTO memories_fts(memories_fts,rowid,lexical,tags,category) VALUES('delete',old.rowid,old.lexical,old.tags,old.category); INSERT INTO memories_fts(rowid,lexical,tags,category) VALUES(new.rowid,new.lexical,new.tags,new.category);END;
PRAGMA user_version=1;
`)
  })();
  return db;
}
export function dbBytes(path:string):number {
 if(path===':memory:')return 0;
 return [path,path+'-wal',path+'-shm'].reduce((n,p)=>{try{return n+statSync(p).size}catch{return n}},0)
}
