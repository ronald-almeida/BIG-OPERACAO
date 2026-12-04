import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
function ui(){
 const root={addEventListener(){},querySelector(){return null},querySelectorAll(){return []}};
 const context={document:{getElementById:()=>root,addEventListener(){},hidden:false},setInterval(){},setTimeout(){},structuredClone,console};
 vm.createContext(context);
 const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8').replace('\ninitialize();','\nglobalThis.ui={accept,farmSites,farmDetail,farmById,farmCanEdit,refresh,mailMessageView,selectMail:()=>{page="farm";farmUI.tab="emails";mailUI.message={id:"test"};},view:()=>state.farm,events:()=>state.events,mutated:()=>changeEpoch++,select:id=>farmUI.view=id,setPage:p=>page=p};');
 vm.runInContext(source,context);return {app:context.ui,context,root};
}
const response=(farm,id='alice')=>({user:{id,role:'employee',name:id},csrf:'test',now:Date.now(),state:{people:[{id,name:id}],bms:[],events:[],sessions:{},farm}});
const farm=()=>({available:true,writable:true,fetchedAt:Date.now(),domains:[{id:'d',hostname:'example.com',active:true}],history:[],sites:['alice','bob'].map(owner=>({id:owner,owner,ownerName:owner,company:'Empresa '+owner,data:{cnpj:'123'},domain_id:'d',subdomain:owner,theme:'id01',status:'draft',version:1}))});
test('employee sees all sites and can inspect a colleague site without mutation controls',()=>{
 const {app}=ui();app.accept(response(farm()));
 assert(app.farmSites().includes('Empresa alice'));assert(app.farmSites().includes('Empresa bob'));
 app.select('bob');const detail=app.farmDetail();assert(detail.includes('Somente consulta'));assert(!detail.includes('farm-delete:bob'));assert(!detail.includes('farm-edit:bob'));assert(app.farmCanEdit(app.farmById('alice')));
});
test('temporary outage preserves last good list, marks it stale and blocks writes; account change clears it',()=>{
 const {app}=ui();app.accept(response(farm()));
 app.accept(response({available:false,sites:[],domains:[],history:[],error:'Limite diário',errorCode:'FARM_D1_READ_LIMIT'}));
 assert.equal(app.view().sites.length,2);assert.equal(app.view().stale,true);assert.equal(app.view().writable,false);assert.equal(app.farmCanEdit(app.farmById('alice')),false);
 app.accept(response({notRequested:true,available:false,sites:[],domains:[],history:[]}));assert.equal(app.view().sites.length,2);
 app.accept(response({notRequested:true,available:false,sites:[],domains:[],history:[]},'other'));assert.equal(app.view().sites.length,0);
});
test('background refresh outside Farm checks its revision and overlapping requests coalesce',async()=>{
 const {app,context}=ui();app.accept(response({...farm(),revision:42}));let requests=[];
 context.fetch=async url=>{requests.push(url);return {ok:true,json:async()=>response({available:false,notRequested:true,sites:[],domains:[],history:[]})};};
 await Promise.all([app.refresh(),app.refresh()]);assert.deepEqual(requests,['/api/state?farmRevision=42']);
 app.setPage('farm');await app.refresh(true);assert.equal(requests.at(-1),'/api/state');
});

test('omitted or unchanged Farm preserves delivery events, sites and recovers from stale state',()=>{
 const {app}=ui(),initial=response({...farm(),revision:3});initial.state.events=[{id:'FARM-1',at:3},{id:'EVT-1',at:1}];app.accept(initial);
 app.accept(response({notRequested:true,available:false}));assert.equal(app.events()[0].id,'FARM-1');
 app.accept(response({available:false,error:'Falha temporária'}));assert.equal(app.view().stale,true);
 app.accept(response({unchanged:true,available:true,writable:true,stale:false,revision:3,fetchedAt:Date.now(),sites:[],domains:[],history:[]}));
 assert.equal(app.events()[0].id,'FARM-1');assert.equal(app.view().sites.length,2);assert.equal(app.view().stale,false);assert.equal(app.view().error,undefined);
 app.accept(response(farm(),'other'));assert.equal(app.events().length,0);
});

test('a slow refresh cannot overwrite a newer mutation response',async()=>{
 const {app,context}=ui();app.accept(response({...farm(),revision:1}));let resolve;
 context.fetch=()=>new Promise(r=>resolve=r);
 const pending=app.refresh();app.mutated();app.accept(response({...farm(),revision:2}));
 resolve({ok:true,json:async()=>response({...farm(),revision:1})});await pending;
 assert.equal(app.view().revision,2);
});

test('reading mail uses an isolated frame and background refresh preserves the reader and scroll position',async()=>{
 const {app,context,root}=ui();app.accept(response(farm()));app.selectMail();
 const rich=app.mailMessageView({id:'a'.repeat(64),subject:'<img onerror=bad()>',sender:'sender@example.com',received:Date.now(),hasHtml:true,body:'<script>bad()</script>',attachments:[]},{address:'contato@example.com'});
 assert.match(rich,/sandbox="allow-popups allow-popups-to-escape-sandbox"/);assert(!rich.includes('allow-same-origin'));assert(!rich.includes('srcdoc='));assert(!rich.includes('<img onerror'));assert(!rich.includes('<script>'));assert.match(rich,/api\/mail-content\?id=/);
 root.innerHTML=rich;context.fetch=async()=>({ok:true,json:async()=>response(farm())});
 await app.refresh(true);assert.equal(root.innerHTML,rich);
 const plain=app.mailMessageView({id:'old',subject:'Legado',sender:'sender@example.com',received:Date.now(),hasHtml:false,body:'<b>literal</b>',attachments:[]},{address:'contato@example.com'});
 assert(!plain.includes('<iframe'));assert.match(plain,/&lt;b&gt;literal&lt;\/b&gt;/);
});
