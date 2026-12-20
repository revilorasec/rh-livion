// IBGE CNEFE 2022. Read a public municipal archive locally, keeping only matching streets.
const base='https://ftp.ibge.gov.br/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/Censo_Demografico_2022/Arquivos_CNEFE/CSV/Municipio/';
function normal(x){return x.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim()}
function streetKey(x){return normal(x).replace(/^(R|AV|TV|AL) /,(_,a)=>({R:'RUA',AV:'AVENIDA',TV:'TRAVESSA',AL:'ALAMEDA'})[a]+' ').replace(/\b(DR|VER|PROF|PRES|DEP|CEL|ENG) /g,(_,a)=>({DR:'DOUTOR',VER:'VEREADOR',PROF:'PROFESSOR',PRES:'PRESIDENTE',DEP:'DEPUTADO',CEL:'CORONEL',ENG:'ENGENHEIRO'})[a]+' ')}
async function csv(blob,consume){
 const header=new DataView(await blob.slice(0,30).arrayBuffer());
 if(header.getUint32(0,true)!==0x04034b50||header.getUint16(8,true)!==8)throw Error('ZIP');
 const start=30+header.getUint16(26,true)+header.getUint16(28,true),size=header.getUint32(18,true);
 if(!size||start+size>blob.size)throw Error('ZIP');
 const reader=blob.slice(start,start+size).stream().pipeThrough(new DecompressionStream('deflate-raw')).pipeThrough(new TextDecoderStream()).getReader();
 let tail='';
 for(;;){
   const {done,value}=await reader.read();if(done)break;
   const lines=(tail+value).split('\n');tail=lines.pop();
   for(const line of lines)consume(line);
 }
 if(tail)consume(tail);
}
function resolveStreet(rows,key){
 if(!rows.length)return null;
 const area=rows.filter(r=>key.bairro&&r.area===normal(key.bairro));
 const postal=rows.filter(r=>key.cep&&r.cep===key.cep);
 const group=postal.length?postal:area.length?area:rows;
 const numbers=group.filter(r=>r.n===key.number&&r.n>0);
 const warning=key.cep&&!postal.length?' · conferir CEP':'';
 if(numbers.length){
   const counts=new Map();
   for(const r of numbers){const k=r.g.join();counts.set(k,(counts.get(k)||0)+1)}
   const best=numbers.slice().sort((a,b)=>counts.get(b.g.join())-counts.get(a.g.join()))[0];
   const nearby=numbers.filter(r=>Math.hypot(r.g[0]-best.g[0],r.g[1]-best.g[1])<0.0004);
   if(nearby.length>numbers.length*0.75){
     const approx=nearby.length!==numbers.length||best.quality!=='1';
     return {g:best.g,label:(approx?'Número estimado':'Rua e número')+' · IBGE 2022'+warning};
   }
   return null;
 }
 if(new Set(group.map(r=>r.area)).size>1&&!postal.length&&!area.length)return null;
 const same=group.filter(r=>r.n>0&&r.n%2===key.number%2).sort((a,b)=>a.n-b.n);
 const lo=same.filter(r=>r.n<key.number).pop(),hi=same.find(r=>r.n>key.number);
 if(lo&&hi&&hi.n-lo.n<=120&&Math.hypot(lo.g[0]-hi.g[0],lo.g[1]-hi.g[1])<0.0015){
   return {g:lo.g.map((v,i)=>v+(hi.g[i]-v)*(key.number-lo.n)/(hi.n-lo.n)),label:'Entre números vizinhos · estimativa'+warning};
 }
 return {g:group[Math.floor(group.length/2)].g,label:'Rua aproximada'+warning};
}
async function findPoints(path,keys){
 if(!/^\d{2}_[A-Z]{2}\/\d{7}_[\w%-]+\.zip$/.test(path))throw Error('Município');
 const url=base+path;
 let cache;
 try{cache=await caches.open('rh-cnefe-2022-v1')}catch{}
 let blob;
 try{blob=await (await cache?.match(url))?.blob()}catch{}
 const cached=!!blob;
 if(!blob){
   const res=await fetch(url,{referrerPolicy:'no-referrer',credentials:'omit',signal:AbortSignal.timeout(120000)});
   if(!res.ok)throw Error('IBGE');
   blob=await res.blob();
 }
 const roads=new Map(keys.map(k=>[streetKey(k.street),[]]));
 let prev='',bucket;
 await csv(blob,line=>{
   const c=line.split(';');
   if(c.length!==34)return;
   const road=c[10]+' '+c[11]+' '+c[12];
   if(road!==prev){prev=road;bucket=roads.get(streetKey(road))}
   if(!bucket)return;
   const g=[+c[25],+c[26]];
   if(!(g[0]>=-34&&g[0]<=6&&g[1]>=-74&&g[1]<=-32))return;
   bucket.push({g,n:+c[13],area:normal(c[9]),cep:c[8].padStart(8,'0'),quality:c[27]});
 });
 if(cache&&!cached&&blob.size<64000000)try{
   const urls=await cache.keys();
   while(urls.length>=4)await cache.delete(urls.shift());
   await cache.put(url,new Response(blob));
 }catch{}
 return keys.map(k=>resolveStreet(roads.get(streetKey(k.street)),k));
}
self.onmessage=async event=>{
 const {path,keys}=event.data;
 try{self.postMessage(await findPoints(path,keys))}catch{self.postMessage(null)}
};
