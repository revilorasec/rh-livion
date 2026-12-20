import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {test} from 'node:test';

const source=readFileSync(new URL('./supabase/functions/rh-api/index.ts',import.meta.url),'utf8');
const code=stripTypeScriptTypes(source.replace(/^import .*\r?\n/gm,''));
const tenant='911e1aee-070e-421b-ae71-439f01c2263e',client='88cf5cba-9f67-467d-8a51-9638200bed52';
const token='x.'+Buffer.from(JSON.stringify({tid:tenant,azp:client})).toString('base64url')+'.x';
const basePayload={
  meta:{},empresas:['Livion'],cargos:[{cargo:'Analista',nivel:'1',salario:99999}],regrasSalario:[],projetos:[{id:'P1',nome:'Secreto'}],clientes:[],
  funcionarios:[
    {id:'F1',nome:'Ana Silva',perfilRh:'FUNCIONARIO',loginEmail:'ana@example.invalid',status:'Ativo',empresa:'Livion',cargo:'Analista',nivel:'1',bancos:[{conta:'secreta'}],pessoal:{emailPessoal:'ana@example.invalid',cpf:'111'},documentos:[{id:'D1',tipo:'Holerite',nome:'holerite.pdf',arquivo:'supabase:funcionarios/F1/holerites/own.pdf',storage:'supabase'}],projetos:[]},
    {id:'F2',nome:'Outra Pessoa',perfilRh:'OPERACIONAL',loginEmail:null,status:'Ativo',bancos:[{conta:'outra'}],pessoal:{cpf:'222'},documentos:[{id:'D2',tipo:'Contrato',arquivo:'supabase:funcionarios/F2/documentos/other.pdf',storage:'supabase'}],projetos:[]},
  ],
  ferias:[{id:'V1',funcionarioId:'F1',opcoesFuncionario:[{inicio:'2026-12-01',fim:'2026-12-10',anexos:[{id:'A1',arquivo:'ferias/V1/own.pdf',storage:'supabase'}]}]},{id:'V2',funcionarioId:'F2'}],holerites:[],
};

function fixture({email='ana@example.invalid',admin=false,actions=['*'],payload=basePayload,userType='INTERNO',apps=['rh'],conflicts=0,failUpdates=false}={}){
  let handler;const state={row:{id:1,revision:7,payload:structuredClone(payload),updated_at:null,updated_by:null},writes:0,uploads:[],removes:[],signed:[],reads:[]};
  const db={
    from(table){let op='read',values=null,filters=[];const q={
      select(){return q;},eq(k,v){filters.push([k,v]);return q;},update(v){op='update';values=v;return q;},insert(v){op='insert';values=v;return q;},
      async maybeSingle(){
        if(table==='portal_users')return {data:{active:true,profile:admin?'ADMINISTRADOR':'USUARIO',apps,actions,user_type:userType}};
        if(table==='access_audit')return {data:null,error:null};
        if(op==='read')return {data:structuredClone(state.row),error:null};
        if(op==='update'&&failUpdates)return {data:null,error:{message:'Falha simulada'}};
        if(op==='update'&&conflicts-->0){state.row.revision++;state.row.payload.meta.concurrent='preservado';return {data:null,error:null};}
        if(op==='update'&&!filters.every(([k,v])=>state.row[k]===v))return {data:null,error:null};
        if(op==='update'){state.row={...state.row,...structuredClone(values)};state.writes++;return {data:{revision:state.row.revision},error:null};}
        return {data:null,error:null};
      },
    };return q;},
    storage:{from(){return {
      async upload(path,file){state.uploads.push({path,size:file.size});return {data:{path},error:null};},
      async remove(paths){state.removes.push(...paths);return {data:paths,error:null};},
      async createSignedUploadUrl(path){state.signed.push({path});return {data:{signedUrl:"https://files.invalid/upload/"+path},error:null};},
      async download(path){
        state.reads.push(path);
        return {data:path.endsWith('.docx')?new Blob(['synthetic template'],{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}):new Blob(['%PDF-1.4'],{type:'application/pdf'})};
      },
    };}},
  };
  vm.runInNewContext(code,{portalContext:async()=>({user:{email,name:'Synthetic'},administrator:admin,actions}),createClient:()=>db,Deno:{env:{get:()=>''},serve:fn=>{handler=fn;}},Request,Response,URL,FormData,File,Blob,TextDecoder,crypto,structuredClone,atob,console,fetch:async()=>Response.json({id:'synthetic',displayName:'Synthetic',mail:email})});
  return {state,async call(path='/data',{method='GET',body=null,authenticated=true}={}){const headers=authenticated?{Authorization:'Bearer '+token}:{};let requestBody;if(body instanceof FormData)requestBody=body;else if(body!=null){headers['Content-Type']='application/json';requestBody=JSON.stringify(body);}return handler(new Request('https://example.invalid/rh-api'+path,{method,headers,body:requestBody}));}};
}

test('vínculo exato retorna somente o próprio funcionário e seus registros',async()=>{
  const f=fixture(),r=await f.call(),b=await r.json();assert.equal(r.status,200);assert.equal(b.employeeOnly,true);assert.equal(b.data.funcionarios.length,1);assert.equal(b.data.funcionarios[0].id,'F1');assert.equal(b.data.funcionarios[0].bancos,undefined);assert.deepEqual(b.data.projetos,[]);assert.equal(b.data.ferias.length,1);assert.equal(b.data.holerites.length,1);
});

test('nome parecido sem perfil e e-mail exatos não cria acesso',async()=>{
  const payload=structuredClone(basePayload);payload.funcionarios[0].perfilRh='OPERACIONAL';payload.funcionarios[0].loginEmail=null;const f=fixture({email:'ana.silva@example.invalid',payload,actions:[]});const r=await f.call();assert.equal(r.status,403);assert.match((await r.json()).error,/ainda não foi vinculado/);
});

test('vínculo duplicado bloqueia a leitura em vez de liberar dados gerais',async()=>{const payload=structuredClone(basePayload);payload.funcionarios[1].perfilRh='FUNCIONARIO';payload.funcionarios[1].loginEmail='ana@example.invalid';const r=await fixture({payload}).call();assert.equal(r.status,409);});

test('funcionário vinculado não grava a base mesmo com ação administrativa residual',async()=>{
  const f=fixture({actions:['*']}),r=await f.call('/data',{method:'PUT',body:{data:basePayload,revision:7}});assert.equal(r.status,403);assert.equal(f.state.writes,0);
});

test('perfil externo continua bloqueado no RH',async()=>{const r=await fixture({userType:'EXTERNO'}).call();assert.equal(r.status,403);});

test('funcionário abre arquivo próprio, mas não arquivo de terceiro',async()=>{
  const own=fixture(),r1=await own.call('/staff-files?private=1&path='+encodeURIComponent('funcionarios/F1/holerites/own.pdf'));assert.equal(r1.status,200);assert.equal(own.state.reads[0],'funcionarios/F1/holerites/own.pdf');
  const other=fixture(),r2=await other.call('/staff-files?path='+encodeURIComponent('funcionarios/F2/documentos/other.pdf'));assert.equal(r2.status,403);assert.equal(other.state.signed.length,0);
});

test('funcionário anexa documento somente ao próprio cadastro e não pode excluir',async()=>{
  const f=fixture(),form=new FormData();form.append('tipo','Comprovante');form.append('file',new File(['conteudo'],'comprovante.pdf',{type:'application/pdf'}));const up=await f.call('/employee-files',{method:'POST',body:form});assert.equal(up.status,201);assert.equal(f.state.writes,1);assert.equal(f.state.row.payload.funcionarios[0].documentos.length,2);assert.equal(f.state.row.payload.funcionarios[1].documentos.length,1);assert.match(f.state.uploads[0].path,/^funcionarios\/F1\/enviados\//);
  const del=await f.call('/staff-files?path='+encodeURIComponent(f.state.uploads[0].path),{method:'DELETE'});assert.equal(del.status,403);assert.equal(f.state.removes.length,0);
});

test('administrador continua recebendo a base completa',async()=>{const f=fixture({admin:true}),r=await f.call(),b=await r.json();assert.equal(r.status,200);assert.equal(b.employeeOnly,false);assert.equal(b.data.funcionarios.length,2);});

test('backend rejeita e-mail individual duplicado',async()=>{const payload=structuredClone(basePayload);payload.funcionarios[1].perfilRh='FUNCIONARIO';payload.funcionarios[1].loginEmail='ana@example.invalid';const f=fixture({admin:true}),r=await f.call('/data',{method:'PUT',body:{data:payload,revision:7}});assert.equal(r.status,409);assert.equal(f.state.writes,0);});

test('interface individual e configuração administrativa estão presentes e o JavaScript é válido',()=>{
  const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');for(const marker of ['const APP_VER = "1.29.0"','Área individual: você está vendo somente seus próprios dados.','employee-home','employee-data','employee-vacations','employee-documents','employee-payslips','Funcionário — vê somente os próprios dados','E-mail exato para entrar no RH','Holerite','/employee-files'])assert.ok(html.includes(marker),marker);for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))if(match[1].trim())new vm.Script(match[1]);
});


function payslipUI({doc=null,save=true}={}){
  const html=readFileSync(new URL('./index.html',import.meta.url),'utf8'),f={id:'F1',nome:'Ana Silva',documentos:doc?[structuredClone(doc)]:[]};
  const state={f,uploads:[],messages:[],saves:0},controls={};for(const key of ['tipo','emissao','validade']){const row={hidden:false};controls[key]={value:key==='tipo'?(doc?.tipo||'RG'):'',closest:()=>row,addEventListener(_event,fn){this.change=fn;}};}
  const ctx={A:{},DB:{funcionarios:[f],holerites:[]},getF:()=>f,uid:()=> 'NEW',busy:()=>{},toast:m=>state.messages.push(m),saveDB:async()=>{state.saves++;return save;},uploadStaffFile:async(file,id,category)=>{state.uploads.push({file,id,category});return {arquivo:'funcionarios/F1/holerites/new.pdf',nome:file.name};},openForm(_title,fields,values,onSave){Object.assign(state,{fields,values,onSave});return {querySelector:selector=>controls[selector.slice(4)]};},esc:s=>String(s??'').replaceAll('<','&lt;'),fmtDate:v=>v,employeeFileActions:()=>'<button>Abrir</button><button>Baixar</button>',employeeScope:()=>''};
  vm.createContext(ctx);for(const name of ['employeePayslip','payslipMonth','payslipTitle','documentTitle','documentFilename','documentDate','documentGroups','groupedDocuments','employeePayslips','employeeDocRow','vEmployeePayslips'])vm.runInContext(html.split(/\r?\n/).find(line=>line.startsWith('function '+name+'(')),ctx);
  const start=html.indexOf('const TIPOS_DOC ='),end=html.indexOf('A.delDoc',start);vm.runInContext(html.slice(start,end),ctx);ctx.A.editDoc('F1',doc?0:-1);return {ctx,state,controls};
}

test('formulário usa nome livre obrigatório e arquivo, sem campo de competência',async()=>{
  const {state,controls}=payslipUI();controls.tipo.value='Holerite';controls.tipo.change();assert.equal(controls.emissao.closest().hidden,true);assert.equal(controls.validade.closest().hidden,true);assert.ok(!state.fields.some(f=>f.k==='competencia'));assert.ok(state.fields.find(f=>f.k==='titulo').req);
  assert.equal(await state.onSave({tipo:'Holerite',titulo:'  '}),false);assert.equal(await state.onSave({tipo:'Holerite',titulo:'Recibo especial'}),false);assert.equal(state.saves,0);
  await state.onSave({tipo:'Holerite',titulo:'Recibo especial',_file:{name:'original.pdf',size:100},observacoes:'Texto livre'});const doc=state.f.documentos[0];assert.equal(doc.titulo,'Recibo especial');assert.equal(doc.nome,'original.pdf');assert.equal(doc.competencia,null);assert.equal(doc.observacoes,'Texto livre');
});
test('editar nome mantém arquivo e metadados anteriores; falha preserva registro',async()=>{
  const doc={id:'D1',tipo:'Holerite',competencia:'2026-11',arquivo:'supabase:old.pdf',nome:'original.pdf',emissao:'2026-12-05'};
  const {state}=payslipUI({doc});await state.onSave({tipo:'Holerite',titulo:'2026-11 - 13o salario - adiantamento'});assert.equal(state.f.documentos[0].titulo,'2026-11 - 13o salario - adiantamento');assert.equal(state.f.documentos[0].arquivo,doc.arquivo);assert.equal(state.f.documentos[0].emissao,doc.emissao);assert.equal(state.uploads.length,0);
  const failed=payslipUI({doc,save:false});assert.equal(await failed.state.onSave({tipo:'Holerite',titulo:'Novo nome'}),false);assert.equal(failed.state.f.documentos[0].titulo,undefined);
});
test('lista mantém título exato, extensão, observação e ações; preserva legado',()=>{
  const {ctx,state}=payslipUI();state.f.documentos=[{id:'old',tipo:'Holerite',competencia:'2026-11'},{id:'oct',tipo:'Holerite',titulo:'2026-10 - 13o salario - integral',nome:'2026-10 - 13o salario - integral - ANA SILVA.pdf',observacoes:'<Observação>'},{id:'jan',tipo:'Holerite',titulo:'2027-01 - Holerite'},{id:'free',tipo:'Holerite',titulo:'Recibo especial'}];
  const html=ctx.vEmployeePayslips();assert.ok(html.includes('<b>2026-10 - 13o salario - integral</b>'));assert.ok(html.includes('2026-10 - 13o salario - integral - ANA SILVA.pdf'));assert.ok(html.includes('&lt;Observação>'));assert.ok(html.includes('Abrir'));assert.ok(html.includes('Baixar'));assert.ok(html.includes('Holerite — Novembro de 2026'));assert.ok(html.indexOf('2027-01 - Holerite')<html.indexOf('2026-10 - 13o salario - integral'));assert.ok(html.includes('Recibo especial'));
});
test('importação remove somente o nome do funcionário e preserva 13º e versões',()=>{
  const {ctx}=payslipUI();for(const title of ['2025-09 - Holerite','2025-11 - 13o salario - adiantamento','2025-12 - 13o salario - integral','2025-10 - Holerite - Retificado'])assert.equal(ctx.payrollImportItem({name:title+' - ANA SILVA.pdf',size:100},{nome:'Ana Silva'}).titulo,title);
  assert.equal(ctx.payrollImportItem({name:'2025-09 - Holerite - ALESSANDRA MARIA VENANCIO GONCALVES.pdf',size:100},{nome:'Alessandra Maria Venâncio Gonçalves'}).titulo,'2025-09 - Holerite');
  assert.throws(()=>ctx.payrollImportItem({name:'2025-09 - Holerite - OUTRA PESSOA.pdf',size:100},{nome:'Ana Silva'}),/não corresponde/);
});

function importForm({name='Ana Silva',id='F1',filename='2025-11 - Holerite - ANA SILVA.pdf',title='2025-11 - Holerite',content='%PDF-1.4 synthetic'}={}){const f=new FormData();f.append('employeeId',id);f.append('employeeName',name);f.append('titulo',title);f.append('file',new File([content],filename,{type:'application/pdf'}));return f;}
test('API importa apenas ao destino conferido e repetição não duplica arquivo',async()=>{
  const f=fixture({admin:true});let r=await f.call('/payslip-files',{method:'POST',body:importForm()});assert.equal(r.status,201);let b=await r.json();assert.equal(b.file.titulo,'2025-11 - Holerite');assert.equal(b.file.nome,'2025-11 - Holerite - ANA SILVA.pdf');assert.equal(b.file.competencia,'2025-11');assert.equal(f.state.row.payload.funcionarios[0].documentos.length,2);assert.equal(f.state.row.payload.funcionarios[1].documentos.length,1);
  r=await f.call('/payslip-files',{method:'POST',body:importForm()});assert.equal(r.status,200);assert.equal((await r.json()).skipped,true);assert.equal(f.state.uploads.length,1);assert.equal(f.state.writes,1);
  const own=fixture({payload:f.state.row.payload});const data=await (await own.call()).json();assert.equal(data.data.funcionarios[0].documentos[1].titulo,'2025-11 - Holerite');assert.equal(data.data.funcionarios.length,1);
});
test('API bloqueia funcionário, nome de terceiro, PDF inválido e cadastro inexistente',async()=>{
  let f=fixture(),r=await f.call('/payslip-files',{method:'POST',body:importForm()});assert.equal(r.status,403);assert.equal(f.state.uploads.length,0);
  for(const args of [{name:'Outra Pessoa'},{id:'missing'},{filename:'2025-11 - Holerite - OUTRA PESSOA.pdf'},{content:'nao e PDF'}]){f=fixture({admin:true});r=await f.call('/payslip-files',{method:'POST',body:importForm(args)});assert.equal(r.status,400);assert.equal(f.state.uploads.length,0);}
});
test('importação preserva gravação concorrente e remove apenas upload não registrado em falha',async()=>{
  const f=fixture({admin:true,conflicts:1}),r=await f.call('/payslip-files',{method:'POST',body:importForm()});assert.equal(r.status,201);assert.equal(f.state.row.payload.meta.concurrent,'preservado');assert.equal(f.state.uploads.length,1);assert.equal(f.state.removes.length,0);
  const failed=fixture({admin:true,failUpdates:true});assert.equal((await failed.call('/payslip-files',{method:'POST',body:importForm()})).status,500);assert.equal(failed.state.writes,0);assert.equal(failed.state.removes[0],failed.state.uploads[0].path);
});
test('envio individual preserva nome e observação no próprio cadastro',async()=>{
  const f=fixture(),body=new FormData();body.append('titulo','Meu comprovante');body.append('observacoes','Atualização cadastral');body.append('file',new File(['conteudo'],'comprovante.pdf',{type:'application/pdf'}));assert.equal((await f.call('/employee-files',{method:'POST',body})).status,201);const d=f.state.row.payload.funcionarios[0].documentos[1];assert.equal(d.titulo,'Meu comprovante');assert.equal(d.observacoes,'Atualização cadastral');const data=await (await f.call()).json();assert.equal(data.data.funcionarios[0].documentos[1].titulo,'Meu comprovante');
});

test('plano externo exige administrador e valida o lote inteiro antes de assinar',async()=>{
  const body={files:[{employeeId:'F1',employeeName:'Ana Silva',nome:'2025-11 - Holerite - ANA SILVA.pdf',titulo:'2025-11 - Holerite',size:100,sha256:'a'.repeat(64)}]};
  assert.equal((await fixture().call('/payslip-upload-plan',{method:'POST',body})).status,403);
  const f=fixture({admin:true}),r=await f.call('/payslip-upload-plan',{method:'POST',body});assert.equal(r.status,200);const b=await r.json();assert.equal(b.entries.length,1);assert.equal(b.entries[0].objectPath,'funcionarios/F1/holerites/'+('a'.repeat(64))+'.pdf');assert.equal(f.state.writes,0);
  const bad=fixture({admin:true});body.files.push({...body.files[0],employeeName:'Outra Pessoa'});assert.equal((await bad.call('/payslip-upload-plan',{method:'POST',body})).status,400);assert.equal(bad.state.signed.length,0);
});


test('grupos recolhidos ordenam por referência e preservam índices de edição',()=>{
 const {ctx}=payslipUI();
 const docs=[{tipo:'RG',emissao:'2020-01-01'},{tipo:'Holerite',titulo:'2025-09 - Holerite',adicionadoEm:'2026-11-11'},{tipo:'Holerite',titulo:'2026-10 - Holerite',adicionadoEm:'2026-11-11'},{tipo:'Holerite',titulo:'2025-12 - 13o salario - integral'},{tipo:'RG',emissao:'2025-02-01'},{tipo:'Holerite',titulo:'Sem referência'}];
 const original=JSON.stringify(docs),groups=ctx.documentGroups(docs);
 assert.equal(groups[0].type,'Holerites');assert.deepEqual(Array.from(groups[0].items,x=>x.i),[2,3,1,5]);assert.deepEqual(Array.from(groups[1].items,x=>x.i),[4,0]);assert.equal(JSON.stringify(docs),original);
 const rendered=ctx.groupedDocuments(docs,(d,i)=>'<button data-edit="'+i+'">'+ctx.documentTitle(d)+'</button>');
 assert.match(rendered,/<details class="document-group"><summary>/);assert.ok(!rendered.includes('<details class="document-group" open'));assert.ok(rendered.indexOf('2026-10 - Holerite')<rendered.indexOf('2025-09 - Holerite'));assert.match(rendered,/data-edit="2">2026-10 - Holerite/);
});

test('biblioteca bloqueia funcionário mesmo com ações residuais e não aparece na projeção individual',async()=>{
 const payload=structuredClone(basePayload);payload.bibliotecaRh={categorias:[{id:'secret',nome:'RH'}],documentos:[{id:'SECRET',arquivo:'biblioteca/secret/private.pdf'}]};const f=fixture({payload});
 for(const [path,method,body] of [['/library','GET'],['/library/files?id=SECRET','GET'],['/library/categories','POST',{revision:7,nome:'Inválido'}],['/library/documents','POST',{revision:7,id:'SECRET',action:'archive'}]])assert.equal((await f.call(path,{method,body})).status,403);
 assert.equal((await (await f.call()).json()).data.bibliotecaRh,undefined);assert.equal(f.state.writes,0);assert.equal(f.state.signed.length,0);
 assert.equal((await f.call('/staff-files?path='+encodeURIComponent('biblioteca/secret/private.pdf'))).status,400);
});
test('RH gerencia categorias sem excluir grupos ocupados e leitura não permite escrita',async()=>{
 const f=fixture({admin:true});let r=await f.call('/library');assert.equal((await r.json()).library.categorias.length,3);
 r=await f.call('/library/categories',{method:'POST',body:{revision:7,nome:'Treinamento'}});assert.equal(r.status,200);const c=(await r.json()).library.categorias.at(-1);
 assert.equal((await f.call('/library/categories',{method:'POST',body:{revision:8,id:c.id,nome:'Capacitação'}})).status,200);
 assert.equal((await f.call('/library/categories',{method:'POST',body:{revision:9,nome:'CAPACITAÇÃO'}})).status,409);
 const read=fixture({email:'rh-reader@example.invalid',actions:['rh.visualizar_documentos','rh.visualizar_dados_basicos']});assert.equal((await read.call('/library')).status,200);assert.equal((await read.call('/library/categories',{method:'POST',body:{revision:7,nome:'Não'}})).status,403);
 assert.equal((await fixture({email:'basic@example.invalid',actions:['rh.visualizar_dados_basicos']}).call('/library')).status,403);
});
function libraryForm(revision=7){const form=new FormData();form.append('revision',String(revision));form.append('titulo','Modelo de contrato');form.append('categoriaId','contratacao');form.append('versao','1.0');form.append('revisao','2026-11-24');form.append('descricao','Modelo em branco');form.append('file',new File(['synthetic template'],'modelo.docx',{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}));return form;}
test('biblioteca cadastra modelo, preserva anexo na edição, entrega o arquivo privado e arquiva sem apagar',async()=>{
 const f=fixture({admin:true});let r=await f.call('/library/documents',{method:'POST',body:libraryForm()});assert.equal(r.status,200);let d=(await r.json()).library.documentos[0];assert.equal(d.nome,'modelo.docx');assert.match(d.arquivo,/^biblioteca\//);assert.equal(f.state.row.payload.funcionarios[0].documentos.length,1);
 r=await f.call('/library/documents',{method:'POST',body:{revision:8,id:d.id,titulo:'Contrato revisado',categoriaId:'contratacao',versao:'1.1'}});assert.equal(r.status,200);assert.equal((await r.json()).library.documentos[0].arquivo,d.arquivo);assert.equal(f.state.uploads.length,1);
 assert.equal((await f.call('/library/files?private=1&id='+d.id)).status,200);assert.deepEqual(f.state.reads,[d.arquivo]);assert.equal((await f.call('/library/files?id=missing')).status,404);
 assert.equal((await f.call('/library/categories',{method:'POST',body:{revision:9,id:'contratacao',action:'delete'}})).status,409);
 assert.equal((await f.call('/library/documents',{method:'POST',body:{revision:9,id:d.id,action:'archive'}})).status,200);assert.equal(f.state.row.payload.bibliotecaRh.documentos[0].arquivado,true);assert.equal(f.state.removes.length,0);
 assert.equal((await f.call('/library/documents',{method:'POST',body:{revision:10,id:d.id,action:'restore'}})).status,200);
});
test('conflito não perde biblioteca nem deixa upload novo órfão; cliente antigo preserva modelos',async()=>{
 const f=fixture({admin:true,conflicts:1});assert.equal((await f.call('/library/documents',{method:'POST',body:libraryForm()})).status,409);assert.equal(f.state.writes,0);assert.equal(f.state.removes[0],f.state.uploads[0].path);
 const payload=structuredClone(basePayload);payload.bibliotecaRh={categorias:[{id:'c',nome:'RH'}],documentos:[]};const old=fixture({admin:true,payload}),incoming=structuredClone(basePayload);incoming.bibliotecaRh={documentos:['forged']};assert.equal((await old.call('/data',{method:'PUT',body:{revision:7,data:incoming}})).status,200);assert.deepEqual(old.state.row.payload.bibliotecaRh,payload.bibliotecaRh);
});

const candidatePayload=()=>{
  const p=structuredClone(basePayload);
  p.funcionarios.push({id:'FUN0123',nome:'Pessoa Fictícia',status:'Candidato',pessoal:{emailPessoal:'pessoa@example.invalid',telefonePessoal:'(35) 99999-0102'},curriculo:'supabase:curriculos/FUN0123/cv.pdf',documentos:[],projetos:[]});
  return p;
};
const recruitment=(f,action,values={},revision=f.state.row.revision)=>f.call('/recruiting',{method:'POST',body:{id:'FUN0123',revision,action,...values}});
test('recrutamento guarda histórico da mesma pessoa e separa decisão por vaga de não contatar',async()=>{
  const f=fixture({email:'rh@example.invalid',admin:true,payload:candidatePayload()});
  let a=await (await recruitment(f,'candidatura',{vaga:'Técnico'})).json();
  assert.equal(a.recrutamento.candidaturas[0].vaga,'Técnico');
  const id=a.recrutamento.candidaturas[0].id;
  a=await (await recruitment(f,'contato',{data:'2026-12-06',canal:'Telefone',resultado:'Indisponível',ate:'2027-03-01',candidaturaId:id,nota:'Retorno combinado',por:'forjado@example.invalid'})).json();
  assert.equal(a.recrutamento.historicoContato[0].por,'rh@example.invalid');
  assert.equal(a.recrutamento.historicoContato[0].vaga,'Técnico');
  assert.equal(a.recrutamento.disponibilidade.ate,'2027-03-01');
  a=await (await recruitment(f,'decisao',{candidaturaId:id,status:'Não aprovado',nota:'Requisito da vaga'})).json();
  assert.equal(a.recrutamento.candidaturas[0].decisoes[0].nota,'Requisito da vaga');
  a=await (await recruitment(f,'disponibilidade',{situacao:'Não contatar',nota:'Pedido da pessoa'})).json();
  assert.equal(a.recrutamento.historicoDisponibilidade[1].situacao,'Indisponível');
  a=await (await recruitment(f,'candidatura',{vaga:'Assistente'})).json();
  assert.equal(a.recrutamento.candidaturas[1].status,'Não aprovado');
  assert.equal(a.recrutamento.candidaturas[0].status,'Em análise');
  assert.equal(a.recrutamento.disponibilidade.situacao,'Não contatar');
  assert.equal(f.state.row.payload.funcionarios.length,3);
});
test('abertura do currículo não equivale a revisão e uma versão antiga não altera indicador',async()=>{
  const f=fixture({email:'rh@example.invalid',admin:true,payload:candidatePayload()});
  const arquivo=f.state.row.payload.funcionarios.at(-1).curriculo;
  let a=await (await recruitment(f,'abrir-cv',{arquivo})).json();
  assert.ok(a.recrutamento.curriculo.abertoEm);
  assert.equal(a.recrutamento.curriculo.revisadoEm,undefined);
  a=await (await recruitment(f,'revisar-cv',{arquivo,revisado:true})).json();
  assert.equal(a.recrutamento.curriculo.revisadoPor,'rh@example.invalid');
  f.state.row.payload.funcionarios.at(-1).curriculo='supabase:curriculos/FUN0123/novo.pdf';
  assert.equal((await recruitment(f,'revisar-cv',{arquivo,revisado:true})).status,409);
  a=await (await recruitment(f,'abrir-cv',{arquivo:f.state.row.payload.funcionarios.at(-1).curriculo})).json();
  assert.equal(a.recrutamento.curriculo.revisadoEm,undefined);
});
test('permissões, validação e conflito protegem o histórico de recrutamento',async()=>{
  const p=candidatePayload();
  p.funcionarios.at(-1).recrutamento={candidaturas:[],historicoContato:[{nota:'privada'}]};
  const general=fixture({email:'geral@example.invalid',payload:p,actions:['rh.visualizar_dados_basicos','rh.editar_funcionarios']});
  assert.equal((await recruitment(general,'candidatura',{vaga:'X'})).status,403);
  const visible=await (await general.call()).json();
  assert.equal(visible.data.funcionarios.at(-1).recrutamento,undefined);
  const employee=fixture({email:'ana@example.invalid',payload:p,actions:['*']});
  assert.equal((await recruitment(employee,'candidatura',{vaga:'X'})).status,403);
  const external=fixture({email:'ext@example.invalid',userType:'CLIENTE',payload:p,actions:['*']});
  assert.equal((await recruitment(external,'candidatura',{vaga:'X'})).status,403);
  const admin=fixture({email:'rh@example.invalid',admin:true,payload:p,conflicts:1});
  assert.equal((await recruitment(admin,'contato',{data:'2026-02-31',canal:'Telefone',resultado:'Não atendeu'})).status,400);
  assert.equal((await recruitment(admin,'candidatura',{vaga:'X'},6)).status,409);
  assert.equal((await recruitment(admin,'candidatura',{vaga:'X'})).status,409);
  assert.equal(admin.state.writes,0);
  assert.equal(admin.state.row.payload.funcionarios.at(-1).recrutamento.historicoContato[0].nota,'privada');
});
test('cadastro rejeita duplicata exata e registra data no servidor; PUT preserva o recrutamento existente',async()=>{
  const p=candidatePayload();
  p.funcionarios.at(-1).recrutamento={candidaturas:[],historicoContato:[{nota:'original'}]};
  const f=fixture({email:'rh@example.invalid',admin:true,payload:p});
  const save=data=>f.call('/data',{method:'PUT',body:{revision:f.state.row.revision,data}});
  for(const pessoal of [{emailPessoal:' PESSOA@EXAMPLE.INVALID '},{telefonePessoal:'+55 35 99999-0102'}]){
    const d=structuredClone(p);d.funcionarios.push({id:'FUN0124',nome:'Duplicata',status:'Candidato',pessoal});
    assert.equal((await save(d)).status,409);
  }
  const d=structuredClone(p);d.funcionarios.at(-1).recrutamento={candidaturas:[],historicoContato:[]};
  d.funcionarios.push({id:'FUN0124',nome:'Pessoa Nova',status:'Candidato',cadastradoEm:'1990-01-01',recrutamento:{indevido:true},pessoal:{emailPessoal:'novo@example.invalid'}});
  assert.equal((await save(d)).status,200);
  assert.equal(f.state.row.payload.funcionarios.at(-2).recrutamento.historicoContato[0].nota,'original');
  assert.equal(f.state.row.payload.funcionarios.at(-1).recrutamento,undefined);
  assert.notEqual(f.state.row.payload.funcionarios.at(-1).cadastradoEm,'1990-01-01');
});

function candidateUI({edit=true,view=true}={}){
  const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
  const f={id:'FUN0002',nome:'Zélia Exemplo',status:'Candidato',cargo:'Técnica',curriculo:'supabase:curriculos/FUN0002/cv.pdf',pessoal:{emailPessoal:'z@example.invalid',telefonePessoal:'(35) 99999-0101'},projetos:[]};
  const recent={id:'FUN0003',nome:'Ana Exemplo',status:'Candidato',cadastradoEm:'2026-12-06T10:00:00Z',projetos:[]};
  const blocked={id:'FUN0001',nome:'Bruno Exemplo',status:'Não Contratado',projetos:[],recrutamento:{candidaturas:[{id:'v1',vaga:'<Vaga anterior>',status:'Não aprovado'}],historicoContato:[{data:'2026-11-04',canal:'Telefone',resultado:'Sem resposta',nota:'<texto>'}],disponibilidade:{situacao:'Não contatar'}}};
  const state={saved:[],form:null,rendered:0,popup:null,popupBlocked:false};
  const ctx={A:{},S:{filtro:'Candidato',busca:'',ordCadastros:'recente',candFiltro:'todos'},DB:{funcionarios:[f,blocked,recent],projetos:[]},PORTAL_DATA_META:{revision:7,permissions:{recruitView:view,recruitEdit:edit}},aviso:'',esc:s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),fmtDate:v=>v,sBadge:()=>'',avatarHtml:()=>'',ICONS:{},busy:()=>{},toast:m=>{state.message=m;},render:()=>{state.rendered++;},
    getF:id=>[f,blocked,recent].find(x=>x.id===id),openForm:(title,fields,values,save)=>{state.form={title,fields,values,save};},localStorage:{setItem(){}},
    staffPreview:async(path,vac,download,id)=>{if(state.popupBlocked)throw Error('Falha simulada');state.preview={path,id};},
    window:{open(){if(state.popupBlocked)return null;state.popup={closed:false,close(){this.closed=true;}};return state.popup;}},
    rhApi:async(path,options)=>{if(path.startsWith('/staff-files'))return {url:'https://files.invalid/cv'};const data=JSON.parse(options.body);state.saved.push(data);return {revision:data.revision+1,recrutamento:{curriculo:{arquivo:f.curriculo,abertoEm:'2026-12-06T10:00:00Z'}}};}};
  vm.createContext(ctx);
  vm.runInContext(html.slice(html.indexOf('function searchKey(v)'),html.indexOf('function vacationDecision(')),ctx);
  vm.runInContext(html.slice(html.indexOf('const CAND_DECISOES'),html.indexOf('\n}',html.indexOf('<button class="fab" onclick="A.novoFunc()"',html.indexOf('function vFunc()')))+2),ctx);
  vm.runInContext(html.slice(html.indexOf('A.ordenarCadastros='),html.indexOf('A.buscar = v=>')),ctx);
  return {ctx,f,recent,blocked,state};
}
test('tela de candidatos ordena os mais recentes, filtra fila e mantém ficha encerrada consultável',()=>{
  const {ctx,f,blocked}=candidateUI();
  let ui=vm.runInContext('vFunc()',ctx);
  assert.ok(ui.includes('Mais recentes primeiro'));
  assert.ok(ui.indexOf('Ana Exemplo')<ui.indexOf('Zélia Exemplo'));
  assert.ok(ui.indexOf('Zélia Exemplo')<ui.indexOf('Bruno Exemplo'));
  assert.ok(ui.includes('Currículo não aberto'));
  assert.ok(ui.includes('Não contatar'));
  vm.runInContext('A.candFiltro("fila")',ctx);ui=vm.runInContext('vFunc()',ctx);assert.ok(!ui.includes('Bruno Exemplo'));
  vm.runInContext('A.candFiltro("encerrados")',ctx);ui=vm.runInContext('vFunc()',ctx);assert.ok(ui.includes('Bruno Exemplo'));assert.ok(!ui.includes('Ana Exemplo'));
  ctx.person=blocked;
  ui=vm.runInContext('vCandidate(person)',ctx);
  assert.match(ui,/&lt;Vaga anterior>/);assert.match(ui,/&lt;texto>/);
  assert.equal(vm.runInContext('candDuplicate({telefone:"+55 (35) 99999-0101"})[0].id',ctx),f.id);
});
test('interface abre o currículo antes de gravar abertura e mantém revisão manual',async()=>{
  const {ctx,f,state}=candidateUI();
  await ctx.A.candAbrir(f.id);
  assert.equal(state.popup,null);assert.deepEqual(state.preview,{path:'curriculos/FUN0002/cv.pdf',id:f.id});
  assert.equal(state.saved[0].action,'abrir-cv');
  assert.equal(state.saved[0].revisado,undefined);
  await ctx.A.candRevisar(f.id);
  assert.equal(state.saved[1].action,'revisar-cv');assert.equal(state.saved[1].revision,8);
  assert.equal(state.saved[1].revisado,true);
  state.popupBlocked=true;await ctx.A.candAbrir(f.id);assert.equal(state.saved.length,2);
});
test('formulário de contato mantém resultado e data; somente leitura não mostra controles de edição',async()=>{
  const {ctx,f,state}=candidateUI();ctx.A.candContato(f.id);
  assert.ok(state.form.fields.some(x=>x.k==='resultado'&&x.req));
  await state.form.save({data:'2026-12-06',canal:'Telefone',resultado:'Indisponível',ate:'2027-03-01'});
  assert.equal(state.saved[0].ate,'2027-03-01');
  const read=candidateUI({edit:false});read.ctx.person=read.f;
  const ui=vm.runInContext('vCandidate(person)',read.ctx);
  assert.ok(ui.includes('Abrir currículo'));assert.ok(!ui.includes('Registrar contato'));assert.ok(!ui.includes('Marcar como revisado'));
});


function salaryFixtureData(){const p=structuredClone(basePayload);p.cargos=[...Array.from({length:8},(_,n)=>({id:'L'+n,cargo:'Técnico em Eletrônica',nivel:String(n),salario:1800+n*200})),{id:'OLD3B',cargo:'Técnico em Eletrônica',nivel:'3B',salario:2889.63},{id:'OTHER',cargo:'Outro cargo',nivel:'1',salario:999}];p.cargosMeta=[{nome:'Técnico em Eletrônica',cbo:'313215'},{nome:'Outro cargo'}];p.funcionarios.push(...[1,1,2,4,4].map((n,i)=>({id:'SAL'+i,nome:'Pessoa '+i,cargo:'Técnico em Eletrônica',nivel:String(n),empresa:'RH Comércio e Serviços',status:'Ativo',documentos:[],pessoal:{},...(i===0?{salarioIndividual:2500.53}:{})})),{id:'LEGACY',nome:'Pessoa legada',cargo:'Técnico em Eletrônica',nivel:'3B',empresa:'RH Comércio e Serviços',status:'Pediu Demissão',pessoal:{},documentos:[]});return p;}
const salaryBindings=[2,2,3,4,4].map((n,i)=>({id:'SAL'+i,nivel:String(n)}));
async function initializedSalary(options={}){const payload=salaryFixtureData(),f=fixture({admin:true,payload,...options});const body={action:'initialize',operationId:'init-test-0001',revision:7,bindings:salaryBindings};const r=await f.call('/salary-table',{method:'POST',body});assert.equal(r.status,200,JSON.stringify(await r.clone().json()));return {f,initial:payload,result:await r.json(),body};}
test('implanta sete níveis, reaproveita IDs, preserva valores, legado e outros cadastros',async()=>{
 const {f,initial,body}=await initializedSalary();const p=f.state.row.payload,t=p.tabelasSalariais[0];assert.deepEqual(p.cargos.filter(c=>c.tabelaSalarialId).map(c=>c.nivel),['0','1','2','3','4','5','6']);assert.deepEqual(p.cargos.filter(c=>c.tabelaSalarialId).map(c=>c.salario),[1621,1950,2284.28,2621.67,2936.38,3250,3600]);assert.deepEqual(p.cargos.filter(c=>c.tabelaSalarialId).map(c=>c.id),['L0','L1','L2','L3','L4','L5','L6']);
 assert.deepEqual(p.funcionarios.filter(x=>x.id.startsWith('SAL')).map(x=>x.nivel),['2','2','3','4','4']);assert.equal(t.salariosPreservados.SAL0.salario,2500.53);assert.equal(t.salariosPreservados.SAL1.salario,2000);assert.deepEqual(p.funcionarios.find(x=>x.id==='LEGACY'),initial.funcionarios.find(x=>x.id==='LEGACY'));assert.ok(t.versoes[0].legado.niveis.some(x=>x.nivel==='3B'&&x.salario===2889.63));assert.deepEqual(p.cargos.find(c=>c.id==='OTHER'),initial.cargos.find(c=>c.id==='OTHER'));
 assert.equal((await f.call('/salary-table',{method:'POST',body})).status,200);assert.equal(f.state.row.payload.tabelasSalariais[0].versoes.length,1);assert.equal(f.state.writes,1);
});
test('5% e piso 1710 produzem os sete valores esperados e uma única confirmação',async()=>{
 const {f}=await initializedSalary();const body={action:'adjust',operationId:'adjust-test-0001',revision:8,percentual:'5',minimo:'1710',vigencia:new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date())};const results=await Promise.all([f.call('/salary-table',{method:'POST',body}),f.call('/salary-table',{method:'POST',body})]);for(const r of results)assert.equal(r.status,200);const j=await (await f.call('/salary-table')).json();assert.deepEqual(j.levels.map(x=>x.salario),[1710,2047.5,2398.49,2752.75,3083.2,3412.5,3780]);assert.equal(j.table.versoes.length,2);assert.equal(f.state.writes,2);assert.equal(j.table.versoes[1].previa[0].complemento,7.95);assert.equal(j.table.salariosPreservados.SAL0.salario,2500.53);
 assert.equal((await f.call('/salary-table',{method:'POST',body})).status,200);assert.equal(f.state.writes,2);assert.equal((await f.call('/salary-table',{method:'POST',body:{...body,percentual:'10'}})).status,409);
});
test('piso isolado muda somente nível zero; piso inferior não reduz salário',async()=>{
 const {f}=await initializedSalary();const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());const r=await f.call('/salary-table',{method:'POST',body:{action:'adjust',operationId:'minimum-only-01',revision:8,minimo:'1710',vigencia:date}});assert.equal(r.status,200);const j=await r.json();assert.deepEqual(j.levels.map(x=>x.salario),[1710,1950,2284.28,2621.67,2936.38,3250,3600]);assert.equal(j.version.percentual,0);assert.equal((await f.call('/salary-table',{method:'POST',body:{action:'adjust',operationId:'minimum-only-02',revision:9,minimo:'1600',vigencia:date}})).status,400);
});
test('vigência futura preserva tabela atual e grava valores novos no histórico',async()=>{
 const {f}=await initializedSalary();const r=await f.call('/salary-table',{method:'POST',body:{action:'adjust',operationId:'future-test-0001',revision:8,percentual:'5',minimo:'1710',vigencia:'2099-01-01'}});assert.equal(r.status,200);const j=await r.json();assert.equal(j.levels[0].salario,1621);assert.equal(j.version.novos[0].salario,1710);const reload=await (await f.call('/data')).json();assert.equal(reload.data.cargos.find(c=>c.tabelaSalarialId&&c.nivel==='0').salario,1621);
});
test('permissões e revisão protegem valores e histórico contra escrita direta',async()=>{
 const {f}=await initializedSalary(),payload=structuredClone(f.state.row.payload);const employee=fixture({payload});assert.equal((await employee.call('/salary-table')).status,403);assert.equal((await employee.call('/salary-table',{method:'POST',body:{}})).status,403);assert.equal((await (await employee.call()).json()).data.tabelasSalariais,undefined);
 const noSalary=fixture({payload,email:'basic@example.invalid',actions:['rh.visualizar_dados_basicos','rh.editar_funcionarios']});assert.equal((await noSalary.call('/salary-table')).status,403);const basic=await (await noSalary.call()).json();assert.equal(basic.data.tabelasSalariais,undefined);assert.equal(basic.data.funcionarios.find(x=>x.id==='SAL0').salarioIndividual,undefined);
 const incoming=structuredClone(payload);incoming.tabelasSalariais=[];incoming.cargos=[];incoming.cargosMeta=[];assert.equal((await f.call('/data',{method:'PUT',body:{revision:8,data:incoming}})).status,200);assert.deepEqual(f.state.row.payload.tabelasSalariais,payload.tabelasSalariais);assert.deepEqual(f.state.row.payload.cargos,payload.cargos);assert.equal((await f.call('/salary-table',{method:'POST',body:{action:'adjust',operationId:'stale-test-0001',revision:8,percentual:5,vigencia:'2099-01-01'}})).status,409);
});
test('nome alternativo e CBO aproveitam o mesmo cargo sem duplicação',async()=>{
 const payload=salaryFixtureData();payload.cargos.forEach(c=>{if(c.cargo==='Técnico em Eletrônica')c.cargo='Técnico Eletrônico';});payload.cargosMeta[0].nome='Técnico Eletrônico';payload.funcionarios.forEach(f=>{if(f.cargo==='Técnico em Eletrônica')f.cargo='Técnico Eletrônico';});const {f}=await initializedSalary({payload});assert.equal(f.state.row.payload.tabelasSalariais[0].cargo,'Técnico Eletrônico');assert.equal(f.state.row.payload.cargos.filter(c=>c.tabelaSalarialId).length,7);
});
test('cálculo da prévia é puro e sempre parte da tabela vigente',()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8'),start=html.indexOf('function salaryNorm('),end=html.indexOf('function salarioDe(',start),ctx={};vm.createContext(ctx);vm.runInContext(html.slice(start,end),ctx);const levels=[1621,1950,2284.28,2621.67,2936.38,3250,3600].map((salario,nivel)=>({nivel:String(nivel),salario})),original=JSON.stringify(levels);const five=ctx.salaryPreview(levels,'5','1710');ctx.salaryPreview(levels,'10','');assert.equal(JSON.stringify(ctx.salaryPreview(levels,'5','1710')),JSON.stringify(five));assert.equal(JSON.stringify(levels),original);assert.equal(ctx.salaryPreview(levels,'','1710').rows.filter(x=>x.aumento!==0).length,1);assert.throws(()=>ctx.salaryPreview(levels,'-5',''));assert.throws(()=>ctx.salaryPreview(levels,'5','-100'));assert.throws(()=>ctx.salaryPreview(levels,'abc',''));
});


test('CBO identifica nome alternativo e rejeita enquadramento de legado inativo',async()=>{const payload=salaryFixtureData();payload.cargos.forEach(c=>{if(c.cargo==='Técnico em Eletrônica')c.cargo='Técnico de bancada';});payload.cargosMeta[0].nome='Técnico de bancada';payload.funcionarios.forEach(f=>{if(f.cargo==='Técnico em Eletrônica')f.cargo='Técnico de bancada';});const {f}=await initializedSalary({payload});assert.equal(f.state.row.payload.tabelasSalariais[0].cargo,'Técnico de bancada');const bad=fixture({admin:true,payload:salaryFixtureData()});assert.equal((await bad.call('/salary-table',{method:'POST',body:{revision:7,operationId:'legacy-block-test',action:'initialize',bindings:[{id:'LEGACY',nivel:'3'}]}})).status,400);assert.equal(bad.state.writes,0);});

test('edição sem acesso salarial não injeta salário individual em cadastro novo',async()=>{const f=fixture({email:'editor@example.invalid',actions:['rh.editar_funcionarios','rh.visualizar_dados_basicos']});const data=structuredClone(basePayload);data.funcionarios.push({id:'NEW',nome:'Pessoa nova',status:'Ativo',cargo:'Analista',salarioIndividual:8888});assert.equal((await f.call('/data',{method:'PUT',body:{revision:7,data}})).status,200);assert.equal(f.state.row.payload.funcionarios.find(x=>x.id==='NEW').salarioIndividual,undefined);});

test('Biblioteca renova uma vez após 401, confere arquivo e não repete gravações',async()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const code=html.slice(html.indexOf('let rhChannel='),html.indexOf('async function uploadVacationAttachment'))+
   html.slice(html.indexOf('async function libraryFile('),html.indexOf('const libraryBusy='));
 const RH_API='https://files.invalid/functions/v1/rh-api',PORTAL_SESSION={token:'old'};
 const item={id:'abc',arquivo:'biblioteca/abc/doc.pdf',mime:'application/pdf',tamanho:8};
 let attempts=0,refresh=0,wrong=false;
 const sandbox={RH_API,PORTAL_SESSION,URL,FormData,crypto,setTimeout,clearTimeout,channel:{postMessage({requestId}){refresh++;this.onmessage({data:{requestId,token:'new'}})}},
  fetch:async(url,opt)=>{

   attempts++;if(opt.headers.Authorization!=='Bearer new')return new Response('',{status:401});
   return new Response('%PDF-1.4',{headers:{'content-type':'application/octet-stream','X-RH-Type':'application/pdf','X-RH-File':encodeURIComponent(wrong?'biblioteca/outro/a.pdf':item.arquivo)}});
  }};
 vm.runInNewContext(code+'\nrhChannel=channel;',sandbox);
 const result=await sandbox.libraryFile(item,true);
 assert.equal(result.size,8);assert.equal(attempts,2);assert.equal(refresh,1);
 wrong=true;await assert.rejects(sandbox.libraryFile(item,true),/não corresponde/);
 wrong=false;await assert.rejects(sandbox.libraryFile({...item,tamanho:100},true),/não corresponde/);
 PORTAL_SESSION.token='old';const before=attempts;
 await assert.rejects(sandbox.rhApi('/data',{method:'POST',body:'{}'}),/expirou/);
 assert.equal(attempts,before+1);assert.equal(refresh,1);
});

test('perfil da Expedição sem RH não lê documentos, férias ou Biblioteca',async()=>{
 const f=fixture({apps:['expedicao'],email:'logistica@example.invalid'});
 for(const endpoint of ['/data','/library','/library/files?private=1&id=L','/vacation-files?private=1&path=ferias/V1/own.pdf','/staff-files?private=1&path=funcionarios/F1/holerites/own.pdf']){
   assert.equal((await f.call(endpoint)).status,403);
 }
 assert.deepEqual(f.state.reads,[]);
});
test('vínculos trocados ou órfãos são recusados antes de consultar o armazenamento',async()=>{
 const payload=structuredClone(basePayload);
 payload.funcionarios[0].documentos[0].arquivo='supabase:funcionarios/F2/documentos/other.pdf';
 payload.ferias[0].opcoesFuncionario[0].anexos[0].arquivo='ferias/V2/other.pdf';
 payload.bibliotecaRh={documentos:[{id:'A',arquivo:'biblioteca/B/test.pdf'}]};
 const f=fixture({payload}),admin=fixture({admin:true,payload});
 for(const endpoint of ['/staff-files?private=1&path=funcionarios/F2/documentos/other.pdf','/vacation-files?private=1&path=ferias/V2/other.pdf']){
   assert.equal((await f.call(endpoint)).status,403);
 }
 for(const endpoint of ['/library/files?private=1&id=A','/staff-files?private=1&path=funcionarios/F1/holerites/old.pdf']){
   assert.equal((await admin.call(endpoint)).status,403);
 }
 assert.deepEqual([...f.state.reads,...admin.state.reads],[]);
 const clean=fixture({admin:true});
 assert.equal((await clean.call('/data',{method:'PUT',body:{revision:7,data:payload}})).status,403);
 assert.equal(clean.state.writes,0);
});
test('entrega autenticada não devolve links e não permite cache',async()=>{
 const f=fixture();
 for(const url of ['/staff-files?path=funcionarios/F1/holerites/own.pdf','/vacation-files?path=ferias/V1/own.pdf']){
   assert.equal((await f.call(url)).status,409);
   const reply=await f.call(url+'&private=1');
   assert.equal(reply.status,200);
   assert.equal(reply.headers.get('content-type'),'application/octet-stream');
   assert.match(reply.headers.get('cache-control'),/no-store/);
   assert.equal(reply.headers.get('location'),null);
   assert.equal(await reply.text(),'%PDF-1.4');
 }
});

test('Admissão: corte, virada de ano, prazo inclusivo, extenso e permissões',()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const scope={fmtDate:s=>s.slice(0,10).split('-').reverse().join('/'),salaryCanEdit:()=>true,canReadFiles:()=>true,PORTAL_DATA_META:{permissions:{sensitive:false}}};
 vm.runInNewContext(html.slice(html.indexOf('function admDates('),html.indexOf('async function admLib(')),scope);
 assert.equal(scope.admDates('2026-12-05').corte,'janeiro de 2027');
 assert.equal(scope.admDates('2026-12-06').corte,'fevereiro de 2027');
 assert.equal(scope.admDates('2026-12-28').mes,'dezembro de 2026');
 assert.equal(scope.admDates('2028-02-01').fim,'16/03/2028');
 assert.equal(scope.admDates('2027-01-01').final,'31/03/2027');
 assert.throws(()=>scope.admDates('2027-02-29'));
 assert.equal(scope.admWords(2284.28),'dois mil duzentos e oitenta e quatro reais e vinte e oito centavos');
 assert.equal(scope.admAllowed(),false);
});
test('Contrato usa tabela vigente mesmo quando a referência individual difere',()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const scope={salarioDe:()=>1200};
 for(const fn of ['effectiveSalaryVersion','salaryLevels','admRate']){
 const src=html.slice(html.indexOf('function '+fn+'('));
 vm.runInNewContext(src.slice(0,src.indexOf('\nfunction ')),scope);
 }
 const table={cargo:'Teste',empresa:'RH',versoes:['2026-01-01','2027-01-01'].map((vigencia,i)=>({vigencia,novos:[{nivel:'0',salario:1500+i*100}]}))};
 const rate=scope.admRate({tabelasSalariais:[table]},{cargo:'Teste',nivel:0},'2026-12-14','RH');
 assert.equal(rate.amount,1500);assert.equal(rate.diverges,true);
});

test('Atividades do cargo são reutilizadas sem alterar a tabela e benefícios seguem a seleção',async()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const nome='Técnico em Eletrônica',DB={cargosMeta:[{nome}],cargos:[{cargo:nome,nivel:2,salario:2284.28}],funcionarios:[]};
 const context={A:{},DB,electronicsRole:n=>n===nome,electronicsTable:()=>true,saveDB:async()=>true,toast:()=>{},openForm:(title,fields,values,submit)=>({fields,values,submit})};
 vm.runInNewContext(html.slice(html.indexOf('function cargoAtividades('),html.indexOf('function admAllowed('))+html.slice(html.indexOf('A.novoCargo ='),html.indexOf('A.delCargoMeta =')),context);
 const form=context.A.editCargoMeta(encodeURIComponent(nome));
 await form.submit({atividades:'Diagnóstico\nTeste'});
 assert.equal(context.A.editCargoMeta(encodeURIComponent(nome)).values.atividades,'Diagnóstico\nTeste');
 assert.equal(DB.cargos[0].salario,2284.28);
 assert.equal(context.A.novoCargo().fields.some(x=>x.k==='atividades'),true);
 assert.match(context.admExtras({a:'on'}),/alimentação/);
 assert.doesNotMatch(context.admExtras({a:'on'}),/SLA/);
 context.saveDB=async()=>false;
 await form.submit({atividades:'outro'});
 assert.equal(context.cargoAtividades(nome),'Diagnóstico\nTeste');
});

test('Níveis na ficha usam empresa, nível zero e salário da tabela sem alterar o cadastro',()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const scope={};
 vm.runInNewContext(html.slice(html.indexOf('function employeeLevelRows('),html.indexOf('function bindEmployeeLevels(')),scope);
 const rows=[{cargo:'T',nivel:4,empresa:'RH',salario:2936.38},{cargo:'T',nivel:'0',empresa:'RH',salario:1621},{cargo:'T',nivel:4,empresa:'Outra',salario:8000},{cargo:'B',nivel:'I',salario:2300}];
 const options=scope.employeeLevelRows(rows,'T','Livion , RH');
 assert.equal(options.map(x=>x.nivel).join(','),'0,4');
 assert.equal(options[1].salario,2936.38);
 assert.equal(scope.employeeLevelRows(rows,'T','Outra')[1].salario,8000);
 assert.equal(scope.employeeLevelRows(rows,'T','Livion')[1].salario,null);
 assert.equal(scope.employeeLevelRows(rows,'B','RH')[0].salario,2300);
 assert.equal(scope.employeeLevelRows(rows,'T','Outra, RH')[1].ambiguous,true);
});

test('Corte do SLA na virada do ano',()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const scope={fmtDate:s=>s.slice(0,10).split('-').reverse().join('/')};
 vm.runInNewContext(html.slice(html.indexOf('function admDates('),html.indexOf('function admWords(')),scope);
 for(const [dia,mes,prazo] of [['2023-10-02','novembro de 2023','15/12/2023'],['2023-10-05','novembro de 2023','15/12/2023'],['2023-10-06','dezembro de 2023','15/01/2024'],['2026-12-31','fevereiro de 2027','15/03/2027']]){
 const d=scope.admDates(dia);assert.equal(d.corte,mes);assert.equal(d.credito,prazo);
 }
});

test('Auxílio integral até dia 5 e proporcional inclusivo pelo mês real',()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const scope={fmtDate:s=>s.slice(0,10).split('-').reverse().join('/'),money:String};
 vm.runInNewContext(html.slice(html.indexOf('function admDates('),html.indexOf('function admWords(')),scope);
 for(const [iso,cents] of [['2026-12-05',20000],['2026-12-07',16129],['2026-04-06',16667],['2026-12-16',10323],['2026-12-31',645],['2028-02-29',690],['2027-02-28',714]])assert.equal(scope.mealAllowance(iso,20000).cents,cents);
 assert.equal(scope.mealAllowance('2026-12-16',20000).prazoAux,'15/01/2027');
});

test('Regulamento tem emissão própria, integra o pacote e fica fora da prorrogação',()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const selected=html.match(/const selected=\(\)=>\['c','a'.*?;/)[0];
 const choose=vm.runInNewContext('(e)=>{'+selected+'return selected()}');
 const pick=keys=>Array.from(choose(Object.fromEntries([...'casrgp','sig','lgpd','mon','equip'].map(k=>[k,{checked:keys.includes(k)}]))));
 assert.deepEqual(pick(['equip','sig','mon','lgpd']),['sig','lgpd','mon','equip']);
 assert.deepEqual(pick(['mon']),['mon']);
 assert.deepEqual(pick('g'),['g']);
 assert.deepEqual(pick('gcras'),[...'casrg']);
 assert.deepEqual(pick('p'),['p']);
 assert.ok(html.includes('emissao:fmtDate(salaryTodayUI())'));
 assert.ok(html.includes('model.pages[keys[0]][0][0]'));
});
test('QR, menu e endereço antigo levam ao canal oficial da Livion',()=>{
 const url='https://portal.livionsolutions.com.br/canaldedenuncias.html';
 for(const path of ['index.html','canal.html']){
 const html=readFileSync(new URL('./'+path,import.meta.url),'utf8');
 assert.ok(html.includes(url));assert.ok(!html.includes('github.io/rh-livion/canal.html'));
 }
});

test('Termo de guarda sugerido por atividade e disponível para seleção manual',()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const match=vm.runInNewContext('('+html.slice(html.indexOf('function admEquipment('),html.indexOf('async function saveAdmissionDate('))+')');
 for(const role of ['Auxiliar de Logística','Expedição','Almoxarife','Estoquista'])assert.equal(match(false,role),true);
 assert.equal(match(false,'Financeiro'),false);
 assert.equal(match(true,'Técnico em Eletrônica'),true);
});

test('Admissão obrigatória, gravação única, proteção de data existente e recuperação de falha',async()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const fn=html.slice(html.indexOf('async function saveAdmissionDate('),html.indexOf('A.admission=async'));
 const dates=html.slice(html.indexOf('function admDates('),html.indexOf('function mealAllowance('));
 let writes=0,ok=false;
 const f={id:'test',dataAdmissao:null},env={S:{fichaId:f.id},getF:()=>f,admAllowed:()=>true,PORTAL_SESSION:{token:'demo'},saveDB:async()=>{writes++;return ok},fmtDate:x=>x};
 vm.runInNewContext(dates+fn,env);
 for(const bad of ['','2026-02-30'])await assert.rejects(env.saveAdmissionDate(f,bad));
 assert.equal(writes,0);
 await assert.rejects(env.saveAdmissionDate(f,'2026-12-07'));assert.equal(f.dataAdmissao,null);
 ok=true;
 await env.saveAdmissionDate(f,'2026-12-07');await env.saveAdmissionDate(f,'2026-12-07');
 await assert.rejects(env.saveAdmissionDate(f,'2026-12-08'));
 assert.equal(f.dataAdmissao,'2026-12-07');assert.equal(writes,2);
 assert.ok(!html.includes('auxDate'));
 assert.ok(html.includes('mealAllowance(e.date.value,'));
 assert.ok(html.includes('mealAllowance(v.date,'));
});

test('Férias separa decisões pendentes do histórico e permite buscar sem acentos',()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const ctx={feriasPeriodos:r=>r.opcoesFuncionario||[]};
 vm.runInNewContext(html.slice(html.indexOf('function searchKey(v)'),html.indexOf('function vacRange(')),ctx);
 assert.equal(ctx.searchKey(' Júlia '),'julia');
 for(const status of ['Em férias','Concluída','Cancelada','Planejada'])assert.equal(ctx.vacationDecision({status}),false);
 assert.equal(ctx.vacationDecision({status:'Solicitada'}),true);
 assert.equal(ctx.vacationDecision({status:'Aprovada',opcoesFuncionario:[{inicio:'2026-12-01',status:'Pendente'}]}),true);
});
test('A contratação sugere o texto completo de eletrônica e mantém atividades específicas',async()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const nome='Técnico em Eletrônica';
 const expected="Diagnosticar, reparar e realizar manutenção preventiva e corretiva de equipamentos eletrônicos de energia e telecomunicações, como fontes, retificadores, conversores e módulos.\n\nAnalisar circuitos, substituir componentes, realizar soldagem e dessoldagem SMD e PTH, medições elétricas e testes em bancada e sob carga.\n\nRegistrar serviços e materiais utilizados, cumprir procedimentos, padrões de qualidade, prazos e metas de produtividade. Zelar pela organização, conservação das ferramentas, uso de EPIs e normas de segurança.";
 const f={id:'synthetic',nome:'Cadastro de Teste',cargo:nome,empresa:'RH',atividades:''};
 const DB={};
 let markup='',error='';
 const ctx={A:{},DB,S:{fichaId:f.id},getF:()=>f,admAllowed:()=>true,
  electronicsRole:n=>n===nome,electronicsEmployee:(_db,employee)=>employee.cargo===nome,
  rhApi:async()=>({library:{admissaoV1:{empresa:'RH',pages:{}}}}),
  esc:v=>String(v??''),toast:e=>{error=e},
  document:{getElementById:()=>null,createElement:()=>({set innerHTML(v){markup=v}}),body:{appendChild(){throw Error('stop after rendering')}}}};
 vm.runInNewContext(html.slice(html.indexOf('const admPrintEdition='),html.indexOf('function admAllowed('))+
  html.slice(html.indexOf('A.admission=async'),html.indexOf('A.salaryReload=',html.indexOf('A.admission=async'))),ctx);
 const readField=async()=>{
  await ctx.A.admission();
  assert.equal(error,'stop after rendering');
  return markup.match(/<textarea id="adm-atividades"[^>]*>([\s\S]*?)<\/textarea>/)?.[1];
 };
 assert.equal(await readField(),expected);
 assert.match(markup,/Atividades principais · sugestão para revisar/);
 assert.match(markup,/Impressão · Layout 03/);
 assert.ok(expected.length<=550);
 DB.atividadesCargos=[{cargo:nome,texto:'Texto cadastrado para o cargo'}];
 assert.equal(await readField(),'Texto cadastrado para o cargo');
 assert.doesNotMatch(markup,/Atividades principais · sugestão para revisar/);
 f.cargo='Expedição';f.atividades='Atividades registradas na ficha';
 assert.equal(await readField(),f.atividades);
});

test('PDF de admissão mantém os parágrafos visíveis e corrige a pontuação de apresentação',async()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const module=await import('./jspdf.4.2.1.min.js');
 const JS=module.default?.jsPDF??module.jsPDF;
 const ctx={};
 vm.runInNewContext(html.slice(html.indexOf('function contractTitle('),html.indexOf('function cargoAtividades(')),ctx);
 assert.equal(ctx.admPrintText('1 Identificação',true),'1. Identificação');
 assert.equal(ctx.admPrintText('1. Identificação',true),'1. Identificação');
 assert.equal(ctx.admPrintText('1 dia de prazo'),'1 dia de prazo');
 assert.equal(ctx.admPrintText('Endereço\r\nCEP:12345-678'),'Endereço\nCEP: 12345-678');
 const rows=[];
 function PDF(opts){
  const instance=new JS(opts), draw=instance.text;
  instance.addImage=()=>instance;
  instance.text=(value,x,y,options)=>{rows.push({value,x,y,size:instance.getFontSize()});return draw.call(instance,value,x,y,options)};
  return instance;
 }
 const model={empresa:'Empresa Teste',cnpj:'00.000.000/0000-00',local:'Cidade Teste',v:'Teste',
  pages:{c:[['Contrato',{h:'1 Identificação'},'Endereço: Rua de Teste\nCEP:12345-678','Admissão: 16/12/2026 • Técnico em Eletrônica\nLocal de trabalho: Rua de Teste, 68, CEP 12345-678\nAtividades principais: {atividades}','{extenso}\nTermos anexos, conforme o contrato.',{sign:true}]]}};
 const pdf=ctx.admPDF(PDF,model,{id:'TESTE',tipo:'exp',extenso:'dois mil reais',
  atividades:'Primeiro parágrafo.\n\nSegundo parágrafo.\n\nTerceiro parágrafo.'},['c']);
 const para=['Primeiro parágrafo.','Segundo parágrafo.','Terceiro parágrafo.'].map(str=>rows.find(r=>r.value===str));
 assert.ok(para.every(r=>r?.size===10));
 assert.ok(para[1].y-para[0].y>19&&para[2].y-para[1].y>19);
 assert.ok(rows.some(r=>r.value==='1. Identificação'));
 const label=rows.find(r=>r.value==='Local de trabalho:');
 const address=rows.find(r=>r.value==='Rua de Teste, 68, CEP 12345-678.');
 assert.ok(label&&address&&address.y-label.y>=13&&address.x>label.x);
 assert.ok(rows.some(r=>r.value==='Layout 03  |  1 / 1'));
 assert.ok(rows.some(r=>r.value==='dois mil reais.'));
 assert.equal(pdf.getNumberOfPages(),1);
 assert.ok(pdf.output('arraybuffer').byteLength>0);
});

test('Aviso de entrega aparece em cada página dos documentos de contratação',async()=>{
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const module=await import('./jspdf.4.2.1.min.js');
 const JS=module.default?.jsPDF??module.jsPDF;
 const ctx={};
 vm.runInNewContext(html.slice(html.indexOf('function contractTitle('),html.indexOf('function cargoAtividades(')),ctx);
 const keys=['c','a','s','r','g','sig','lgpd','mon','equip','p'];
 const pages=Object.fromEntries(keys.map(k=>[k,Array.from({length:k==='g'?3:k==='c'||k==='r'?2:1},()=>['Título de teste','Texto do documento.'])]));
 pages.interno=[['Controle interno fictício','Sem instrução de entrega.']];
 const labels=[];
 function PDF(opts){
  const pdf=new JS(opts),draw=pdf.text;
  pdf.addImage=()=>pdf;
  pdf.text=(v,x,y,o)=>{if(v==='Entregar uma via ao funcionário')labels.push({page:pdf.getNumberOfPages(),x,y,size:pdf.getFontSize(),align:o.align});return draw.call(pdf,v,x,y,o)};
  return pdf;
 }
 const model={pages,empresa:'Empresa Teste',cnpj:'00.000.000/0000-00',v:'Teste',regulamento:{version:'Teste'}};
 const pdf=ctx.admPDF(PDF,model,{id:'TESTE',tipo:'exp'},[...keys,'interno']);
 assert.equal(pdf.getNumberOfPages(),15);
 assert.deepEqual(labels.map(x=>x.page),Array.from({length:14},(_,i)=>i+1));
 assert.ok(labels.every(l=>l.y>43&&l.y<72&&l.align==='right'&&l.size===8));
});

test('download privado repete o mesmo blob e encerra o aviso anterior',()=>{
  const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
  const code=html.slice(html.indexOf('function downloadLink('),html.indexOf('async function libraryFile('));
  const downloads=[],timers=new Map(),revoked=[];
  let notice;
  const document={
    createElement:()=>({style:{},dataset:{},setAttribute(){},
      append(...children){this.children=children;},
      remove(){notice=null;},
      click(){downloads.push([this.href,this.download]);}
    }),
    querySelector:()=>notice,
    body:{appendChild(el){notice=el;}}
  };
  const env={document,URL:{revokeObjectURL:u=>revoked.push(u)},setTimeout:(fn,ms)=>{timers.set(fn,ms);return fn},clearTimeout:fn=>timers.delete(fn)};
  vm.runInNewContext(code,env);
  env.saveLibraryFile('blob:primeiro','arquivo.pdf');
  notice.children[1].click();
  assert.deepEqual(downloads,[['blob:primeiro','arquivo.pdf'],['blob:primeiro','arquivo.pdf']]);
  env.saveLibraryFile('blob:outro','outro.pdf');
  assert.equal(notice.children[1].href,'blob:outro');
  notice.children[2].onclick();
  assert.equal(notice,null);
  for(const [fn,ms] of timers)if(ms===60000)fn();
  assert.deepEqual(revoked,['blob:primeiro','blob:outro']);
});

function teamMapTest(){
  const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
  const ctx={DB:{funcionarios:[{status:'Ativo',cargo:'A'},{status:'Ativo',cargo:'B'},{status:'Candidato'}]}};
  vm.runInNewContext(html.slice(html.indexOf('const mapFilters='),html.indexOf('async function initMapa()'))+'\nthis.filters=mapFilters',ctx);
  return ctx;
}
test('Mapa não herda filtros da lista e inclui todos os status',()=>{
  const c=teamMapTest();
  assert.equal(c.mapTeam().length,2);
  c.filters.status='Todos';assert.equal(c.mapTeam().length,3);
  c.filters.cargo='B';assert.equal(c.mapTeam().length,1);
  c.filters.project='p';assert.equal(c.mapTeam().length,0);
});
test('Mapa mantém todas as pessoas ao agrupar e separar pontos',()=>{
  const c=teamMapTest(),items=[0,0,10,100].map(g=>({g}));
  const groups=zoom=>c.mapGroups(items,{latLngToLayerPoint:g=>({g,distanceTo:p=>Math.abs(p.g-g)*zoom})});
  assert.equal(groups(1)[0].length,3);
  assert.equal(groups(8)[0].length,2);
  assert.equal(new Set(groups(8).flat()).size,4);
});
test('Mapa separa logradouro de número, complemento e CEP e recusa pontos fora do Brasil',()=>{
  const c=teamMapTest();
  const rows=c.teamQueries('Rua Modelo, 42 - Centro, Curitiba - PR, 80000-000');
  assert.equal(rows[0][0],'Rua Modelo, Curitiba, PR, Brasil');
  assert.equal(rows[1][0],'Curitiba, PR, Brasil');
  assert.equal(c.teamQueries('').length,0);
  assert.equal(c.mapPoint([0,0]),false);
  assert.equal(c.mapPoint([-23,-46]),true);
});

test('Mapa usa o número do imóvel no município coberto e diferencia a posição aproximada',()=>{
  const c=teamMapTest();
  const roads={'RUA MODELO':{10:[-2225000,-4570000],20:[-2225600,-4570300]}};
  const match=a=>c.localPosition(roads,c.localRoad(a));
  const a=match('R. Modelo, 10 - Centro, Santa Rita do Sapucaí - MG, 37540-000, Brasil');
  const b=match('Rua Modelo, 20A - Centro - Santa Rita do Sapucai - MG - CEP:37540-000');
  assert.notDeepEqual(a.g,b.g);
  assert.equal(b.label,'Rua e número · IBGE 2022');
  assert.equal(match('Rua Modelo, 99, Santa Rita do Sapucaí - MG').label,'Rua aproximada');
  assert.equal(match('Rua Modelo, 10, Outra Cidade - MG'),null);
  assert.equal(match('Rua Ausente, 20, Santa Rita do Sapucaí - MG'),null);
});

test('Endereço mantém apartamento e número separados e não leva referência ao contrato',()=>{
 const c=teamMapTest();
 const index=c.cityIndex(JSON.parse(readFileSync(new URL('./municipios-cnefe-2022.json',import.meta.url),'utf8')));
 assert.match(index.get('RECIFE PE'),/2611606_RECIFE/);
 assert.match(index.get('SAO PAULO SP'),/3550308_/);
 assert.match(index.get('BRASILIA DF'),/5300108_/);
 const r=c.parseResidence('R. Exemplo, 12B, apto 4 - Centro, Recife - PE, 50000-000',index);
 assert.equal(r.numero,'12B');assert.equal(r.complemento,'apto 4');assert.equal(r.uf,'PE');assert.equal(r.bairro,'Centro');
 r.referencia='portão';assert.equal(c.fullResidence(r),'R. Exemplo, 12B, apto 4 - Centro, Recife - PE, 50000-000');
 assert.equal(c.cepText('01.001-000'),'01001-000');
});
test('O IBGE distingue estimativa, número e divergência de CEP',()=>{
 const c={self:{}};
 vm.runInNewContext(readFileSync(new URL('./rh-localizar.js',import.meta.url),'utf8'),c);
 const rows=[10,20].map(n=>({n,g:[-8,-35+n/100000],area:'CENTRO',cep:'12345000',quality:'1'}));
 assert.match(c.resolveStreet(rows,{number:10,cep:'11111111'}).label,/conferir CEP/);
 assert.match(c.resolveStreet(rows,{number:16}).label,/estimativa/);
 assert.equal(c.resolveStreet(rows,{number:15}).label,'Rua aproximada');
 assert.equal(c.resolveStreet([...rows,{...rows[0],g:[-10,-35]}],{number:10}),null);
 assert.equal(c.streetKey('R. São José'),'RUA SAO JOSE');
});
