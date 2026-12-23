#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {existsSync, openSync, closeSync, unlinkSync} from 'node:fs';
import {resolve} from 'node:path';
import {defaultPath,openDatabase} from './db/client.js';
import {Repository} from './db/repository.js';
import {LocalEmbedder} from './engine/embedder.js';
import {MemoryService} from './engine/memory-service.js';
import {serve,VERSION} from './server.js';
const help=`MemoLite MCP ${VERSION}
Persistent project memory. Local database, optional local embeddings.
Usage:
  memolite-mcp [--db PATH] [--no-embedding] [--offline] [--model NAME]
  memolite-mcp doctor [options]      inspect schema/FTS/model configuration
  memolite-mcp backup FILE [options] SQLite consistent backup, never overwrite
  memolite-mcp export [options]      JSON export to stdout (contains memory data)
  memolite-mcp reindex [options]     bounded local model indexing
Options: --db, --model, --no-embedding, --offline, --limit, --help, --version
Environment: MEMOLITE_DB_PATH, MEMOLITE_NO_EMBEDDING, MEMOLITE_OFFLINE, MEMOLITE_MODEL, MEMOLITE_MODEL_CACHE`;
const print=(x:unknown)=>process.stdout.write(typeof x==='string'?x+'\n':JSON.stringify(x,null,2)+'\n');
const truth=(s:string|undefined)=>s==='1'||s?.toLowerCase()==='true';
async function main(){
  const {values,positionals}=parseArgs({allowPositionals:true,options:{db:{type:'string'},model:{type:'string'},'no-embedding':{type:'boolean'},offline:{type:'boolean'},limit:{type:'string'},help:{type:'boolean',short:'h'},version:{type:'boolean',short:'v'}}});
  if(values.help){print(help);return}if(values.version){print(VERSION);return}
  const cmd=positionals[0]??'serve';if(!['serve','doctor','backup','export','reindex'].includes(cmd))throw new Error('Unknown command. See --help.');
  if((cmd==='backup'&&positionals.length!==2)||(cmd!=='backup'&&positionals.length>1))throw new Error('Unexpected arguments');
  const path=values.db??process.env.MEMOLITE_DB_PATH??defaultPath();
  const db=openDatabase(path);
  const embedder=new LocalEmbedder(values.model??process.env.MEMOLITE_MODEL??'Xenova/all-MiniLM-L6-v2',!!values['no-embedding']||truth(process.env.MEMOLITE_NO_EMBEDDING),!!values.offline||truth(process.env.MEMOLITE_OFFLINE));
  const s=new MemoryService(new Repository(db),embedder,path);
  if(cmd==='serve'){
    const server=await serve(s);
    let closed=false;
    const cleanup=async()=>{if(closed)return;closed=true;await embedder.close();if(db.open)db.close()};
    process.stdin.once('end',()=>void cleanup());
    process.once('SIGINT',()=>{void server.close().finally(cleanup)});
    process.once('SIGTERM',()=>{void server.close().finally(cleanup)});
    return;
  }
  try{
    if(cmd==='doctor'){print({ok:true,version:VERSION,sqlite:db.prepare('SELECT sqlite_version() version').get(),fts5:db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') enabled").get(),...s.stats()});return}
    if(cmd==='export'){print({format:'memolite-export-v1',memories:s.repo.exportRows()});return}
    if(cmd==='backup'){
      const dest=resolve(positionals[1]!);if(existsSync(dest))throw new Error('Backup destination exists; refusing overwrite');const fd=openSync(dest,'wx',0o600);closeSync(fd);try{await db.backup(dest)}catch(e){unlinkSync(dest);throw e;}if(process.platform!=='win32'){const {chmodSync}=await import('node:fs');chmodSync(dest,0o600)}print({ok:true,backup:dest});return;
    }
    const limit=Number(values.limit??100);if(!Number.isInteger(limit)||limit<1||limit>1000)throw Error('--limit must be between 1 and 1000');
    if(!await embedder.ready(120000)){print({indexed:0,status:embedder.status,message:'Embeddings unavailable; keyword retrieval remains functional.'});return}
    print(await s.reindex(limit))
  }finally{await embedder.close();if(db.open)db.close()}
}
main().catch(e=>{process.stderr.write('MemoLite: '+(e instanceof Error?e.message:'Unexpected error')+'\n');process.exitCode=1})
