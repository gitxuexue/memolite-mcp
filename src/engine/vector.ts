export function normalize(v:Float32Array):Float32Array {
  if(!v.length || v.some(x=>!Number.isFinite(x)))throw new Error('Invalid embedding');
  let n=0;for(const x of v)n+=x*x;if(n===0)throw new Error('Zero embedding');
  const scale=Math.sqrt(n);return Float32Array.from(v,x=>x/scale);
}
export function encode(v:Float32Array):Buffer {
  const b=Buffer.alloc(v.length*4);v.forEach((x,i)=>b.writeFloatLE(x,i*4));return b;
}
export function decode(b:Buffer):Float32Array {
  if(!b.length||b.length%4!==0)throw new Error('Invalid vector blob');
  const v=new Float32Array(b.length/4);for(let i=0;i<v.length;i++)v[i]=b.readFloatLE(i*4);return v;
}
export function cosine(a:Float32Array,b:Float32Array):number {
  if(!a.length || a.length!==b.length) return -1;
  let ab=0,aa=0,bb=0;
  for(let i=0;i<a.length;i++){const x=a[i]!,y=b[i]!;ab+=x*y;aa+=x*x;bb+=y*y}
  return aa&&bb&&Number.isFinite(ab)?Math.max(-1,Math.min(1,ab/Math.sqrt(aa*bb))):0;
}
