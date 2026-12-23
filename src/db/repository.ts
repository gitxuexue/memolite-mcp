import type Database from 'better-sqlite3';
import { createHash,randomUUID } from 'node:crypto';
import type { Memory,StoreInput,UpdateInput,ListInput,Filter } from '../types.js';
import {lexicalText,safeMatch} from '../utils/fts-sanitize.js';
import {encode,decode,cosine} from '../engine/vector.js';
type Row=Omit<Memory,'tags'> & {tags:string; embedding:Buffer|null;embedding_model:string|null;embedding_dim:number|null;hash:string;lexical:string};
export const contentHash=(s:string)=>createHash('sha256').update(s.trim()).digest('hex');
export const cleanTags=(tags:string[])=>[...new Set(tags.map(t=>t.trim()).filter(Boolean))].slice(0,10);
function publicRow(r:Row):Memory {const {embedding,embedding_model,embedding_dim,hash,lexical,tags,...rest}=r;return {...rest,tags:JSON.parse(tags) as string[]}}
const filter=(f:Filter,alias='')=>{const p=alias?alias+'.':'';const clauses:string[]=[];const values:string[]=[];if(f.category){clauses.push(p+'category=?');values.push(f.category)}if(f.scope&&f.scope!=='all'){clauses.push(p+'scope=?');values.push(f.scope)}return {sql:clauses.length?' AND '+clauses.join(' AND '):'',values}};
export class Repository {
 constructor(readonly db:Database.Database){}
 row(id:string):Row|undefined{return this.db.prepare('SELECT * FROM memories WHERE id=?').get(id) as Row|undefined}
 get(id:string):Memory|undefined{const r=this.row(id);return r?publicRow(r):undefined}
 exact(input:StoreInput):Memory|undefined{const r=this.db.prepare('SELECT * FROM memories WHERE scope=? AND category=? AND hash=?').get(input.scope,input.category,contentHash(input.content)) as Row|undefined;return r?publicRow(r):undefined}
 private archive(row:Row){this.db.prepare('INSERT INTO revisions(memory_id,revision,snapshot,changed_at) VALUES(?,?,?,?)').run(row.id,row.revision,JSON.stringify(publicRow(row)),Date.now())}
 create(input:StoreInput,vec:Float32Array|null,model:string|null):Memory {
  const id=randomUUID(),now=Date.now();
  this.db.prepare('INSERT INTO memories(id,content,lexical,hash,category,tags,scope,importance,embedding,embedding_model,embedding_dim,created_at,updated_at,last_accessed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,input.content,lexicalText(input.content),contentHash(input.content),input.category,JSON.stringify(cleanTags(input.tags)),input.scope,input.importance,vec?encode(vec):null,vec?model:null,vec?.length??null,now,now,now);
  return this.get(id)!
 }
 update(input:UpdateInput,vec?:Float32Array|null,model?:string|null):Memory {
  return this.db.transaction(()=>{
    const r=this.row(input.id);if(!r)throw new Error('Memory not found');
    if(input.expected_revision!==undefined&&r.revision!==input.expected_revision)throw new Error('Revision conflict; retrieve the current memory before updating');
    const next={content:input.content??r.content,category:input.category??r.category,tags:cleanTags(input.tags??(JSON.parse(r.tags) as string[])),importance:input.importance??r.importance};
    this.archive(r);
    const changed=next.content!==r.content;
    const emb=changed?(vec?encode(vec):null):r.embedding, em=changed?(vec?model??null:null):r.embedding_model, dim=changed?(vec?.length??null):r.embedding_dim;
    this.db.prepare('UPDATE memories SET content=?,lexical=?,hash=?,category=?,tags=?,importance=?,embedding=?,embedding_model=?,embedding_dim=?,updated_at=?,revision=revision+1 WHERE id=?').run(next.content,lexicalText(next.content),contentHash(next.content),next.category,JSON.stringify(next.tags),next.importance,emb,em,dim,Date.now(),r.id);
    return this.get(r.id)!
  })()
 }
 deduplicate(input:StoreInput):Memory|undefined {
  return this.db.transaction(()=>{const found=this.exact(input);if(!found)return undefined;
   const tags=cleanTags([...found.tags,...input.tags]);const importance=Math.max(found.importance,input.importance);
   if(JSON.stringify(tags)===JSON.stringify(found.tags)&&importance===found.importance){this.db.prepare('UPDATE memories SET updated_at=? WHERE id=?').run(Date.now(),found.id);return this.get(found.id)!}
   return this.update({id:found.id,tags,importance});
  })();
 }
 delete(id:string):boolean{return this.db.prepare('DELETE FROM memories WHERE id=?').run(id).changes===1}
 touch(ids:string[]){const stmt=this.db.prepare('UPDATE memories SET access_count=access_count+1,last_accessed_at=? WHERE id=?');this.db.transaction(()=>{const n=Date.now();for(const id of ids)stmt.run(n,id)})()}
 list(input:ListInput):Memory[]{const f=filter(input);const sort={updated_at:'updated_at DESC',importance:'importance DESC, updated_at DESC',access_count:'access_count DESC,updated_at DESC'}[input.sortBy];return (this.db.prepare('SELECT * FROM memories WHERE 1=1'+f.sql+' ORDER BY '+sort+', id LIMIT ? OFFSET ?').all(...f.values,input.limit,input.offset) as Row[]).map(publicRow)}
 keyword(query:string,f:Filter,limit=30):string[]{
  const q=safeMatch(query),fl=filter(f,'m');const out:string[]=[];
  const literal=this.db.prepare('SELECT m.id FROM memories m WHERE instr(lower(m.content),lower(?))>0'+fl.sql+' ORDER BY m.importance DESC,m.updated_at DESC,m.id LIMIT ?').all(query,...fl.values,limit) as {id:string}[];
  out.push(...literal.map(r=>r.id));
  if(q&&out.length<limit){const rows=this.db.prepare('SELECT m.id FROM memories_fts JOIN memories m ON m.rowid=memories_fts.rowid WHERE memories_fts MATCH ?'+fl.sql+' ORDER BY bm25(memories_fts), m.id LIMIT ?').all(q,...fl.values,limit) as {id:string}[];for(const r of rows)if(!out.includes(r.id)&&out.length<limit)out.push(r.id)}
  return out;
 }
 semantic(vec:Float32Array,model:string,f:Filter,limit=30):Array<{id:string;similarity:number}> {
  const fl=filter(f);const rows=this.db.prepare('SELECT id,embedding FROM memories WHERE embedding_model=? AND embedding_dim=? AND embedding IS NOT NULL'+fl.sql).iterate(model,vec.length,...fl.values) as Iterable<{id:string;embedding:Buffer}>;
  const best:Array<{id:string;similarity:number}>=[];
  for(const row of rows){try{const similarity=cosine(vec,decode(row.embedding));if(similarity<=0)continue;if(best.length>=limit && similarity<best[best.length-1]!.similarity)continue;best.push({id:row.id,similarity});best.sort((a,b)=>b.similarity-a.similarity||a.id.localeCompare(b.id));if(best.length>limit)best.pop()}catch{/* malformed historical vectors cannot poison searches */}}
  return best;
 }
 stats(){const t=this.db.prepare('SELECT COUNT(*) total, SUM(embedding IS NOT NULL) embedded FROM memories').get() as {total:number;embedded:number|null};return {total:t.total,embedded:t.embedded??0,categories:this.db.prepare('SELECT category,COUNT(*) count FROM memories GROUP BY category ORDER BY category').all(),scopes:this.db.prepare('SELECT scope,COUNT(*) count FROM memories GROUP BY scope ORDER BY scope').all()}}
 history(id:string):unknown[]{return this.db.prepare('SELECT revision,snapshot,changed_at FROM revisions WHERE memory_id=? ORDER BY revision DESC LIMIT 50').all(id).map((r:any)=>({...r,snapshot:JSON.parse(r.snapshot)}))}
 missingCount(model:string):number{return (this.db.prepare("SELECT COUNT(*) n FROM memories WHERE embedding_model IS NULL OR embedding_model<>?").get(model) as {n:number}).n}
 missing(model:string,limit:number):Array<{id:string;content:string;revision:number}>{return this.db.prepare('SELECT id,content,revision FROM memories WHERE embedding_model IS NULL OR embedding_model<>? ORDER BY updated_at DESC,id LIMIT ?').all(model,limit) as Array<{id:string;content:string;revision:number}>}
 setEmbedding(id:string,revision:number,vec:Float32Array,model:string):boolean{return this.db.prepare('UPDATE memories SET embedding=?,embedding_model=?,embedding_dim=? WHERE id=? AND revision=?').run(encode(vec),model,vec.length,id,revision).changes===1}
 recent():Memory[]{return (this.db.prepare("SELECT * FROM memories WHERE importance>=3 ORDER BY updated_at DESC,id LIMIT 10").all() as Row[]).map(publicRow)}
 exportRows():Memory[]{return (this.db.prepare('SELECT * FROM memories ORDER BY created_at,id').all() as Row[]).map(publicRow)}
}
