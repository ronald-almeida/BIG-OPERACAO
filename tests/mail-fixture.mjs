// Synthetic multipart email: a text placeholder, a formatted code, a CID image and an attachment.
export const testImage = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1sAAAAASUVORK5CYII=';
export function richEmail({ to = 'contato@example.com', padding = '', extraHtml = '' } = {}) {
  const html = `<html><head><style>body{color:red}</style></head><body><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center"><table width="420" cellpadding="0" cellspacing="0"><tr><td style="padding:16px 0;border-bottom:1px solid #e5e7eb"><img src="cid:logo@empresa" width="32" height="32" alt="Logo da empresa" style="background-color:#3176ef;border-radius:16px"><strong style="font-size:19px;color:#202124"> Empresa de exemplo</strong></td></tr><tr><td style="padding:24px 0"><h2 style="font-size:20px;color:#202124">Seu código de confirmação de e-mail</h2><p>Olá, equipe.</p><p>Use o código abaixo para confirmar seu endereço de e-mail.</p>${padding}<p><strong>Código de confirmação</strong></p><p style="font-size:26px;font-weight:700;letter-spacing:6px">246810</p><p style="padding:16px;border:1px solid #e5e7eb;border-radius:6px">Este é um e-mail de teste da visualização.</p><a href="https://example.com/confirmar" style="display:block;background-color:#3176ef;color:#fff;text-align:center;padding:12px;border-radius:6px;text-decoration:none;font-weight:700">Confirmar e-mail</a><p style="margin-top:32px;color:#6b7280">Atenciosamente,<br>Equipe de exemplo</p>${extraHtml}</td></tr></table></td></tr></table></body></html>`;
  return [
    'From: Empresa de exemplo <sender@example.net>', 'To: ' + to,
    'Subject: =?UTF-8?B?' + Buffer.from('Seu código de confirmação de e-mail').toString('base64') + '?=',
    'Message-ID: <rich-email-fixture@example.net>', 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="mixed"', '', '--mixed',
    'Content-Type: multipart/related; boundary="related"', '', '--related',
    'Content-Type: multipart/alternative; boundary="alternative"', '', '--alternative',
    'Content-Type: text/plain; charset=UTF-8', '', 'checkpoint', '--alternative',
    'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(html).toString('base64'), '--alternative--', '--related',
    'Content-Type: image/png', 'Content-ID: <logo@empresa>', 'Content-Disposition: inline; filename="logo.png"',
    'Content-Transfer-Encoding: base64', '', testImage, '--related--', '--mixed',
    'Content-Type: text/plain; charset=UTF-8', 'Content-Disposition: attachment; filename="instrucoes.txt"',
    'Content-Transfer-Encoding: base64', '', Buffer.from('Arquivo de teste.').toString('base64'), '--mixed--', '',
  ].join('\r\n');
}
