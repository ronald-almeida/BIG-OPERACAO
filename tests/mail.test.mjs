import test from 'node:test';
import assert from 'node:assert/strict';
import { database as sqliteDatabase } from './d1.mjs';
import { mutate,loadState } from '../src/store.mjs';
import { createMailbox,provisionMailbox,receiveMail,inbox,readMessage,mailAddress } from '../src/mail.mjs';
import receiver,{plainMail} from '../src/mail-worker.mjs';
import worker from '../src/worker.mjs';
import { digest } from '../src/security.mjs';
import { sanitizeMail } from '../src/mail-content.mjs';
import { richEmail, testImage } from './mail-fixture.mjs';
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

async function session(env, person) {
 const raw=(person.id===alice.id?'a':'b').repeat(43);
 await mutate(env.DB,'test',crypto.randomUUID(),'session',s=>{s.people.find(p=>p.id===person.id).credentialVersion='test-version';});
 await env.DB.prepare('INSERT INTO auth_sessions(token_hash,user_id,credential_version,expires,csrf) VALUES(?,?,?,?,?)').bind(digest(raw),person.id,'test-version',Date.now()+60000,'csrf-test').run();
 return '__Host-big-session='+raw;
}

test('multipart email travels from receiver through storage to isolated HTML with the complete code, CID images and attachments',async t=>{
 const env=await fixture(),box=await createMailbox(env,alice,domain),cookie=await session(env,alice),bobCookie=await session(env,bob);
 const raw=richEmail({padding:'<p>'+('Conteúdo completo. '.repeat(6500))+'</p>',extraHtml:'<script>parent.document.body.textContent="hacked"</script><form action="/api/command"><input name="x"></form>'});
 t.mock.method(globalThis,'fetch',async(url,options)=>worker.fetch(new Request(url,options),env));
 const message=()=>({from:'sender@example.net',to:'contato@example.com',rawSize:Buffer.byteLength(raw),raw:new Response(raw).body,setReject(reason){assert.fail(reason);}});
 await receiver.email(message(),env);await receiver.email(message(),env);
 const list=await inbox(env,alice,box.id);assert.equal(list.messages.length,1);
 const id=list.messages[0].id;
 const read=await worker.fetch(new Request(env.APP_ORIGIN+'/api/mail-message',{method:'POST',headers:{Cookie:cookie,Origin:env.APP_ORIGIN,'Content-Type':'application/json','x-csrf-token':'csrf-test'},body:JSON.stringify({id})}),env);
 assert.equal(read.status,200);const detail=(await read.json()).message;
 assert.equal(detail.hasHtml,true);assert.equal(detail.sender_name,'Empresa de exemplo');assert.match(detail.body,/246810/);assert(detail.body.length>100000);assert(!detail.body.includes('checkpoint'));assert(!('html' in detail));assert(detail.attachments.every(a=>!('content' in a)));
 const get=(path,auth=cookie)=>worker.fetch(new Request(env.APP_ORIGIN+path,{headers:{Cookie:auth}}),env);
 const response=await get('/api/mail-content?id='+id),html=await response.text();
 assert.equal(response.status,200);assert.match(html,/<strong>Código de confirmação<\/strong>/);assert.match(html,/246810/);assert.match(html,/data:image\/png;base64,/);assert(!html.includes('cid:logo'));assert(!html.includes('<script'));assert(!html.includes('<form'));assert.match(html,/font-size:26px/);assert.match(html,/target="_blank" rel="noopener noreferrer"/);
 const csp=response.headers.get('content-security-policy');assert.match(csp,/default-src 'none'/);assert.match(csp,/sandbox allow-popups allow-popups-to-escape-sandbox/);assert(!csp.includes('allow-scripts'));assert(!csp.includes('allow-same-origin'));assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(response.headers.get('x-frame-options'),'SAMEORIGIN');
 const file=detail.attachments.find(a=>a.filename==='instrucoes.txt');assert.equal(file.inline,false);
 const download=await get('/api/mail-attachment?id='+id+'&index='+file.index);
 assert.equal(download.status,200);assert.match(download.headers.get('content-disposition'),/^attachment;/);assert.equal(download.headers.get('content-type'),'application/octet-stream');assert.equal(await download.text(),'Arquivo de teste.');
 for(const path of ['/api/mail-content?id='+id,'/api/mail-attachment?id='+id+'&index=0']){assert.equal((await get(path,'')).status,401);assert.equal((await get(path,bobCookie)).status,403);}
 await mutate(env.DB,'test',crypto.randomUUID(),'disable',s=>{s.people.find(p=>p.id===alice.id).accessEnabled=false;});
 assert.equal((await get('/api/mail-content?id='+id)).status,401);
});

test('email HTML drops executable and local-resource content while preserving safe formatting',()=>{
 const dirty='<base href="https://evil.example"><meta http-equiv="refresh" content="0;url=https://evil.example"><script>alert(1)</script><style>@import url(https://evil.example)</style><iframe src="/api/state"></iframe><object data="x"></object><svg onload="alert(1)"><text>bad</text></svg><math><mi>bad</mi></math><form action="/api/command"><input></form><a href="java&#x73;cript:alert(1)" onclick="bad()">Link</a><a href="/api/state">Local</a><img src="/api/command" onerror="bad()"><img src="data:image/svg+xml;base64,PHN2Zz4="><img src="cid:logo"><img src="https://images.example/logo.png"><p style="color:#123456;background-image:url(https://evil.example);position:fixed;font-size:18px">Texto <b>em negrito</b></p>';
 const clean=sanitizeMail(dirty,[{mimeType:'image/png',contentId:'<logo>',content:testImage}]);
 assert(!/<(script|style|iframe|object|svg|math|form|input|base|meta)\b/i.test(clean));assert(!/onload|onerror|onclick|javascript|background-image|position:|\/api\//i.test(clean));assert(!clean.includes('image/svg'));assert.match(clean,/data:image\/png;base64,/);assert.match(clean,/https:\/\/images.example\/logo.png/);assert.match(clean,/color:#123456;font-size:18px/);assert.match(clean,/<b>em negrito<\/b>/);
});

test('old plain-text mail stays readable and payload limits remain specific to mail delivery',async()=>{
 const env=await fixture(),box=await createMailbox(env,alice,domain);
 await env.DB.prepare('INSERT INTO mail_messages(id,mailbox_id,sender,subject,body,received) VALUES(?,?,?,?,?,?)').bind('old',box.id,'sender@example.net','Legado','Texto anterior <b>literal</b>',Date.now()).run();
 const old=await readMessage(env,alice,'old');assert.equal(old.hasHtml,false);assert.deepEqual(old.attachments,[]);assert.match(old.body,/<b>literal<\/b>/);
 await assert.rejects(receiveMail(env,{to:'contato@example.com',from:'sender@example.net',deliveryId:'f'.repeat(64),subject:'Oversize',text:'x'.repeat(2*1024*1024+1)}),e=>e.status===400);
 const large=await worker.fetch(new Request(env.APP_ORIGIN+'/api/login',{method:'POST',headers:{Origin:env.APP_ORIGIN,'Content-Type':'application/json'},body:JSON.stringify({username:'a',password:'x'.repeat(100001)})}),env);assert.equal(large.status,413);
});
