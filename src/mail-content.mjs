import sanitizeHtml from './generated/mail-sanitizer.cjs';

export const MAIL_BODY_LIMIT = 4 * 1024 * 1024;
export const MAIL_PART_LIMIT = 2 * 1024 * 1024;
const raster = /^image\/(png|jpeg|gif|webp|avif)$/i;
const cid = value => String(value || '').trim().replace(/^<|>$/g, '');
const safeValue = /^[\w\s#.,%()+\-/'"]+$/;
// Keep email layout and typography, without CSS URLs, positioning or active content.
const styles = Object.fromEntries(('color background-color font font-family font-size font-style font-weight line-height letter-spacing text-align text-decoration text-transform white-space word-break overflow-wrap vertical-align width min-width max-width height min-height max-height margin margin-top margin-right margin-bottom margin-left padding padding-top padding-right padding-bottom padding-left border border-top border-right border-bottom border-left border-width border-style border-color border-radius border-collapse border-spacing display table-layout list-style-type').split(' ').map(name => [name, [safeValue]]));

export function sanitizeMail(html, attachments = []) {
  const images = new Map(attachments.filter(a => raster.test(a.mimeType) && a.contentId).map(a => [cid(a.contentId), a]));
  let imageBytes = 0;
  return sanitizeHtml(html || '', {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img', 'center', 'font'],
    allowedAttributes: {
      '*': ['style', 'dir', 'lang', 'title', 'align'],
      a: ['href', 'target', 'rel'], img: ['src', 'alt', 'width', 'height', 'referrerpolicy'],
      table: ['width', 'height', 'cellpadding', 'cellspacing', 'border', 'bgcolor', 'align'],
      td: ['width', 'height', 'colspan', 'rowspan', 'valign', 'bgcolor', 'align'],
      th: ['width', 'height', 'colspan', 'rowspan', 'valign', 'bgcolor', 'align'],
      col: ['width', 'span'], colgroup: ['width', 'span'], font: ['color', 'face', 'size'],
      ol: ['start', 'type'], li: ['value'],
    },
    allowedStyles: { '*': styles },
    allowedSchemes: ['https', 'http', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['https', 'data'] },
    allowProtocolRelative: false,
    nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'svg', 'math', 'iframe', 'object', 'template'],
    transformTags: {
      a: (tagName, attribs) => {
        if (!/^(https?:\/\/|mailto:|tel:)/i.test(attribs.href || '')) delete attribs.href;
        return { tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } };
      },
      img: (tagName, attribs) => {
        let src = attribs.src || '';
        if (/^cid:/i.test(src)) {
          let key = src.slice(4); try { key = decodeURIComponent(key); } catch { /* match literal CID */ }
          const a = images.get(cid(key));
          src = a ? `data:${a.mimeType};base64,${a.content}` : '';
        }
        if (/^\/\//.test(src)) src = 'https:' + src;
        if (/^http:\/\//i.test(src)) src = src.replace(/^http:/i, 'https:');
        const embedded = /^data:image\/(png|jpeg|gif|webp|avif);base64,[a-z0-9+/]*={0,2}$/i.test(src);
        if (embedded) imageBytes += src.length;
        if ((!embedded && !/^https:\/\//i.test(src)) || imageBytes > MAIL_BODY_LIMIT) src = '';
        return { tagName, attribs: { ...attribs, src, referrerpolicy: 'no-referrer' } };
      },
    },
  });
}

export function mailDocument(message) {
  const body = sanitizeMail(message.html, JSON.parse(message.attachments || '[]'));
  return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mensagem de e-mail</title><style>html{color-scheme:light}body{margin:0;padding:24px;background:#fff;color:#202124;font:14px/1.5 Arial,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}a{color:#1769d2}@media(max-width:600px){body{padding:12px}}</style></head><body>' + body + '</body></html>';
}

export const mailContentHeaders = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-popups allow-popups-to-escape-sandbox",
  'X-Frame-Options': 'SAMEORIGIN',
};
