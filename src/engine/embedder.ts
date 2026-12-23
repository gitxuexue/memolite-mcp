import {Worker} from 'node:worker_threads';
import {normalize} from './vector.js';
export type EmbeddingState='disabled'|'idle'|'loading'|'ready'|'unavailable';
export interface Embedder {readonly model:string; status:EmbeddingState; embed(text:string):Promise<Float32Array|null>; close():Promise<void>}
export class LocalEmbedder implements Embedder {
 status:EmbeddingState; private worker?:Worker;private next=0;private warmup?:ReturnType<typeof setTimeout>;
 private waiters=new Map<number,{finish:(v:Float32Array|null)=>void; timer:ReturnType<typeof setTimeout>}>();
 constructor(readonly model='Xenova/all-MiniLM-L6-v2',private readonly disabled=false,private readonly offline=false,private readonly inferenceTimeout=5000){this.status=disabled?'disabled':'idle'}
 private fail(){if(this.warmup)clearTimeout(this.warmup);this.warmup=undefined;this.status='unavailable';for(const w of this.waiters.values()){clearTimeout(w.timer);w.finish(null)}this.waiters.clear();void this.worker?.terminate();this.worker=undefined}
 start(){
   if(this.status!=='idle')return;
   this.status='loading';
   try{
    const worker=new Worker(new URL('./embedding-worker.js',import.meta.url),{workerData:{model:this.model,offline:this.offline},execArgv:[],stdout:true,stderr:true});
    this.worker=worker;this.warmup=setTimeout(()=>this.fail(),120000);this.warmup.unref();worker.stdout.resume();worker.stderr.resume();worker.unref();
    worker.on('message',(m:{type:string;id?:number;vector?:Float32Array})=>{
     if(m.type==='ready'){if(this.warmup)clearTimeout(this.warmup);this.warmup=undefined;this.status='ready';return}
     if(m.type==='failed'){this.fail();return}
     if(m.id===undefined)return;const w=this.waiters.get(m.id);if(!w)return;
     this.waiters.delete(m.id);clearTimeout(w.timer);
     try{w.finish(m.vector?normalize(m.vector):null)}catch{w.finish(null)}
    });
    worker.on('error',()=>this.fail());
    worker.on('exit',()=>{if(this.worker===worker)this.fail()});
   }catch{this.fail()}
 }
 async embed(text:string):Promise<Float32Array|null>{
  this.start();
  if(this.status!=='ready'||!this.worker)return null;
  const id=++this.next;
  return new Promise(resolve=>{
   const timer=setTimeout(()=>{this.waiters.delete(id);resolve(null);this.fail()},this.inferenceTimeout);
   this.waiters.set(id,{finish:resolve,timer});this.worker!.postMessage({id,text})
  })
 }
 async ready(timeout=30000):Promise<boolean>{
  this.start(); const start=Date.now();while(this.status==='loading'&&Date.now()-start<timeout)await new Promise(r=>setTimeout(r,100));
  return this.status==='ready';
 }
 async close(){if(this.warmup)clearTimeout(this.warmup);this.warmup=undefined;const w=this.worker;this.worker=undefined;for(const p of this.waiters.values()){clearTimeout(p.timer);p.finish(null)}this.waiters.clear();if(w)await w.terminate()}
}
