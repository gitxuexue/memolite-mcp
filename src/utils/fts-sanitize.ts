const segmenter = new Intl.Segmenter(undefined,{granularity:'word'});
const words = (text:string):string[]=>Array.from(text.normalize('NFKC').matchAll(/[\p{L}\p{N}_]+/gu),m=>m[0]);
// Keep code identifiers and add language-aware segmentations for scripts without spaces.
export function tokens(text:string):string[] {
  const normalized=text.normalize('NFKC');
  const pieces=words(normalized);
  // CJK bigrams/trigrams support substring retrieval independent of ICU segmentation.
  for(const match of normalized.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu)){const chars=Array.from(match[0]); for(let i=0;i<chars.length;i++){if(i+1<chars.length)pieces.push(chars.slice(i,i+2).join(""));if(i+2<chars.length)pieces.push(chars.slice(i,i+3).join(""))}}
  for(const part of segmenter.segment(normalized)) if(part.isWordLike) pieces.push(...words(part.segment));
  return [...new Set(pieces.map(x=>x.toLowerCase()))];
}
export function lexicalText(content:string):string { return content.normalize('NFKC')+' '+tokens(content).join(' '); }
export function safeMatch(query:string):string|null {
  const terms=tokens(query).filter(t=>t.length<=128).slice(0,32);
  return terms.length?terms.map(t=>'"'+t.replaceAll('"','""')+'"').join(' OR '):null;
}
export function overlap(a:string,b:string):number {
  const A=new Set(tokens(a)),B=new Set(tokens(b)); if(!A.size||!B.size)return 0;
  let common=0;for(const x of A)if(B.has(x))common++;
  return common/(A.size+B.size-common);
}
