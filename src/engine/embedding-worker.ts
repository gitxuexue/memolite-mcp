import {homedir} from 'node:os';
import {join} from 'node:path';
import {parentPort,workerData} from 'node:worker_threads';
if(!parentPort)throw new Error('Embedding worker requires parent');
const port=parentPort;
const {model,offline}=workerData as {model:string;offline:boolean};
try{
 // Dynamic specifier allows builds and keyword-only installs without the optional dependency.
 const packageName='@huggingface/transformers';
 const {pipeline,env}=await import(packageName);
 env.allowRemoteModels=!offline;
 env.cacheDir=process.env.MEMOLITE_MODEL_CACHE??join(process.env.LOCALAPPDATA??homedir(),'.cache','memolite','models');
 const extractor=await pipeline('feature-extraction',model,{dtype:'q8',local_files_only:offline});
 port.postMessage({type:'ready'});
 port.on('message',async (m:{id:number; text:string})=>{
   try{
     const out=await extractor(m.text,{pooling:'mean',normalize:true});
     const values=Float32Array.from(out.data as Float32Array);
     port.postMessage({type:'result',id:m.id,vector:values},[values.buffer]);
   }catch{port.postMessage({type:'error',id:m.id})}
 });
}catch{port.postMessage({type:'failed'})}
