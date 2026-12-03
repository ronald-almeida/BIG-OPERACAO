import test from 'node:test';
import assert from 'node:assert/strict';
import { database as sqliteDatabase } from './d1.mjs';
import { mutate,loadState } from '../src/store.mjs';
import { createMailbox,provisionMailbox,receiveMail,inbox,readMessage,mailAddress } from '../src/mail.mjs';
import receiver,{plainMail} from '../src/mail-worker.mjs';
import worker from '../src/worker.mjs';
const database=process.env.TEST_DATABASE==='postgres'?(await import('./postgres-fixture.mjs')).database:sqliteDatabase;
const admin={id:'ADMIN',role:'admin',name:'Admin'},alice={id:'EMP-A',role:'employee',name:'Alice'},bob={id:'EMP-B',role:'employee',name:'Bob'};
const domain={id:'FDM-A',hostname:'example.com',active:true,owner:alice.id};
async function fixture(){const env={DB:await database(),APP_ORIGIN:'https://panel.example',EMAIL_WEBHOOK_SECRET:'mail-test-secret-'.repeat(3)};await mutate(env.DB,'test',crypto.randomUUID(),'seed',s=>{s.admin={id:'ADMIN',accessEnabled:true};s.people=[{...alice,accessEnabled:true},{...bob,accessEnabled:true}];s.farm.domains=[domain];});return env;}
test('mailbox pending configuration, persisted names, permissions and retry deduplication',async()=>{
 const env=await fixture(),first=await createMailbox(env,alice,domain,'contato'),again=await createMailbox(env,alice,domain,'contato');
 assert.equal(first.status,'pending');assert.equal(first.id,again.id);assert.equal((await loadState(env.DB)).state.mailboxes.length,1);
 await assert.rejects(createMailbox(env,bob,domain,'contato'),e=>e.status===403);
 const mail={to:'CONTATO@example.com',from:'sender@example.net',deliveryId:'a'.repeat(64),subject:'Confirmação',text:'Código 123456'};
 await receiveMail(env,mail);await receiveMail(env,mail);
 const box=await inbox(env,alice,first.id);assert.equal(box.messages.length,1);assert.equal(box.messages[0].subject,'Confirmação');
 assert.equal((await readMessage(env,admin,box.messages[0].id)).body,'Código 123456');
 await assert.rejects(inbox(env,bob,first.id),e=>e.status===403);
 await assert.rejects(readMessage(env,bob,box.messages[0].id),e=>e.status===403);
 await assert.rejects(receiveMail(env,{...mail,to:'unknown@example.com'}),e=>e.status===404);
 assert.throws(()=>mailAddress('../admin','example.com'));assert.throws(()=>mailAddress('a..b','example.com'));
 await assert.rejects(createMailbox({...env,VERCEL_ENV:'preview'},admin,domain),e=>e.status===409);
});
test('inbox pagination keeps messages sharing the same timestamp',async()=>{
 const env=await fixture(),box=await createMailbox(env,alice,domain);
 for(let n=0;n<55;n++)await env.DB.prepare('INSERT INTO mail_messages(id,mailbox_id,sender,subject,body,received) VALUES(?,?,?,?,?,?)').bind(n.toString(16).padStart(64,'0'),box.id,'test@example.com','Email '+n,'text',Date.now()-100000).run();
 await env.DB.prepare('UPDATE mail_messages SET received=?').bind(1796000000000).run();
 const first=await inbox(env,alice,box.id),second=await inbox(env,alice,box.id,first.nextBefore);
 assert.equal(first.messages.length,50);assert.equal(second.messages.length,5);assert.equal(new Set([...first.messages,...second.messages].map(m=>m.id)).size,55);
});
test('Cloudflare routing uses exact addresses, preserves conflicts and reuses existing rules',async t=>{
 const env={CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),CLOUDFLARE_API_TOKEN:'test-only',EMAIL_WORKER_NAME:'big-operacao-mail',EMAIL_WEBHOOK_SECRET:'s'.repeat(40)};
 let mx=[],rules=[],created=0,enabled=true;
 t.mock.method(globalThis,'fetch',async(url,options={})=>{
  const u=new URL(url);let result;
  if(u.pathname.endsWith('/zones'))result=[{id:'zone',name:'example.com',status:'active',account:{id:env.CLOUDFLARE_ACCOUNT_ID}}];
  else if(u.pathname.endsWith('/dns_records'))result=u.searchParams.get('type')==='MX'?mx:[];
  else if(u.pathname.endsWith('/email/routing'))result={enabled};
  else if(u.pathname.endsWith('/email/routing/dns')){enabled=true;result={enabled};}
  else if(u.pathname.endsWith('/email/routing/rules')&&options.method==='POST'){created++;const rule=JSON.parse(options.body);assert.equal(rule.matchers[0].value,'contato@example.com');assert.equal(rule.actions[0].type,'worker');result={...rule,id:'rule'};rules.push(result);}
  else if(u.pathname.endsWith('/email/routing/rules'))result=rules;
  else throw Error('Unexpected URL '+url);
  return Response.json({success:true,result});
 });
 enabled=false;assert.equal((await provisionMailbox(env,'contato@example.com')).ruleId,'rule');
 await provisionMailbox(env,'contato@example.com');assert.equal(created,1);
 mx=[{content:'mx.another-provider.com'}];await assert.rejects(provisionMailbox(env,'contato@example.com'),/outro serviço/);assert.equal(created,1);
 mx=[];rules[0].actions=[{type:'forward',value:['existing@example.net']}];await assert.rejects(provisionMailbox(env,'contato@example.com'),/outro destino/);assert.equal(created,1);
});
test('mail webhook rejects forged requests and accepts only the server credential',async()=>{
 const env=await fixture();await createMailbox(env,admin,domain);
 const body={to:'contato@example.com',from:'sender@example.net',deliveryId:'b'.repeat(64),subject:'Hello',text:'Safe text'};
 const call=authorization=>worker.fetch(new Request(env.APP_ORIGIN+'/api/mail-receive',{method:'POST',headers:{'Content-Type':'application/json',Authorization:authorization},body:JSON.stringify(body)}),env);
 assert.equal((await call('Bearer wrong')).status,401);assert.equal((await call('Bearer '+env.EMAIL_WEBHOOK_SECRET)).status,200);
});
test('email worker decodes MIME, strips executable markup and propagates temporary failures',async t=>{
 const env={APP_ORIGIN:'https://panel.example',EMAIL_WEBHOOK_SECRET:'s'.repeat(40)},sent=[];
 t.mock.method(globalThis,'fetch',async(_url,options)=>{sent.push(JSON.parse(options.body));return Response.json({ok:true});});
 const raw='From: sender@example.net\r\nTo: contato@example.com\r\nSubject: =?UTF-8?B?Q29uZmlybWHDp8Ojbw==?=\r\nMessage-ID: <unique@example.net>\r\nDate: Thu, 03 Dec 2026 12:00:00 +0000\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n<p>Seu código: <b>123456</b></p><script>alert(1)</script>';
 const msg=(headers='')=>({from:'sender@example.net',to:'contato@example.com',rawSize:raw.length,raw:new Response(headers+raw).body,setReject(){throw Error('Unexpected rejection');}});
 await receiver.email(msg(),env);await receiver.email(msg('Received: transit changed\r\n'),env);
 assert.equal(sent[0].deliveryId,sent[1].deliveryId);assert(sent[0].text.includes('123456'));assert(!sent[0].text.includes('alert(1)'));assert.equal(sent[0].subject,'Confirmação');
 globalThis.fetch=async()=>new Response('unavailable',{status:503});await assert.rejects(receiver.email(msg(),env),/temporarily/);
 assert.equal(plainMail('<p>A &amp; B</p>'),'A & B');
});
