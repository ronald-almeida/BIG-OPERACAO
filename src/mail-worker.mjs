import PostalMime from 'postal-mime';

const sha256 = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),n=>n.toString(16).padStart(2,'0')).join('');
export function plainMail(html) {
  return String(html || '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\b[^>]*>|<\/(p|div|li|tr|h[1-6])>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(?:nbsp|amp|lt|gt|quot|apos);/g, s => ({'&nbsp;':' ','&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'"}[s]))
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_,n) => {const code=n[0].toLowerCase()==='x'?parseInt(n.slice(1),16):Number(n);return code>0&&code<=0x10ffff?String.fromCodePoint(code):'';}).trim();
}
export default {
  async email(message, env) {
    if (message.rawSize > 2 * 1024 * 1024) { message.setReject('Mensagem maior que o limite de 2 MB desta caixa.'); return; }
    const origin = new URL(env.APP_ORIGIN);
    if (origin.protocol !== 'https:' || origin.origin !== env.APP_ORIGIN || !(env.EMAIL_WEBHOOK_SECRET?.length >= 32)) throw Error('Email receiver is not configured');
    const parsed = await PostalMime.parse(message.raw, { attachmentEncoding: 'base64', maxNestingDepth: 50, maxHeadersSize: 256 * 1024 });
    const fullText = parsed.text || plainMail(parsed.html), from = message.from.slice(0,320), to = message.to.toLowerCase();
    // Some senders put only a placeholder in text/plain and the actual code in HTML.
    const text = parsed.html ? plainMail(parsed.html) : fullText;
    const attachments = parsed.attachments.map((a, index) => ({
      filename: (a.filename || 'anexo-' + (index + 1)).slice(0, 255), mimeType: a.mimeType,
      disposition: a.disposition, contentId: a.contentId || '', content: a.content,
    }));
    // Transit headers change on SMTP redelivery. Use message content and sender metadata.
    const deliveryId = await sha256(JSON.stringify([to,from,parsed.messageId||'',parsed.date||'',parsed.subject||'',fullText,parsed.html||'']));
    const body = JSON.stringify({ deliveryId, to, from, senderName: (parsed.from?.name || '').slice(0, 200), subject: (parsed.subject || '(Sem assunto)').slice(0,500), text, html: parsed.html || null, attachments });
    if (attachments.length > 100 || new TextEncoder().encode(body).byteLength > 4 * 1024 * 1024) { message.setReject('Mensagem excede o limite de conteúdo desta caixa.'); return; }
    const response = await fetch(origin.origin + '/api/mail-receive', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer '+env.EMAIL_WEBHOOK_SECRET },
      body,
    });
    if (response.status === 404) { message.setReject('Endereço não cadastrado.'); return; }
    // Throw on temporary failures so Cloudflare returns a retryable SMTP response.
    if (!response.ok) throw Error('Email storage temporarily unavailable');
  },
};
