import { assert, digest } from './security.mjs';
import { actorCheck, ownerCheck, event, id } from './domain.mjs';
import { loadState, mutate } from './store.mjs';
import { connected } from './farm.mjs';
import { farmCF, farmZone } from './farm/cloudflare.mjs';
import { MAIL_BODY_LIMIT, MAIL_PART_LIMIT } from './mail-content.mjs';

export const mailConfigured = env => connected(env) && /^[a-z0-9-]{1,63}$/.test(env.EMAIL_WORKER_NAME || '') && env.EMAIL_WEBHOOK_SECRET?.length >= 32;
export function mailAddress(local, hostname) {
  local = String(local || '').trim().toLowerCase();
  assert(/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(local) && !local.includes('..'), 'Informe um nome de e-mail válido, sem @.');
  assert(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname), 'Domínio inválido.');
  const address = local + '@' + hostname;
  assert(address.length <= 90, 'O endereço de e-mail deve ter até 90 caracteres.');
  return address;
}

// Check conflicts before enabling routing; never replace another provider or rule.
export async function provisionMailbox(env, address, fetchCF = farmCF) {
  assert(mailConfigured(env), 'A ativação de e-mail precisa ser concluída nas configurações do servidor.', 503);
  const hostname = address.split('@')[1], zone = await farmZone(env, hostname);
  assert(zone.status === 'active', 'Aguardando a ativação do domínio na Cloudflare.', 409);
  const base = '/zones/' + zone.id;
  const mx = await fetchCF(env, base + '/dns_records?' + new URLSearchParams({ type: 'MX', name: hostname, per_page: '100' }));
  assert(mx.every(r => /(^|\.)mx\.cloudflare\.net\.?$/i.test(r.content)), 'Este domínio usa outro serviço de e-mail. O recebimento existente foi preservado.', 409);
  const settings = await fetchCF(env, base + '/email/routing');
  if (!settings.enabled) {
    const txt = await fetchCF(env, base + '/dns_records?' + new URLSearchParams({ type: 'TXT', name: hostname, per_page: '100' }));
    assert(!txt.some(r => String(r.content).replace(/^"|"$/g, '').startsWith('v=spf1') && !r.content.includes('include:_spf.mx.cloudflare.net')), 'O domínio possui uma política de e-mail existente. Revise o SPF na Cloudflare antes de ativar.', 409);
    await fetchCF(env, base + '/email/routing/dns', 'POST');
  }
  let existing;
  for (let page = 1; page <= 100; page++) {
    const rules = await fetchCF(env, base + '/email/routing/rules?' + new URLSearchParams({ page: String(page), per_page: '50' }));
    existing = rules.find(r => r.matchers?.some(m => m.type === 'literal' && m.field === 'to' && m.value?.toLowerCase() === address));
    if (existing || rules.length < 50) break;
    assert(page < 100, 'Não foi possível verificar todas as regras de e-mail.', 503);
  }
  const name = 'Big Operação · ' + address;
  if (existing) {
    assert(existing.name === name && existing.actions?.length === 1 && existing.actions[0].type === 'worker' && existing.actions[0].value?.[0] === env.EMAIL_WORKER_NAME,
      'Este endereço já está configurado para outro destino. A regra existente foi preservada.', 409);
    assert(existing.enabled, 'A regra deste e-mail está desativada na Cloudflare. Reative-a antes de sincronizar.', 409);
    return { zoneId: zone.id, ruleId: existing.id || existing.tag };
  }
  const rule = await fetchCF(env, base + '/email/routing/rules', 'POST', {
    name, enabled: true, matchers: [{ type: 'literal', field: 'to', value: address }],
    actions: [{ type: 'worker', value: [env.EMAIL_WORKER_NAME] }],
  });
  return { zoneId: zone.id, ruleId: rule.id || rule.tag };
}

export async function createMailbox(env, actor, domain, local = 'contato') {
  assert(env.VERCEL_ENV !== 'preview', 'Ative e-mails somente no ambiente de produção.', 409);
  assert(domain?.active, 'Selecione um domínio ativo da Farm.');
  // Domain access was checked against the authoritative Farm snapshot by the route.
  const address = mailAddress(local, domain.hostname);
  const result = await mutate(env.DB, actor.id, crypto.randomUUID(), 'mailbox:' + address, state => {
    actorCheck(state, actor);
    const old = state.mailboxes.find(m => m.address === address);
    if (old) { ownerCheck(old, actor); return { id: old.id }; }
    const box = { id: id('MAIL'), address, domainId: domain.id, hostname: domain.hostname, owner: actor.id, status: 'pending', created: Date.now() };
    state.mailboxes.push(box);
    event(state, actor, box.id, 'E-mail', 'E-mail cadastrado: ' + address);
    return { id: box.id };
  });
  return syncMailbox(env, actor, result.id);
}

export async function syncMailbox(env, actor, mailboxId) {
  assert(env.VERCEL_ENV !== 'preview', 'Ative e-mails somente no ambiente de produção.', 409);
  const lease = crypto.randomUUID(), now = Date.now(), lockId = 'mail:' + mailboxId;
  const lock = await env.DB.prepare('INSERT INTO external_locks(id,lease,expires) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET lease=excluded.lease,expires=excluded.expires WHERE external_locks.expires<? RETURNING lease').bind(lockId, lease, now + 180000, now).first();
  assert(lock?.lease === lease, 'Este e-mail já está sendo sincronizado. Aguarde.', 409);
  try {
    const { state } = await loadState(env.DB); actorCheck(state, actor);
    const box = ownerCheck(state.mailboxes.find(m => m.id === mailboxId), actor);
    let result = {}, status = 'pending', error = '';
    if (mailConfigured(env)) {
      try { result = await provisionMailbox(env, box.address); status = 'active'; }
      catch (e) { status = 'error'; error = e.message.startsWith('Cloudflare:') ? 'A Cloudflare recusou a configuração. Confira as permissões de Email Routing e DNS.' : e.message; }
    }
    await mutate(env.DB, actor.id, crypto.randomUUID(), 'mail-sync:' + mailboxId, current => {
      actorCheck(current, actor); const item = ownerCheck(current.mailboxes.find(m => m.id === mailboxId), actor);
      Object.assign(item, result, { status, error, syncedAt: Date.now() });
      return {};
    });
    return { id: mailboxId, status, error };
  } finally { await env.DB.prepare('DELETE FROM external_locks WHERE id=? AND lease=?').bind(lockId, lease).run(); }
}

export async function inbox(env, actor, mailboxId, cursor = '') {
  const { state } = await loadState(env.DB); actorCheck(state, actor);
  const mailbox = ownerCheck(state.mailboxes.find(m => m.id === mailboxId), actor);
  assert(!cursor || /^\d{13}:[a-f0-9]{64}$/.test(cursor), 'Página inválida.');
  const [stamp, beforeId = ''] = cursor.split(':'), before = stamp ? Number(stamp) : Date.now() + 1;
  const rows = await env.DB.prepare('SELECT id,sender,subject,received,read_at FROM mail_messages WHERE mailbox_id=? AND (received<? OR (received=? AND id<?)) ORDER BY received DESC,id DESC LIMIT 51').bind(mailboxId, before, before, beforeId).all();
  const messages = rows.results.slice(0, 50);
  return { mailbox, messages, nextBefore: rows.results.length > 50 ? messages.at(-1).received+':'+messages.at(-1).id : null };
}

export async function storedMessage(env, actor, messageId) {
  const message = await env.DB.prepare('SELECT * FROM mail_messages WHERE id=?').bind(messageId).first();
  assert(message, 'Mensagem não encontrada.', 404);
  const { state } = await loadState(env.DB); actorCheck(state, actor);
  ownerCheck(state.mailboxes.find(m => m.id === message.mailbox_id), actor);
  return message;
}

export async function readMessage(env, actor, messageId) {
  const message = await storedMessage(env, actor, messageId);
  await env.DB.prepare('UPDATE mail_messages SET read_at=? WHERE id=?').bind(Date.now(), messageId).run();
  const { html, attachments, ...details } = message;
  return { ...details, hasHtml: !!html, attachments: JSON.parse(attachments || '[]').map((a, index) => ({ index, filename: a.filename, mimeType: a.mimeType, size: Buffer.from(a.content, 'base64').length, inline: !!a.contentId && a.disposition !== 'attachment' })) };
}

export async function mailAttachment(env, actor, messageId, index) {
  assert(/^\d{1,3}$/.test(index || ''), 'Anexo inválido.');
  const message = await storedMessage(env, actor, messageId), attachment = JSON.parse(message.attachments || '[]')[Number(index)];
  assert(attachment, 'Anexo não encontrado.', 404);
  // Force downloads: HTML/SVG and other active files never run under the panel origin.
  const filename = attachment.filename.replace(/[\x00-\x1f\x7f]/g, '_');
  return new Response(Buffer.from(attachment.content, 'base64'), { headers: {
    'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
    'Content-Disposition': "attachment; filename=\"anexo\"; filename*=UTF-8''" + encodeURIComponent(filename).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)),
    'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff',
  } });
}

export async function receiveMail(env, data) {
  assert(typeof data.to === 'string' && typeof data.deliveryId === 'string' && /^[a-f0-9]{64}$/.test(data.deliveryId), 'Mensagem inválida.');
  assert(typeof data.from === 'string' && data.from.length <= 320 && typeof data.subject === 'string' && data.subject.length <= 500 && typeof data.text === 'string' && data.text.length <= MAIL_PART_LIMIT, 'Mensagem inválida.');
  assert(data.html == null || (typeof data.html === 'string' && data.html.length <= MAIL_PART_LIMIT), 'HTML inválido.');
  assert(data.senderName == null || (typeof data.senderName === 'string' && data.senderName.length <= 200), 'Remetente inválido.');
  const attachments = data.attachments || [];
  assert(Array.isArray(attachments) && attachments.length <= 100, 'Anexos inválidos.');
  for (const a of attachments) assert(a && typeof a.filename === 'string' && a.filename.length <= 255 && typeof a.mimeType === 'string' && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(a.mimeType) && a.mimeType.length <= 128 && typeof a.content === 'string' && a.content.length <= MAIL_BODY_LIMIT && /^(?:[a-z0-9+/]{4})*(?:[a-z0-9+/]{2}==|[a-z0-9+/]{3}=)?$/i.test(a.content) && (!a.contentId || (typeof a.contentId === 'string' && a.contentId.length <= 512)) && [null, undefined, 'inline', 'attachment'].includes(a.disposition), 'Anexo inválido.');
  assert(Buffer.byteLength(JSON.stringify(data)) <= MAIL_BODY_LIMIT, 'Mensagem muito grande.', 413);
  const address = data.to.toLowerCase(), { state } = await loadState(env.DB);
  const box = state.mailboxes.find(m => m.address === address);
  // Pending boxes accept delivery during the brief interval between rule creation and sync.
  assert(box, 'Endereço não cadastrado.', 404);
  const messageId = digest(address + '\0' + data.deliveryId);
  await env.DB.prepare('INSERT INTO mail_messages(id,mailbox_id,sender,subject,body,received,read_at,html,sender_name,attachments) VALUES(?,?,?,?,?,?,NULL,?,?,?) ON CONFLICT(id) DO NOTHING')
    .bind(messageId, box.id, data.from, data.subject, data.text, Date.now(), data.html || null, data.senderName || '', JSON.stringify(attachments)).run();
  return { ok: true };
}
