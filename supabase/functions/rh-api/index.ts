import { portalContext } from '../_shared/portal-context.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const TENANT_ID='911e1aee-070e-421b-ae71-439f01c2263e';
const CLIENT_ID='88cf5cba-9f67-467d-8a51-9638200bed52';
const ALLOWED_ORIGINS=new Set([
  'https://portal.livionsolutions.com.br',
  'https://revilorasec.github.io',
  'https://kvfjjtkwxxbvzlicwnrz.supabase.co',
  'http://localhost:3000',
  'http://localhost:5173'
]);
const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false}});
const VACATION_BUCKET='rh-vacation-files';
const STAFF_BUCKET='rh-staff-files';
const MAX_FILE_SIZE=10*1024*1024;
const ALLOWED_MIME=new Set(['application/pdf','image/jpeg','image/png','image/webp','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document']);
const MIME_BY_EXT:Record<string,string>={pdf:'application/pdf',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};

function cors(origin:string|null){const o=origin&&ALLOWED_ORIGINS.has(origin)?origin:'https://portal.livionsolutions.com.br';return {'Cache-Control':'private, no-store','Access-Control-Expose-Headers':'X-RH-File, X-RH-Type','Access-Control-Allow-Origin':o,'Vary':'Origin','Access-Control-Allow-Headers':'authorization, content-type','Access-Control-Allow-Methods':'GET,PUT,POST,DELETE,OPTIONS','Content-Type':'application/json'};}
function reply(origin:string|null,status:number,data:unknown){return new Response(JSON.stringify(data),{status,headers:cors(origin)});}
function bearer(req:Request){const v=req.headers.get('authorization')||'';if(!v.startsWith('Bearer ')||v.length>9000)throw new Error('UNAUTHENTICATED');return v.slice(7);}
function claims(token:string){try{const p=token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');return JSON.parse(atob(p));}catch{return {};}}
function email(value:unknown){return String(value||'').trim().toLowerCase();}
async function identity(req:Request){const context=await portalContext(req,'rh');return {email:context.user.email,name:context.user.name,context};}
async function rhAccess(req:Request){const me=await identity(req);const q=await db.from('portal_users').select('*').eq('email',me.email).maybeSingle();if(q.error||!q.data||!q.data.active)throw new Error('FORBIDDEN');const u=q.data;const admin=me.context.administrator===true;const apps=Array.isArray(u.apps)?u.apps:[];if(!admin&&!apps.includes('rh'))throw new Error('FORBIDDEN');const actions=admin?['*']:(Array.isArray(me.context.actions)?me.context.actions:[]);return {me,u,admin,actions,userType:String(u.user_type||'INTERNO')};}
function has(actions:string[],key:string){return actions.includes('*')||actions.includes(key);}
function canReadDocuments(ctx:any){return ctx.userType==='INTERNO'&&(ctx.admin||has(ctx.actions,'rh.visualizar_documentos')||has(ctx.actions,'rh.editar_funcionarios'));}
function canWriteDocuments(ctx:any){return ctx.userType==='INTERNO'&&(ctx.admin||has(ctx.actions,'rh.editar_funcionarios'));}
function canReadRecruiting(ctx:any){
  return ctx.userType==='INTERNO' && (ctx.admin || (has(ctx.actions,'rh.visualizar_documentos') && has(ctx.actions,'rh.visualizar_dados_sensiveis')));
}
function canEditRecruiting(ctx:any){return canReadRecruiting(ctx) && (ctx.admin || has(ctx.actions,'rh.editar_funcionarios'));}
function recruitingCandidate(f:any){return f?.status==='Candidato'||f?.status==='Não Contratado'||Array.isArray(f?.recrutamento?.candidaturas);}
function recruitingPhone(value:unknown){const d=String(value??'').replace(/\D/g,'');return /^55\d{10,11}$/.test(d)?d.slice(2):d;}
function recruitingDuplicate(a:any,b:any){
  const ae=email(a?.pessoal?.emailPessoal),be=email(b?.pessoal?.emailPessoal);
  const ap=recruitingPhone(a?.pessoal?.telefonePessoal),bp=recruitingPhone(b?.pessoal?.telefonePessoal);
  return (!!ae&&ae===be)||(ap.length>=10&&ap===bp);
}
const RECRUIT_DECISIONS=['Em análise','Aprovado','Não aprovado','Desistiu','Contratado'];
const RECRUIT_CHANNELS=['Telefone','WhatsApp','E-mail','Presencial','Outro'];
const RECRUIT_OUTCOMES=['Não atendeu','Sem resposta','Tem interesse','Entrevista marcada','Indisponível','Sem interesse','Outro'];
const RECRUIT_POLICIES=['Liberado','Indisponível','Não contatar'];
function recruitingDate(value:unknown){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;
}
function safePart(value:string,fallback:string){const clean=String(value||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^A-Za-z0-9._-]+/g,'_').replace(/^\.+|\.+$/g,'').slice(0,100);return clean||fallback;}
function validVacationPath(value:string){return /^ferias\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(value)&&!value.includes('..');}
function validStaffPath(value:string){return /^(curriculos\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+|funcionarios\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)$/.test(value)&&!value.includes('..');}
function storedPath(value:unknown){const v=String(value||'');return v.startsWith('supabase:')?v.slice(9):v;}
function fileMeta(file:File){if(!file.size||file.size>MAX_FILE_SIZE)throw new Error('ARQUIVO_INVALIDO');const ext=safePart((file.name.split('.').pop()||'bin').toLowerCase(),'bin');const mime=ALLOWED_MIME.has(file.type)?file.type:MIME_BY_EXT[ext];if(!mime)throw new Error('FORMATO_INVALIDO');return {ext,mime,baseName:safePart(file.name.replace(/\.[^.]+$/,''),'arquivo')};}
async function row(){const q=await db.from('portal_rh_data').select('id,payload,revision,updated_at,updated_by').eq('id',1).maybeSingle();if(q.error)throw q.error;return q.data||{id:null,payload:{},revision:0,updated_at:null,updated_by:null};}
function isEmployeeAccess(f:any){return String(f?.perfilRh||'').toUpperCase()==='FUNCIONARIO'&&!!email(f?.loginEmail);}
function linkedEmployee(payload:any,ctx:any,required=true){const matches=(payload?.funcionarios||[]).filter((f:any)=>isEmployeeAccess(f)&&email(f.loginEmail)===ctx.me.email);if(matches.length>1)throw new Error('VINCULO_DUPLICADO');if(matches.length===1)return matches[0];if(!required)return null;throw new Error('FUNCIONARIO_NAO_VINCULADO');}
function isPayslip(d:any){return /holerite|contracheque|recibo de pagamento/i.test(String(d?.categoria||d?.tipo||d?.titulo||''));}
function employeePayload(payload:any,f:any){
  const docs=(Array.isArray(f.documentos)?f.documentos:[]).map((d:any)=>({id:d.id||null,tipo:d.tipo||d.categoria||'Documento',categoria:d.categoria||d.tipo||'Outros',titulo:d.titulo||null,nome:d.nome||null,emissao:d.emissao||null,validade:d.validade||null,competencia:d.competencia||null,status:d.status||'Disponível',observacoes:d.observacoes||null,arquivo:d.arquivo||null,storage:d.storage||null,adicionadoEm:d.adicionadoEm||null,origem:d.origem||'RH'}));
  const holerites=[...docs.filter(isPayslip),...(Array.isArray(payload.holerites)?payload.holerites.filter((h:any)=>String(h.funcionarioId)===String(f.id)):[])];
  const own={id:f.id,nome:f.nome,status:f.status,empresa:f.empresa,cargo:f.cargo,nivel:f.nivel,departamento:f.departamento||null,tipoVinculo:f.tipoVinculo||null,dataAdmissao:f.dataAdmissao||null,dataDemissao:f.dataDemissao||null,linkedin:f.linkedin||null,foto:f.foto||null,curriculo:f.curriculo||null,pessoal:structuredClone(f.pessoal||{}),documentos:docs,projetos:structuredClone(f.projetos||[])};
  return {meta:{...(payload.meta||{}),employeePortal:true},funcionarios:[own],ferias:(payload.ferias||[]).filter((r:any)=>String(r.funcionarioId)===String(f.id)),holerites,projetos:[],clientes:[],cargos:[],regrasSalario:[],empresas:[]};
}
function employeeReferences(payload:any,f:any){const refs=new Set<string>();const add=(v:any)=>{const p=storedPath(v);if(validStaffPath(p)&&p.split("/")[1]===String(f.id))refs.add(p);};add(f.curriculo);add(f.foto);for(const d of (f.documentos||[]))add(d?.arquivo);for(const h of (payload.holerites||[]))if(String(h.funcionarioId)===String(f.id))add(h?.arquivo);return refs;}
function vacationReferences(payload:any,f:any){const refs=new Set<string>();for(const r of (payload.ferias||[])){const add=(v:any)=>{const p=storedPath(v);if(validVacationPath(p)&&p.split("/")[1]===String(r.id))refs.add(p);};if(String(r.funcionarioId)!==String(f.id))continue;add(r?.comprovante?.arquivo);for(const p of (r.opcoesFuncionario||[]))for(const a of (p.anexos||[]))add(a?.arquivo);}return refs;}
function boundFile(payload:any,objectPath:string,vacation:boolean,employee:any){
  const key=objectPath.split('/')[1];
  const records=(vacation?payload.ferias:payload.funcionarios)||[];
  const matches=records.filter((r:any)=>String(r.id)===key);
  if(matches.length!==1)return false;
  const id=vacation?matches[0].funcionarioId:key;
  const owners=(payload.funcionarios||[]).filter((f:any)=>String(f.id)===String(id));
  if(owners.length!==1||employee&&String(employee.id)!==String(id))return false;
  return (vacation?vacationReferences:employeeReferences)(payload,owners[0]).has(objectPath);
}
function validateFileLinks(payload:any,previous:any){
  const ids=new Set<string>();
  const check=(v:any,id:any,vacation=false)=>{
    const p=storedPath(v);
    if(!p)return;
    if(!String(v).startsWith('supabase:')&&!/^(curriculos|funcionarios|biblioteca|ferias)\//.test(p)){
      if(p.split(/[\\/]/).includes('..')||/^(?:[a-z]+:|[\\/])/i.test(p))throw new Error('FORBIDDEN');
      return;
    }
    if(!(vacation?validVacationPath(p):validStaffPath(p))||p.split('/')[1]!==String(id))throw new Error('FORBIDDEN');
  };
  for(const f of payload.funcionarios||[]){
    const id=String(f.id||'');
    if(!id||ids.has(id))throw new Error('FORBIDDEN');
    ids.add(id);
    const old=(previous.funcionarios||[]).find((x:any)=>String(x.id)===id);
    if(f.pasta&&(!String(f.pasta).startsWith(id+' - ')||/[\\/]/.test(f.pasta)||f.pasta.includes('..')))throw new Error('FORBIDDEN');
    if(old?.pasta&&old.pasta!==f.pasta)throw new Error('FORBIDDEN');
    check(f.curriculo,id);check(f.foto,id);
    for(const d of f.documentos||[])check(d.arquivo,id);
  }
  for(const h of payload.holerites||[])check(h.arquivo,h.funcionarioId);
  const vacations=new Set<string>();
  for(const r of payload.ferias||[]){
    const id=String(r.id);
    if(vacations.has(id))throw new Error('FORBIDDEN');
    vacations.add(id);
    const old=(previous.ferias||[]).find((x:any)=>String(x.id)===id);
    if(old&&String(old.funcionarioId)!==String(r.funcionarioId))throw new Error('FORBIDDEN');
    check(r.comprovante?.arquivo,id,true);
    for(const opt of r.opcoesFuncionario||[])for(const a of opt.anexos||[])check(a.arquivo,id,true);
  }
}
async function privateFile(origin:string|null,url:URL,ctx:any,bucket:string,path:string,action:string,target:string,item?:any){
  if(url.searchParams.get('private')!=='1')return reply(origin,409,{error:'Atualize a página do Portal para abrir o anexo com segurança.'});
  const {data,error}=await db.storage.from(bucket).download(path);
  if(error||!data||!data.size)return reply(origin,404,{error:'Arquivo indisponível. Solicite a conferência ao RH.'});
  const type=data.type.split(';')[0].toLowerCase();
  if(data.size>MAX_FILE_SIZE||item&&(Number(item.tamanho)!==data.size||item.mime!==type)||
     type==='application/pdf'&&await data.slice(0,5).text()!=='%PDF-')
    return reply(origin,409,{error:'O arquivo não corresponde ao cadastro. Solicite a conferência ao RH.'});
  await audit(ctx.me.email,action,target);
  return new Response(data,{headers:{...cors(origin),'Content-Type':'application/octet-stream',
    'Content-Disposition':'attachment','X-Content-Type-Options':'nosniff','X-RH-File':encodeURIComponent(path),'X-RH-Type':type,
    'Content-Security-Policy':"default-src 'none'; sandbox"}});
}
function sanitize(payload:any,ctx:any){const x=structuredClone(payload||{});delete x.bibliotecaRh;const salary=has(ctx.actions,'rh.visualizar_salarios');if(!salary)delete x.tabelasSalariais;const bank=has(ctx.actions,'rh.visualizar_dados_bancarios');const sensitive=has(ctx.actions,'rh.visualizar_dados_sensiveis');const docs=ctx.userType==='INTERNO'&&has(ctx.actions,'rh.visualizar_documentos');if(Array.isArray(x.cargos)&&!salary)x.cargos=x.cargos.map((c:any)=>({...c,salario:null}));if(Array.isArray(x.regrasSalario)&&!salary)x.regrasSalario=x.regrasSalario.map((r:any)=>({...r,salario:null}));if(Array.isArray(x.funcionarios)){x.funcionarios=x.funcionarios.map((f:any)=>{const n={...f};if(!salary)delete n.salarioIndividual;if(!canReadRecruiting(ctx))delete n.recrutamento;if(!bank)n.bancos=[];if(!docs){n.documentos=[];n.foto=null;n.curriculo=null;}if(!sensitive){const p={...(n.pessoal||{})};['cpf','rg','cnh','pis','tituloEleitor','nascimento','endereco','estadoCivil','tipoSanguineo','emergenciaNome','emergenciaTelefone','emergenciaParentesco','emergencias','dependentes','saude','qualDoenca','quaisMedicamentos','tiposAlergias'].forEach(k=>{if(k in p)p[k]=null;});n.pessoal=p;n.observacoes=null;n.avaliacao=null;}return n;});}if(!docs&&!canWriteDocuments(ctx)){
    delete x.holerites;
    for(const r of x.ferias||[]){delete r.comprovante;for(const opt of r.opcoesFuncionario||[])delete opt.anexos;}
  }return x;}
async function audit(actor:string,action:string,target:string,detail:any={}){await db.from('access_audit').insert({actor_email:actor,action,target,detail});}

function libraryData(payload:any){return payload.bibliotecaRh||{categorias:[{id:'contratacao',nome:'Contratação — assinatura'},{id:'orientacoes',nome:'Normas e orientações'},{id:'comunicados',nome:'Comunicados e avisos'}],documentos:[]};}
function libraryAccess(payload:any,ctx:any,write=false){if((!ctx.admin&&linkedEmployee(payload,ctx,false))||!(write?canWriteDocuments(ctx):canReadDocuments(ctx)))throw new Error('FORBIDDEN');}
function libraryFileMeta(file:File){const ext=String(file.name.split('.').pop()||'').toLowerCase(),types:Record<string,string>={pdf:'application/pdf',doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'};if(!file.size||file.size>MAX_FILE_SIZE)throw new Error('ARQUIVO_INVALIDO');if(!types[ext])throw new Error('FORMATO_INVALIDO');return {ext,mime:types[ext],baseName:safePart(file.name.replace(/\.[^.]+$/,''),'documento')};}


function salaryNorm(v){return String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]/gi,'').toLowerCase();}
function electronicsRole(v){return ['tecnicoemeletronica','tecnicoeletronico'].includes(salaryNorm(typeof v==='object'?v.cargo||v.nome:v))||String(v?.cbo||'').replace(/\D/g,'')==='313215';}
function electronicsEmployee(payload,f){return electronicsRole(f)||(payload.cargosMeta||[]).some(m=>m.nome===f.cargo&&electronicsRole(m))||(payload.cargos||[]).some(c=>c.cargo===f.cargo&&electronicsRole(c));}
function salaryScaled(value,digits){const s=String(value??'').trim().replace(',','.');if(!/^\d+(\.\d+)?$/.test(s))throw new Error('Informe valores numéricos positivos.');const [whole,frac='']=s.split('.'),scale=10n**BigInt(digits);let n=BigInt(whole)*scale+BigInt((frac+'0'.repeat(digits)).slice(0,digits));if(Number(frac[digits]||'0')>=5)n++;if(n>1000000000000n)throw new Error('Valor acima do limite.');return Number(n);}
function salaryPreview(levels,percent='',minimum=''){
 const units=String(percent??'').trim()===''?0:salaryScaled(percent,6);if(units>1000000000)throw new Error('Percentual deve estar entre 0 e 1000%.');const floor=String(minimum??'').trim()===''?null:salaryScaled(minimum,2);if(floor===0)throw new Error('O piso deve ser maior que zero.');
 if(levels.length!==7||new Set(levels.map(x=>String(x.nivel))).size!==7||levels.some(x=>! /^[0-6]$/.test(String(x.nivel))))throw new Error('A tabela deve conter exatamente os níveis 0 a 6.');
 const rows=[...levels].sort((a,b)=>Number(a.nivel)-Number(b.nivel)).map(x=>{const before=salaryScaled(x.salario,2);if(before<=0)throw new Error('Salário vigente inválido.');const adjusted=Number((BigInt(before)*(100000000n+BigInt(units))+50000000n)/100000000n),after=String(x.nivel)==='0'&&floor!==null?Math.max(adjusted,floor):adjusted;return {nivel:String(x.nivel),anterior:before/100,novo:after/100,aumento:(after-before)/100,percentualEfetivo:Math.round((after-before)*1000000/before)/10000,complemento:(after-adjusted)/100};});
 return {percentual:units/1000000,minimo:floor===null?null:floor/100,rows,changed:rows.some(x=>x.aumento!==0)};
}
function effectiveSalaryVersion(table,today){return [...(table?.versoes||[])].filter(v=>v.vigencia<=today).sort((a,b)=>b.vigencia.localeCompare(a.vigencia)||b.sequencia-a.sequencia)[0]||null;}
function salaryLevels(table,today){return (effectiveSalaryVersion(table,today)?.novos||[]).map(x=>({nivel:String(x.nivel),salario:x.salario??x.novo}));}
function employeeSalary(payload,f){if(f.salarioIndividual!==null&&f.salarioIndividual!==undefined)return Number(f.salarioIndividual);const table=(payload.tabelasSalariais||[]).find(t=>electronicsEmployee(payload,f)&&t.salariosPreservados?.[f.id]);if(table)return table.salariosPreservados[f.id].salario;const c=(payload.cargos||[]).find(c=>c.cargo===f.cargo&&String(c.nivel??'')===String(f.nivel??'')&&(!c.empresa||String(f.empresa||'').split(',').map(x=>x.trim()).includes(c.empresa)));return c?.salario??null;}


const ELECTRONICS_TABLE='tecnico-eletronica-rh';
function salaryToday(){return new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());}
function salaryAccess(payload:any,ctx:any,write=false){if(ctx.userType!=='INTERNO'||(!ctx.admin&&linkedEmployee(payload,ctx,false))||!has(ctx.actions,'rh.visualizar_salarios')||(write&&!has(ctx.actions,'rh.editar_funcionarios')))throw new Error('FORBIDDEN');}
function salaryTable(payload:any){return (payload.tabelasSalariais||[]).find((t:any)=>t.id===ELECTRONICS_TABLE)||null;}
function salaryDate(v:any){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;const d=new Date(v+'T12:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;}
function salaryView(payload:any){const table=salaryTable(payload);return {table,levels:table?salaryLevels(table,salaryToday()):[],today:salaryToday(),employees:(payload.funcionarios||[]).filter((f:any)=>electronicsEmployee(payload,f)).map((f:any)=>({id:f.id,nome:f.nome,cargo:f.cargo,nivel:f.nivel,empresa:f.empresa,status:f.status,salario:employeeSalary(payload,f)}))};}
function salarySync(payload:any){const table=salaryTable(payload);if(!table)return payload;const levels=salaryLevels(table,salaryToday());return {...payload,cargos:payload.cargos.map((c:any)=>c.tabelaSalarialId===table.id?{...c,salario:levels.find((x:any)=>x.nivel===String(c.nivel))?.salario??c.salario}:c)};}
function initializeElectronics(payload:any,ctx:any,operationId:string,bindings:any[]){
 const tables=payload.tabelasSalariais||[];if(salaryTable(payload))throw new Error('Tabela já implantada.');const oldRows=(payload.cargos||[]).filter((c:any)=>electronicsRole(c)||payload.cargosMeta?.some((m:any)=>electronicsRole(m)&&m.nome===c.cargo));const oldMeta=(payload.cargosMeta||[]).filter(electronicsRole);const cargo=oldRows.find((c:any)=>salaryNorm(c.cargo)==='tecnicoemeletronica')?.cargo||oldRows[0]?.cargo||oldMeta[0]?.nome||'Técnico em Eletrônica';
 const preserved:any={};for(const f of payload.funcionarios||[]){if(!electronicsEmployee(payload,f))continue;const value=employeeSalary(payload,f);if(value!==null&&Number.isFinite(Number(value)))preserved[f.id]={salario:salaryScaled(value,2)/100,nivelAnterior:f.nivel,cargoAnterior:f.cargo,origem:f.salarioIndividual!=null?'Salário individual registrado':'Referência da tabela anterior'};}
 if(!Array.isArray(bindings)||!bindings.length||bindings.length>100||new Set(bindings.map(x=>x.id)).size!==bindings.length)throw new Error('Confira os vínculos para enquadramento.');const links:any[]=[];
 for(const b of bindings){const matches=(payload.funcionarios||[]).filter((f:any)=>f.id===b.id);if(matches.length!==1||!electronicsEmployee(payload,matches[0])||matches[0].status!=='Ativo'||!/^[0-6]$/.test(String(b.nivel)))throw new Error('Enquadramento inválido. Somente colaboradores ativos podem ser enquadrados.');if(!String(matches[0].empresa||'').includes('RH Comércio e Serviços'))throw new Error('Confira a empresa do colaborador.');links.push({id:matches[0].id,anterior:matches[0].nivel,novo:String(b.nivel)});}
 const values=[1621,1950,2284.28,2621.67,2936.38,3250,3600],now=new Date().toISOString(),today=salaryToday();const levels=values.map((salario,nivel)=>({...oldRows.find((c:any)=>String(c.nivel)===String(nivel)),id:oldRows.find((c:any)=>String(c.nivel)===String(nivel))?.id||crypto.randomUUID(),cargo,nivel:String(nivel),empresa:'RH Comércio e Serviços',salario,aumento:0,tabelaSalarialId:ELECTRONICS_TABLE}));
 const initial={id:crypto.randomUUID(),operationId,sequencia:1,tipo:'implantacao',vigencia:today,registradoEm:now,usuario:ctx.me.email,percentual:0,minimoInformado:null,anteriores:oldRows,novos:levels.map(({nivel,salario})=>({nivel,salario})),enquadramentos:links,legado:{niveis:oldRows,metadados:oldMeta,vinculos:(payload.funcionarios||[]).filter((f:any)=>electronicsEmployee(payload,f)).map((f:any)=>({id:f.id,nome:f.nome,cargo:f.cargo,nivel:f.nivel,status:f.status,salario:employeeSalary(payload,f)}))}};
 const table={id:ELECTRONICS_TABLE,cargo,empresa:'RH Comércio e Serviços',cbo:'313215',salariosPreservados:preserved,versoes:[initial]};
 return {...payload,cargos:[...payload.cargos.filter((c:any)=>!oldRows.includes(c)),...levels],cargosMeta:[...(payload.cargosMeta||[]).filter((m:any)=>!oldMeta.includes(m)),{...oldMeta[0],nome:cargo,cbo:'313215',tabelaSalarialId:ELECTRONICS_TABLE}],tabelasSalariais:[...tables,table],funcionarios:payload.funcionarios.map((f:any)=>{const l=links.find(x=>x.id===f.id);return l?{...f,cargo,nivel:l.novo}:f;})};
}


Deno.serve(async(req)=>{
  const origin=req.headers.get('origin');
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors(origin)});
  try{
    const url=new URL(req.url),base='/rh-api',i=url.pathname.indexOf(base),path=i>=0?url.pathname.slice(i+base.length)||'/':'/';
    if(path==='/health'&&req.method==='GET')return reply(origin,200,{ok:true,service:'rh-api',version:26});
    const ctx=await rhAccess(req);
    if(ctx.userType!=='INTERNO')throw new Error('FORBIDDEN');

    if(path==='/salary-table'&&req.method==='GET'){
      const current=await row();salaryAccess(current.payload,ctx);return reply(origin,200,{ok:true,...salaryView(current.payload),revision:current.revision,edit:has(ctx.actions,'rh.editar_funcionarios')});
    }
    if(path==='/salary-table'&&req.method==='POST'){
      const current=await row();salaryAccess(current.payload,ctx,true);const body=await req.json();if(!/^[a-zA-Z0-9_-]{8,100}$/.test(String(body.operationId||'')))return reply(origin,400,{error:'Identificador da confirmação inválido.'});
      const old=salaryTable(current.payload),prior=old?.versoes.find((v:any)=>v.operationId===body.operationId);const request={action:body.action,revision:body.revision,percentual:String(body.percentual??''),minimo:String(body.minimo??''),vigencia:body.vigencia||null,bindings:body.bindings||null};
      if(prior){if(JSON.stringify(prior.request)!==JSON.stringify(request))return reply(origin,409,{error:'Esta confirmação já foi utilizada com outros valores.'});return reply(origin,200,{ok:true,repeated:true,version:prior,...salaryView(current.payload),revision:current.revision});}
      if(!Number.isSafeInteger(body.revision)||body.revision!==current.revision)return reply(origin,409,{error:'A tabela ou o cadastro mudou. Recarregue a prévia antes de confirmar.'});let payload;
      try{
        if(body.action==='initialize'){payload=initializeElectronics(structuredClone(current.payload),ctx,body.operationId,body.bindings);salaryTable(payload).versoes[0].request=request;}
        else if(body.action==='adjust'){
          if(!old)return reply(origin,409,{error:'Implante a tabela inicial antes de reajustar.'});if(!salaryDate(body.vigencia)||body.vigencia<old.versoes.at(-1).vigencia)return reply(origin,400,{error:'Informe uma vigência válida, igual ou posterior à última versão.'});
          const preview=salaryPreview(salaryLevels(old,salaryToday()),body.percentual,body.minimo);if(!preview.changed)return reply(origin,400,{error:'Nenhum nível possui aumento nesta prévia.'});
          payload=structuredClone(current.payload);const table=salaryTable(payload);table.versoes.push({id:crypto.randomUUID(),operationId:body.operationId,request,sequencia:table.versoes.length+1,tipo:'reajuste',vigencia:body.vigencia,registradoEm:new Date().toISOString(),usuario:ctx.me.email,percentual:preview.percentual,minimoInformado:preview.minimo,anteriores:preview.rows.map((x:any)=>({nivel:x.nivel,salario:x.anterior})),novos:preview.rows.map((x:any)=>({nivel:x.nivel,salario:x.novo})),previa:preview.rows});payload=salarySync(payload);
        }else return reply(origin,400,{error:'Operação inválida.'});
      }catch(e){return reply(origin,400,{error:e.message});}
      const saved=await db.from('portal_rh_data').update({payload,revision:current.revision+1,updated_at:new Date().toISOString(),updated_by:ctx.me.email}).eq('id',1).eq('revision',current.revision).select('revision').maybeSingle();if(saved.error)throw saved.error;if(!saved.data){const latest=await row(),v=salaryTable(latest.payload)?.versoes.find((v:any)=>v.operationId===body.operationId&&JSON.stringify(v.request)===JSON.stringify(request));if(v)return reply(origin,200,{ok:true,repeated:true,version:v,...salaryView(latest.payload),revision:latest.revision});return reply(origin,409,{error:'Outra gravação ocorreu. Recarregue a prévia.'});}
      const version=salaryTable(payload).versoes.at(-1);await audit(ctx.me.email,'RH_SALARY_TABLE',version.id,{operation:body.action,operationId:body.operationId});return reply(origin,200,{ok:true,version,...salaryView(payload),revision:current.revision+1});
    }

    if(path==='/library'&&req.method==='GET'){
      const current=await row();libraryAccess(current.payload,ctx);return reply(origin,200,{ok:true,library:libraryData(current.payload),revision:current.revision,edit:canWriteDocuments(ctx)});
    }
    if(path==='/library/files'&&req.method==='GET'){
      const current=await row();libraryAccess(current.payload,ctx);
      const matches=libraryData(current.payload).documentos.filter((d:any)=>d.id===url.searchParams.get('id'));
      if(!matches.length)return reply(origin,404,{error:'Documento não encontrado'});
      if(matches.length!==1)throw new Error('FORBIDDEN');
      const item=matches[0];
      if(!/^biblioteca\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/.test(item.arquivo)||item.arquivo.split('/')[1]!==item.id||item.arquivo.includes('..'))throw new Error('FORBIDDEN');
      return await privateFile(origin,url,ctx,STAFF_BUCKET,item.arquivo,'RH_LIBRARY_OPEN',item.id,item);
    }
    if((path==='/library/categories'||path==='/library/documents')&&req.method==='POST'){
      const current=await row();libraryAccess(current.payload,ctx,true);const multipart=req.headers.get('content-type')?.includes('multipart/form-data'),form=multipart?await req.formData():null,body=form?Object.fromEntries(form.entries()):await req.json();
      if(!Number.isSafeInteger(Number(body.revision))||body.revision===null||body.revision===undefined||Number(body.revision)!==current.revision)return reply(origin,409,{error:'A base foi alterada. Atualize a biblioteca antes de salvar.'});
      const library=structuredClone(libraryData(current.payload));let uploaded:string|null=null;let recordId='';
      if(path==='/library/categories'){
        const id=String(body.id||''),index=library.categorias.findIndex((c:any)=>c.id===id);if(id&&index<0)return reply(origin,404,{error:'Categoria não encontrada'});
        if(body.action==='delete'){if(library.documentos.some((d:any)=>d.categoriaId===id))return reply(origin,409,{error:'Mova os documentos desta categoria antes de excluí-la.'});if(index<0)return reply(origin,400,{error:'Categoria inválida'});library.categorias.splice(index,1);recordId=id;}
        else {const nome=String(body.nome||'').trim();if(!nome||nome.length>100)return reply(origin,400,{error:'Informe um nome de categoria de até 100 caracteres.'});if(library.categorias.some((c:any)=>c.id!==id&&c.nome.localeCompare(nome,'pt-BR',{sensitivity:'base'})===0))return reply(origin,409,{error:'Esta categoria já existe.'});const rec={id:id||crypto.randomUUID(),nome};if(index<0)library.categorias.push(rec);else library.categorias[index]=rec;recordId=rec.id;}
      }else{
        const id=String(body.id||''),index=library.documentos.findIndex((d:any)=>d.id===id);if(id&&index<0)return reply(origin,404,{error:'Documento não encontrado'});const old=index>=0?library.documentos[index]:null;
        if(body.action==='archive'||body.action==='restore'){if(!old)return reply(origin,404,{error:'Documento não encontrado'});old.arquivado=body.action==='archive';old.atualizadoEm=new Date().toISOString();recordId=id;}
        else{
          const titulo=String(body.titulo||'').trim(),categoriaId=String(body.categoriaId||''),descricao=String(body.descricao||'').trim(),versao=String(body.versao||'').trim(),revisao=String(body.revisao||'');
          if(!titulo||titulo.length>160||descricao.length>4000||versao.length>80||!library.categorias.some((c:any)=>c.id===categoriaId)||revisao&&!/^\d{4}-\d{2}-\d{2}$/.test(revisao))return reply(origin,400,{error:'Confira nome, categoria, versão e data de revisão.'});
          const file=form?.get('file');if(!(file instanceof File)&&!old)return reply(origin,400,{error:'Anexe um arquivo.'});recordId=old?.id||crypto.randomUUID();let fileInfo=old?{arquivo:old.arquivo,nome:old.nome,tamanho:old.tamanho,mime:old.mime}:{};
          if(file instanceof File){const {ext,mime,baseName}=libraryFileMeta(file);uploaded=`biblioteca/${recordId}/${crypto.randomUUID()}_${baseName}.${ext}`;const up=await db.storage.from(STAFF_BUCKET).upload(uploaded,file,{contentType:mime,upsert:false});if(up.error)throw up.error;fileInfo={arquivo:uploaded,nome:file.name,tamanho:file.size,mime};}
          const rec={...old,...fileInfo,id:recordId,titulo,categoriaId,descricao,versao,revisao:revisao||null,arquivado:old?.arquivado||false,criadoEm:old?.criadoEm||new Date().toISOString(),atualizadoEm:new Date().toISOString(),atualizadoPor:ctx.me.email};if(index<0)library.documentos.push(rec);else library.documentos[index]=rec;
        }
      }
      const payload={...current.payload,bibliotecaRh:library};const saved=await db.from('portal_rh_data').update({payload,revision:current.revision+1,updated_at:new Date().toISOString(),updated_by:ctx.me.email}).eq('id',1).eq('revision',current.revision).select('revision').maybeSingle();if(saved.error||!saved.data){if(uploaded)await db.storage.from(STAFF_BUCKET).remove([uploaded]);if(saved.error)throw saved.error;return reply(origin,409,{error:'A base foi alterada. Atualize a biblioteca antes de salvar.'});}
      await audit(ctx.me.email,'RH_LIBRARY_SAVE',recordId,{operation:body.action||'save',resource:path});return reply(origin,200,{ok:true,library,revision:current.revision+1,edit:true});
    }


    if(path==='/vacation-files'&&req.method==='POST'){
      const current=await row();if((!ctx.admin&&linkedEmployee(current.payload,ctx,false))||!canWriteDocuments(ctx))throw new Error('FORBIDDEN');
      const form=await req.formData(),file=form.get('file'),vacationId=safePart(String(form.get('vacationId')||''),'sem-registro'),period=Number(form.get('period')||0);
      if(!(file instanceof File))return reply(origin,400,{error:'Arquivo inválido'});if(!Number.isInteger(period)||period<1||period>3)return reply(origin,400,{error:'Período de férias inválido'});
      const {ext,mime,baseName}=fileMeta(file),objectPath=`ferias/${vacationId}/${crypto.randomUUID()}_p${period}_${baseName}.${ext}`;
      const up=await db.storage.from(VACATION_BUCKET).upload(objectPath,file,{contentType:mime,upsert:false,cacheControl:'3600'});if(up.error)throw up.error;
      await audit(ctx.me.email,'RH_VACATION_FILE_UPLOAD',objectPath,{vacationId,period,size:file.size,mime});
      return reply(origin,201,{ok:true,file:{id:crypto.randomUUID(),nome:file.name,arquivo:objectPath,storage:'supabase',tipo:mime,tamanho:file.size,adicionadoEm:new Date().toISOString()}});
    }
    if(path==='/vacation-files'&&req.method==='GET'){
      const objectPath=String(url.searchParams.get('path')||'');if(!validVacationPath(objectPath))return reply(origin,400,{error:'Caminho de arquivo inválido'});
      const current=await row(),f=!ctx.admin?linkedEmployee(current.payload,ctx,false):null;
      if((!f&&!canReadDocuments(ctx))||!boundFile(current.payload,objectPath,true,f))throw new Error("FORBIDDEN");
      return await privateFile(origin,url,ctx,VACATION_BUCKET,objectPath,'RH_VACATION_FILE_OPEN',objectPath);

    }
    if(path==='/vacation-files'&&req.method==='DELETE'){
      const current=await row();if((!ctx.admin&&linkedEmployee(current.payload,ctx,false))||!canWriteDocuments(ctx))throw new Error('FORBIDDEN');const objectPath=String(url.searchParams.get('path')||'');if(!validVacationPath(objectPath))return reply(origin,400,{error:'Caminho de arquivo inválido'});
      const removed=await db.storage.from(VACATION_BUCKET).remove([objectPath]);if(removed.error)throw removed.error;await audit(ctx.me.email,'RH_VACATION_FILE_DELETE',objectPath);return reply(origin,200,{ok:true});
    }

    if(path==='/staff-files'&&req.method==='POST'){
      const current=await row();if((!ctx.admin&&linkedEmployee(current.payload,ctx,false))||!canWriteDocuments(ctx))throw new Error('FORBIDDEN');const form=await req.formData(),file=form.get('file'),employeeId=safePart(String(form.get('employeeId')||''),'sem-cadastro'),category=safePart(String(form.get('category')||'curriculos'),'curriculos');
      if(!(file instanceof File))return reply(origin,400,{error:'Arquivo inválido'});const {ext,mime,baseName}=fileMeta(file);const objectPath=category==='curriculos'?`curriculos/${employeeId}/${crypto.randomUUID()}_${baseName}.${ext}`:`funcionarios/${employeeId}/${category}/${crypto.randomUUID()}_${baseName}.${ext}`;
      const up=await db.storage.from(STAFF_BUCKET).upload(objectPath,file,{contentType:mime,upsert:false,cacheControl:'3600'});if(up.error)throw up.error;await audit(ctx.me.email,'RH_STAFF_FILE_UPLOAD',objectPath,{employeeId,category,size:file.size,mime});
      return reply(origin,201,{ok:true,file:{nome:file.name,arquivo:objectPath,storage:'supabase',tipo:mime,tamanho:file.size,adicionadoEm:new Date().toISOString()}});
    }


    if(path==='/payslip-upload-plan'&&req.method==='POST'){
      if(!ctx.admin)throw new Error('FORBIDDEN');
      const body=await req.json(),files=body?.files;if(!Array.isArray(files)||files.length<1||files.length>100)return reply(origin,400,{error:'Informe de 1 a 100 arquivos.'});
      const current=await row(),norm=(v:string)=>String(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').trim().toUpperCase(),seen=new Set<string>();
      const checked=[];
      for(const item of files){
        const employeeId=String(item.employeeId||''),matches=(current.payload.funcionarios||[]).filter((f:any)=>String(f.id)===employeeId),nome=String(item.nome||''),titulo=String(item.titulo||'').trim(),sha256=String(item.sha256||'');
        if(matches.length!==1||norm(matches[0].nome)!==norm(item.employeeName||'')||!norm(nome).replace(/\.PDF$/,'').endsWith(' - '+norm(matches[0].nome)))throw new Error('FUNCIONARIO_INVALIDO');
        if(!/\.pdf$/i.test(nome)||!titulo||titulo.length>160||!Number.isSafeInteger(item.size)||item.size<1||item.size>MAX_FILE_SIZE||!/^[a-f0-9]{64}$/.test(sha256)||seen.has(employeeId+sha256))return reply(origin,400,{error:'Arquivo, tamanho, checksum ou nome de exibição inválido.'});
        seen.add(employeeId+sha256);const existing=(matches[0].documentos||[]).find((d:any)=>d.sourceSha256===sha256);
        checked.push({employeeId,employeeName:matches[0].nome,nome,titulo,size:item.size,sha256,existing:existing||null});
      }
      const entries=[];
      for(const item of checked){
        if(item.existing){entries.push({...item,skipped:true});continue;}
        const objectPath='funcionarios/'+safePart(item.employeeId,'funcionario')+'/holerites/'+item.sha256+'.pdf';
        const signed=await db.storage.from(STAFF_BUCKET).createSignedUploadUrl(objectPath,{upsert:false});if(signed.error)throw signed.error;
        entries.push({...item,objectPath,signedUrl:signed.data.signedUrl,skipped:false});
      }
      const batchId=crypto.randomUUID();await audit(ctx.me.email,'RH_PAYSLIP_BATCH_PLAN',batchId,{count:entries.length});
      return reply(origin,200,{ok:true,batchId,actor:ctx.me.email,bucket:STAFF_BUCKET,expiresAt:new Date(Date.now()+2*60*60*1000).toISOString(),entries});
    }

    if(path==='/payslip-files'&&req.method==='POST'){
      const first=await row();if((!ctx.admin&&linkedEmployee(first.payload,ctx,false))||!canWriteDocuments(ctx))throw new Error('FORBIDDEN');
      const form=await req.formData(),file=form.get('file'),employeeId=String(form.get('employeeId')||''),expectedName=String(form.get('employeeName')||''),titulo=String(form.get('titulo')||'').trim(),observacoes=String(form.get('observacoes')||'').trim();
      if(!(file instanceof File)||!titulo||titulo.length>160||observacoes.length>4000)return reply(origin,400,{error:'Informe arquivo e nome de exibição de até 160 caracteres.'});
      const {ext}=fileMeta(file);if(ext!=='pdf')return reply(origin,400,{error:'A importação de holerites aceita somente PDF.'});
      const norm=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').trim().toUpperCase();
      const targetFor=(current:any)=>{const matches=(current.payload.funcionarios||[]).filter((f:any)=>String(f.id)===employeeId);if(matches.length!==1)throw new Error('FUNCIONARIO_INVALIDO');const f=matches[0];if(!expectedName||norm(f.nome)!==norm(expectedName)||!norm(file.name.replace(/\.pdf$/i,'')).endsWith(' - '+norm(f.nome)))throw new Error('FUNCIONARIO_INVALIDO');return f;};
      const f=targetFor(first),bytes=await file.arrayBuffer();if(new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-')return reply(origin,400,{error:'O arquivo não é um PDF válido.'});
      const sourceSha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(v=>v.toString(16).padStart(2,'0')).join('');
      const duplicate=(employee:any)=>(employee.documentos||[]).find((d:any)=>d.sourceSha256===sourceSha256);
      const existing=duplicate(f);if(existing)return reply(origin,200,{ok:true,skipped:true,file:existing,employeeId,revision:first.revision});
      const objectPath='funcionarios/'+safePart(employeeId,'funcionario')+'/holerites/'+crypto.randomUUID()+'.pdf',up=await db.storage.from(STAFF_BUCKET).upload(objectPath,file,{contentType:'application/pdf',upsert:false,cacheControl:'3600'});if(up.error)throw up.error;
      const rec={id:crypto.randomUUID(),tipo:'Holerite',categoria:'Holerite',titulo,nome:file.name,competencia:/^\d{4}-(0[1-9]|1[0-2])(?:\s|$)/.test(titulo)?titulo.slice(0,7):null,observacoes:observacoes||null,arquivo:'supabase:'+objectPath,storage:'supabase',status:'Disponível',origem:'RH',tamanho:file.size,sourceSha256,adicionadoEm:new Date().toISOString()};
      let committed=false;
      try{
        for(let attempt=0;attempt<4;attempt++){
          const current=attempt===0?first:await row();if(!ctx.admin&&linkedEmployee(current.payload,ctx,false))throw new Error('FORBIDDEN');const target=targetFor(current),found=duplicate(target);if(found)return reply(origin,200,{ok:true,skipped:true,file:found,employeeId,revision:current.revision});
          const payload=structuredClone(current.payload),dest=(payload.funcionarios||[]).find((x:any)=>String(x.id)===employeeId);dest.documentos=Array.isArray(dest.documentos)?dest.documentos:[];dest.documentos.push(rec);
          const saved=await db.from('portal_rh_data').update({payload,revision:current.revision+1,updated_at:new Date().toISOString(),updated_by:ctx.me.email}).eq('id',1).eq('revision',current.revision).select('revision').maybeSingle();if(saved.error)throw saved.error;if(!saved.data)continue;
          committed=true;await audit(ctx.me.email,'RH_PAYSLIP_IMPORT',objectPath,{employeeId,sourceSha256});return reply(origin,201,{ok:true,skipped:false,file:rec,employeeId,revision:current.revision+1});
        }
        return reply(origin,409,{error:'A base foi alterada durante a importação. Repita a seleção; arquivos já cadastrados serão ignorados.'});
      }finally{if(!committed)await db.storage.from(STAFF_BUCKET).remove([objectPath]);}
    }

    if(path==='/employee-files'&&req.method==='POST'){
      const current=await row(),f=linkedEmployee(current.payload,ctx),form=await req.formData(),file=form.get('file');if(!(file instanceof File))return reply(origin,400,{error:'Arquivo inválido'});const {ext,mime,baseName}=fileMeta(file),tipo=String(form.get('tipo')||'Documento enviado').trim().slice(0,80)||'Documento enviado';
      const objectPath=`funcionarios/${safePart(String(f.id),'funcionario')}/enviados/${crypto.randomUUID()}_${baseName}.${ext}`,uploaded=await db.storage.from(STAFF_BUCKET).upload(objectPath,file,{contentType:mime,upsert:false,cacheControl:'3600'});if(uploaded.error)throw uploaded.error;
      const rec={id:crypto.randomUUID(),tipo,categoria:tipo,titulo:String(form.get('titulo')||'').trim().slice(0,160)||null,observacoes:String(form.get('observacoes')||'').trim().slice(0,4000)||null,nome:file.name,arquivo:'supabase:'+objectPath,storage:'supabase',status:'Enviado',origem:'FUNCIONARIO',somenteAdicionar:true,tamanho:file.size,adicionadoEm:new Date().toISOString()};
      const payload=structuredClone(current.payload),target=(payload.funcionarios||[]).find((x:any)=>String(x.id)===String(f.id));target.documentos=Array.isArray(target.documentos)?target.documentos:[];target.documentos.push(rec);const next=current.revision+1;
      const saved=await db.from('portal_rh_data').update({payload,revision:next,updated_at:new Date().toISOString(),updated_by:ctx.me.email}).eq('id',1).eq('revision',current.revision).select('revision').maybeSingle();
      if(saved.error||!saved.data){await db.storage.from(STAFF_BUCKET).remove([objectPath]);if(saved.error)throw saved.error;return reply(origin,409,{error:'A base foi alterada. Recarregue e tente novamente.'});}
      await audit(ctx.me.email,'RH_EMPLOYEE_FILE_UPLOAD',objectPath,{employeeId:f.id,size:file.size,mime});return reply(origin,201,{ok:true,file:rec,revision:next});
    }
    if(path==='/staff-files'&&req.method==='GET'){
      const objectPath=String(url.searchParams.get('path')||'');if(!validStaffPath(objectPath))return reply(origin,400,{error:'Caminho de arquivo inválido'});
      const current=await row(),f=!ctx.admin?linkedEmployee(current.payload,ctx,false):null;
      if((!f&&!canReadDocuments(ctx))||!boundFile(current.payload,objectPath,false,f))throw new Error("FORBIDDEN");
      return await privateFile(origin,url,ctx,STAFF_BUCKET,objectPath,'RH_STAFF_FILE_OPEN',objectPath);
    }
    if(path==='/staff-files'&&req.method==='DELETE'){
      const current=await row();if((!ctx.admin&&linkedEmployee(current.payload,ctx,false))||!canWriteDocuments(ctx))throw new Error('FORBIDDEN');const objectPath=String(url.searchParams.get('path')||'');if(!validStaffPath(objectPath))return reply(origin,400,{error:'Caminho de arquivo inválido'});const removed=await db.storage.from(STAFF_BUCKET).remove([objectPath]);if(removed.error)throw removed.error;await audit(ctx.me.email,'RH_STAFF_FILE_DELETE',objectPath);return reply(origin,200,{ok:true});
    }

    if(path==='/recruiting'&&req.method==='POST'){
      if(!canEditRecruiting(ctx))throw new Error('FORBIDDEN');
      const current=await row();if(!ctx.admin&&linkedEmployee(current.payload,ctx,false))throw new Error('FORBIDDEN');
      const body=await req.json();
      if(!Number.isSafeInteger(body?.revision)||body.revision<0)return reply(origin,428,{error:'Revisão obrigatória. Recarregue os dados.'});
      if(body.revision!==current.revision)return reply(origin,409,{error:'A base foi alterada. Recarregue antes de salvar.'});
      const payload=structuredClone(current.payload),f=(payload.funcionarios||[]).find((x:any)=>x.id===body.id);
      if(!recruitingCandidate(f))return reply(origin,404,{error:'Cadastro de candidato não encontrado.'});
      const action=String(body.action||''), now=new Date().toISOString(), actor=ctx.me.email;
      const bad=(error:string)=>reply(origin,400,{error});
      const nota=typeof body.nota==='string'?body.nota.trim():'';
      if(nota.length>2000)return bad('Use até 2.000 caracteres na observação.');
      const rec=f.recrutamento||{candidaturas:[],historicoContato:[]};
      if(action==='candidatura'){
        const vaga=typeof body.vaga==='string'?body.vaga.trim():'';
        if(!vaga||vaga.length>160)return bad('Informe a vaga com até 160 caracteres.');
        rec.candidaturas.unshift({id:crypto.randomUUID(),vaga,criadoEm:now,criadoPor:actor,status:'Em análise',nota,decisoes:[]});
      }else if(action==='contato'){
        if(!RECRUIT_CHANNELS.includes(body.canal)||!RECRUIT_OUTCOMES.includes(body.resultado)||!recruitingDate(body.data))return bad('Confira a data, o canal e o resultado do contato.');
        if(body.ate&&(body.resultado!=='Indisponível'||!recruitingDate(body.ate)))return bad('Informe uma data válida para indisponibilidade.');
        const vaga=rec.candidaturas.find((x:any)=>x.id===body.candidaturaId);
        if(body.candidaturaId&&!vaga)return bad('Candidatura não encontrada.');
        rec.historicoContato.unshift({id:crypto.randomUUID(),data:body.data,canal:body.canal,resultado:body.resultado,nota,registradoEm:now,por:actor,candidaturaId:vaga?.id||null,vaga:vaga?.vaga||null});
        if(body.resultado==='Indisponível'&&rec.disponibilidade?.situacao!=='Não contatar'){
          rec.disponibilidade={situacao:'Indisponível',ate:body.ate||null,nota,em:now,por:actor};
          (rec.historicoDisponibilidade||=[]).unshift(rec.disponibilidade);
        }
      }else if(action==='disponibilidade'){
        if(!RECRUIT_POLICIES.includes(body.situacao)||(body.ate&&(body.situacao!=='Indisponível'||!recruitingDate(body.ate))))return bad('Confira a situação e a data de disponibilidade.');
        rec.disponibilidade={situacao:body.situacao,ate:body.ate||null,nota,em:now,por:actor};
        (rec.historicoDisponibilidade||=[]).unshift(rec.disponibilidade);
      }else if(action==='decisao'){
        const app=rec.candidaturas.find((x:any)=>x.id===body.candidaturaId);
        if(!app||!RECRUIT_DECISIONS.includes(body.status))return bad('Confira a vaga e a decisão.');
        app.status=body.status;app.decisoes=app.decisoes||[];
        app.decisoes.unshift({status:body.status,nota,em:now,por:actor});
      }else if(action==='abrir-cv'||action==='revisar-cv'){
        if(!f.curriculo||body.arquivo!==f.curriculo)return reply(origin,409,{error:'O currículo mudou. Recarregue antes de continuar.'});
        const cv=rec.curriculo?.arquivo===f.curriculo?rec.curriculo:{arquivo:f.curriculo};
        if(action==='abrir-cv'){cv.abertoEm=now;cv.abertoPor=actor;}
        else if(body.revisado===true){cv.revisadoEm=now;cv.revisadoPor=actor;}
        else if(body.revisado===false){delete cv.revisadoEm;delete cv.revisadoPor;}
        else return bad('Informe se o currículo já foi revisado.');
        rec.curriculo=cv;
      }else return bad('Ação de recrutamento inválida.');
      f.recrutamento=rec;
      const next=current.revision+1;
      const saved=await db.from('portal_rh_data').update({payload,revision:next,updated_at:now,updated_by:actor}).eq('id',1).eq('revision',current.revision).select('revision').maybeSingle();
      if(saved.error)throw saved.error;
      if(!saved.data)return reply(origin,409,{error:'A base foi alterada. Recarregue antes de salvar.'});
      await audit(actor,'RH_RECRUITING_SAVE',f.id,{action});
      return reply(origin,200,{ok:true,recrutamento:rec,revision:next});
    }
    if(path==='/data'&&req.method==='GET'){
      const current=await row();current.payload=salarySync(current.payload);const f=ctx.admin?null:linkedEmployee(current.payload,ctx,false);
      if(f){const data=employeePayload(current.payload,f);return reply(origin,200,{ok:true,empty:false,revision:current.revision,updatedAt:current.updated_at,updatedBy:current.updated_by,data,userType:ctx.userType,user:ctx.me,employeeOnly:true,employeeId:f.id,permissions:{salary:false,bank:false,sensitive:true,documents:true,edit:false,upload:true}});}
      if(!ctx.admin&&!has(ctx.actions,'rh.visualizar_dados_basicos'))throw new Error('FUNCIONARIO_NAO_VINCULADO');
      const empty=!current.payload||Object.keys(current.payload).length===0;return reply(origin,200,{ok:true,empty,revision:current.revision,updatedAt:current.updated_at,updatedBy:current.updated_by,data:empty?{}:sanitize(current.payload,ctx),userType:ctx.userType,user:ctx.me,employeeOnly:false,permissions:{salary:has(ctx.actions,'rh.visualizar_salarios'),bank:has(ctx.actions,'rh.visualizar_dados_bancarios'),sensitive:has(ctx.actions,'rh.visualizar_dados_sensiveis'),documents:ctx.userType==='INTERNO'&&has(ctx.actions,'rh.visualizar_documentos'),edit:has(ctx.actions,'rh.editar_funcionarios'),recruitView:canReadRecruiting(ctx),recruitEdit:canEditRecruiting(ctx)}});
    }
    if(path==='/data'&&req.method==='PUT'){
      if(ctx.userType!=='INTERNO'||!has(ctx.actions,'rh.editar_funcionarios'))throw new Error('FORBIDDEN');
      const body=await req.json();if(!body?.data||typeof body.data!=='object'||Array.isArray(body.data))return reply(origin,400,{error:'Dados inválidos'});if(!Number.isSafeInteger(body.revision)||body.revision<0)return reply(origin,428,{error:'Revisão obrigatória. Recarregue os dados.'});
      const current=await row();if(!ctx.admin&&linkedEmployee(current.payload,ctx,false))throw new Error('FORBIDDEN');if(current.revision!==body.revision)return reply(origin,409,{error:'A base foi alterada. Recarregue antes de salvar.'});
      const incoming=structuredClone(body.data),safe=['id','nome','status','empresa','cargo','nivel','departamento','tipoVinculo','linkedin','dataAdmissao','dataDemissao','pasta','loginEmail','perfilRh'];
      if(ctx.admin||has(ctx.actions,'rh.visualizar_documentos'))safe.push('foto','curriculo','documentos');if(ctx.admin||has(ctx.actions,'rh.visualizar_dados_sensiveis'))safe.push('pessoal','avaliacao','obsAvaliacao','motivosObs','observacoes');if(ctx.admin||has(ctx.actions,'rh.visualizar_dados_bancarios'))safe.push('bancos');
      const originals=current.payload.funcionarios||[];
      const byId=new Map(originals.map((f:any)=>[String(f.id),f]));
      const submitted=incoming.funcionarios||[];
      if(!Array.isArray(submitted))return reply(origin,400,{error:'Cadastros inválidos.'});
      for(const f of submitted){
        if(byId.has(String(f.id))||f.status!=='Candidato')continue;
        if(originals.some((old:any)=>recruitingDuplicate(old,f)))return reply(origin,409,{error:'Já existe um cadastro com este e-mail ou telefone. Use a ficha existente.'});
      }
      const now=new Date().toISOString();
      const funcionarios=submitted.map((f:any)=>{
        const old:any=byId.get(String(f.id));
        if(!old){
          const {recrutamento:_ignore,cadastradoEm:_date,...newRecord}=f;
          return {...newRecord,salarioIndividual:has(ctx.actions,'rh.visualizar_salarios')?newRecord.salarioIndividual:undefined,cadastradoEm:now,pessoal:f.pessoal||{},bancos:f.bancos||[],documentos:f.documentos||[],projetos:f.projetos||[]};
        }
        const n={...old};safe.forEach(k=>{if(k in f)n[k]=f[k];});return n;
      });
      const linked=new Map<string,string>();for(const f of funcionarios){if(!isEmployeeAccess(f))continue;const e=email(f.loginEmail);if(!/^\S+@\S+\.\S+$/.test(e))return reply(origin,400,{error:`E-mail de acesso inválido em ${f.nome||f.id}`});if(linked.has(e))return reply(origin,409,{error:'O mesmo e-mail de acesso está vinculado a mais de um funcionário.'});linked.set(e,String(f.id));}
      const payload={...current.payload,...incoming,bibliotecaRh:current.payload.bibliotecaRh,tabelasSalariais:current.payload.tabelasSalariais,cargosMeta:salaryTable(current.payload)?[...(incoming.cargosMeta||[]).filter((m:any)=>!electronicsRole(m)&&m.nome!==salaryTable(current.payload).cargo),...(current.payload.cargosMeta||[]).filter((m:any)=>electronicsRole(m)||m.nome===salaryTable(current.payload).cargo)]:incoming.cargosMeta,funcionarios,cargos:current.payload.cargos||[],regrasSalario:current.payload.regrasSalario||[],projetos:current.payload.projetos||[],clientes:current.payload.clientes||[]},next=body.revision+1;
      validateFileLinks(payload,current.payload);
      const saved=await db.from('portal_rh_data').update({payload,revision:next,updated_at:new Date().toISOString(),updated_by:ctx.me.email}).eq('id',1).eq('revision',body.revision).select('revision').maybeSingle();if(saved.error)throw saved.error;if(!saved.data)return reply(origin,409,{error:'A base foi alterada. Recarregue antes de salvar.'});await audit(ctx.me.email,'RH_DATA_SAVE','RH',{revision:next});return reply(origin,200,{ok:true,revision:next});
    }
    if(path==='/bootstrap'&&req.method==='POST'){
      if(!ctx.admin)throw new Error('FORBIDDEN');const body=await req.json();if(!body?.data||typeof body.data!=='object'||Array.isArray(body.data)||Object.keys(body.data).length===0)return reply(origin,400,{error:'Dados inválidos'});if(body.force)return reply(origin,409,{error:'Substituição forçada não permitida'});const current=await row();if(current.payload&&Object.keys(current.payload).length>0)return reply(origin,409,{error:'Base RH já inicializada'});const next=(current.revision||0)+1,values={payload:body.data,revision:next,updated_at:new Date().toISOString(),updated_by:ctx.me.email};let saved;if(current.id)saved=await db.from('portal_rh_data').update(values).eq('id',1).eq('revision',current.revision).eq('payload','{}').select('revision').maybeSingle();else saved=await db.from('portal_rh_data').insert({id:1,...values}).select('revision').maybeSingle();if(saved.error?.code==='23505'||(!saved.error&&!saved.data))return reply(origin,409,{error:'Base RH já inicializada'});if(saved.error)throw saved.error;await audit(ctx.me.email,'RH_DATA_BOOTSTRAP','RH',{revision:next});return reply(origin,200,{ok:true,revision:next});
    }
    return reply(origin,404,{error:'NOT_FOUND'});
  }catch(e){const m=e instanceof Error?e.message:'ERROR';const status=e instanceof SyntaxError?400:m==='UNAUTHENTICATED'?401:['FORBIDDEN','FUNCIONARIO_NAO_VINCULADO'].includes(m)?403:m==='VINCULO_DUPLICADO'?409:m==='FUNCIONARIO_INVALIDO'?400:['ARQUIVO_INVALIDO','FORMATO_INVALIDO'].includes(m)?400:500;const friendly=m==='FUNCIONARIO_INVALIDO'?'O arquivo e o cadastro devem corresponder ao mesmo funcionário.':m==='FUNCIONARIO_NAO_VINCULADO'?'Seu acesso individual ao RH ainda não foi vinculado pelo administrador.':m==='ARQUIVO_INVALIDO'?'Arquivo inválido ou maior que 10 MB.':m==='FORMATO_INVALIDO'?'Formato não permitido. Use PDF, imagem, DOC ou DOCX.':m;return reply(origin,status,{error:friendly});}
});
