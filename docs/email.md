# Recebimento de e-mails da Farm

O painel mantém endereços no Neon e mensagens em `mail_messages`, consultadas em páginas de 50. As migrations `0002_mail` e `0003_mail_content` são aditivas e aplicadas pelo build. A segunda preserva HTML, nome do remetente e anexos. Os backups incluem esse conteúdo; a restauração aceita backups anteriores, inclusive os que contêm somente texto.

## Ativação

1. Na Vercel, projeto `big-operacao`, configure **somente em Production**:
   - `CLOUDFLARE_ACCOUNT_ID`: conta que contém os domínios da Farm.
   - `CLOUDFLARE_API_TOKEN`: token restrito às zonas da operação, com Zone Read, DNS Read, Zone Settings Edit e Email Routing Rules Edit. Zone Settings Edit é exigida pelo endpoint oficial de ativação do Email Routing; o código não altera outras configurações.
   - `EMAIL_WORKER_NAME=big-operacao-mail`.
   - `EMAIL_WEBHOOK_SECRET`: segredo aleatório de pelo menos 32 caracteres, diferente dos segredos de login, cofre, cron e bridge.
2. No Worker `big-operacao-mail`, instale o mesmo `EMAIL_WEBHOOK_SECRET` usando `wrangler secret put EMAIL_WEBHOOK_SECRET --config wrangler.mail.json`. Digite-o no prompt protegido; não o inclua em comandos, logs ou commits.
3. Confira `APP_ORIGIN` em `wrangler.mail.json`. Publique com `npm run deploy:mail`, usando a conta Cloudflare correta e uma credencial de deploy com Workers Scripts Edit. Esse Worker não expõe endpoint HTTP nem precisa acessar o banco diretamente.
4. Publique o painel na Vercel. Em **Farm de BMs → E-mails**, cadastre um endereço ou escolha **Conectar e-mail** em um cadastro pendente. Domínios existentes não recebem regras automaticamente durante o deploy. Novos cadastros de domínio preparam `contato@domínio`.
5. Aguarde o DNS e envie uma mensagem de teste para um endereço cadastrado. Abra **Receber e-mail** e confira remetente, assunto e conteúdo. `Conectado` significa regra criada/reconhecida na Cloudflare; a propagação DNS e a entrega real devem ser verificadas com essa mensagem.

## Preservação e acesso

- O domínio precisa estar ativo na conta conectada. Não são comprados domínios.
- MX de outro provedor, SPF conflitante e regras de encaminhamento já existentes são preservados. O painel exibe o motivo em vez de substituir o serviço.
- Cada endereço possui regra exata; não é criado catch-all. Repetir uma sincronização reutiliza a regra da aplicação.
- Administradores veem todas as caixas. Funcionários só veem caixas criadas por eles e só podem cadastrar endereços em domínios próprios ou vinculados a seus sites. Uma caixa não é reatribuída por tentativa de cadastro duplicado.
- Preview não cria endereços nem altera regras de recebimento em produção.
- Mensagens novas abrem com HTML sanitizado, tabelas, estilos em linha, imagens HTTPS e imagens raster incorporadas por Content-ID (CID). O conteúdo fica em um iframe isolado, sem scripts, formulários ou acesso ao painel, com CSP própria e sem referrer. Links externos abrem em outra aba. Há uma opção de leitura em texto e download autenticado de anexos, sempre como arquivo, sem executar HTML/SVG na origem do painel. Não há envio de mensagens.
- Limite de entrada: 2 MB no e-mail bruto, até 100 anexos e 4 MB no conteúdo JSON decodificado. Mensagens dentro desses limites preservam o conteúdo completo, sem a antiga abreviação de 20 mil caracteres. A versão HTML é prioritária, inclusive para gerar o texto alternativo quando o remetente envia apenas um placeholder em `text/plain`. URLs de imagens HTTP são atualizadas para HTTPS; imagens que não oferecem HTTPS podem não carregar.
- E-mails recebidos antes da atualização continuam disponíveis como texto. HTML e anexos já descartados pelo receptor antigo não podem ser recuperados; é necessário solicitar o reenvio.
- Publique primeiro o painel com a migration e depois o Worker de e-mail. O novo painel continua aceitando o payload antigo durante a atualização. A configuração e as regras existentes da Cloudflare são preservadas.
- O Worker só confirma o recebimento após o servidor gravar a mensagem. Falhas temporárias propagam uma resposta SMTP de tentativa posterior. A deduplicação usa destinatário, remetente, Message-ID, data e conteúdo, sem cabeçalhos de transporte mutáveis. Mensagens idênticas com os mesmos metadados são tratadas como a mesma entrega.
- Uma conta desativada perde o acesso às caixas, preservando suas mensagens para o administrador.

## Verificação

O `postinstall` e o build geram `src/generated/mail-sanitizer.cjs` com esbuild a partir da versão fixada de `sanitize-html`. Isso mantém o sanitizador atual compatível com o carregador instrumentado da Vercel, sem depender de `require(ESM)`. O build também importa a API com essa funcionalidade desativada antes de publicar.

`npm test` inclui permissões, paginação, deduplicação, webhook autenticado, MIME multipart (texto/HTML, CID e anexos), códigos após 100 mil caracteres, isolamento de conteúdo e conflitos de Cloudflare. A restauração PostgreSQL verifica HTML e anexos. Execute também `TEST_DATABASE=postgres node --test tests/mail.test.mjs` no shell apropriado. `wrangler deploy --config wrangler.mail.json --dry-run` valida o pacote sem publicar.

Referências oficiais: [Email Routing](https://developers.cloudflare.com/api/resources/email_routing/), [handler de e-mail](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/).
