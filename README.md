# BIG OPERAÇÃO

A arquitetura atual do painel é **Vercel + Neon/PostgreSQL**. A Farm existente permanece na Cloudflare/D1 e é acessada por uma integração autenticada, descrita em [FARM-EXISTENTE.txt](FARM-EXISTENTE.txt).

- [Configuração, publicação, Farm e recuperação](docs/vercel-neon.md)
- [Documentação original Cloudflare Workers + D1](docs/cloudflare-d1-legado.md) — arquitetura anterior; seus comandos não publicam o painel na Vercel.

A interface mostra perfis e BMs pelo nome. O inventário permite combinar situação, verificação, API, faixa e estoque. A visão geral resume o estoque e as pendências; vendas, equipe, histórico e configurações continuam disponíveis. Proxies, custos, jornada e tarefas saíram da navegação, com os registros anteriores preservados.

Na Farm, a aba **E-mails** cadastra endereços, sincroniza regras de recebimento na Cloudflare e exibe mensagens. Ao cadastrar um domínio novo, o painel prepara `contato@domínio`. A ativação depende da configuração do servidor e do Worker de e-mail; endereços sem essa configuração ficam explicitamente pendentes. Veja [configuração de e-mails](docs/email.md).
