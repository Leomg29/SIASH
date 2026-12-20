# SIASH UTIN Alpha Consolidada v0.11.0 — Cloud

## O que muda
Esta versão mantém a v0.10.10 e adiciona uma camada de servidor e banco PostgreSQL.
Quando executada por uma URL HTTP/HTTPS:
- login é validado no servidor;
- o estado completo da SIASH é salvo no banco central;
- POPs/Word/PDF importados pelo SIASH Docs são sincronizados no banco;
- o localStorage e IndexedDB permanecem como cópia local de contingência;
- no primeiro login em casa, se o banco central estiver vazio, os dados locais existentes são migrados automaticamente.

## Arquitetura
Navegador (casa/hospital) -> SIASH Cloud (Node/Express) -> PostgreSQL central.

## Variáveis obrigatórias
DATABASE_URL
JWT_SECRET (mínimo 32 caracteres)
PGSSLMODE=verify-full (ou variável ausente)

Para CA privada, configurar SIASH_POSTGRES_CA_FILE com o caminho do certificado oficial do provedor.

## Implantação
1. Criar um PostgreSQL em um provedor de nuvem.
2. Publicar esta pasta em uma hospedagem Node.js.
3. Definir as variáveis acima.
4. Abrir a URL publicada.
5. No PRIMEIRO acesso, criar o Administrador Proprietário usando as mesmas credenciais desejadas.
6. No computador de casa, após o primeiro login, a SIASH migra o estado local atual para o banco central se o banco estiver vazio.
7. No hospital, basta abrir a mesma URL e entrar com o mesmo usuário. O estado será carregado do banco central.

IMPORTANTE: não abrir index.html via file:// para uso sincronizado. O modo file:// continua sendo apenas contingência local.

## Implantação simplificada no Render
O pacote inclui `render.yaml`. Depois de colocar a pasta em um repositório GitHub/GitLab/Bitbucket:
1. No Render, escolha **New > Blueprint**.
2. Conecte o repositório.
3. O Blueprint cria o serviço Node e o PostgreSQL e gera automaticamente o JWT_SECRET.
4. Aguarde o deploy e abra a URL `*.onrender.com`.
5. Faça a configuração inicial do Administrador Proprietário.
6. Use a mesma URL em casa e no hospital.

O plano `free` está configurado apenas para TESTE/VALIDAÇÃO. Para uso assistencial real, adotar infraestrutura compatível com requisitos institucionais, LGPD, disponibilidade, backup e segurança.

## Validação de TLS antes de publicar

A política PostgreSQL exige certificado válido e identidade do hostname. Em homologação, antes de alterar qualquer configuração ou publicar:
- Confirmar a identidade do projeto e o endpoint Session pooler no painel oficial.
- Conferir o certificado CA do projeto conforme a documentação oficial do Supabase: https://supabase.com/docs/guides/platform/ssl-enforcement . Se necessário, disponibilizar o certificado oficial ao processo e apontar SIASH_POSTGRES_CA_FILE para ele.
- Conferir a compatibilidade da DATABASE_URL (sem divulgar o valor): parâmetros permitidos em nuvem são application_name e sslmode=verify-full; não usar parâmetro que redefina SSL ou destino. Credenciais devem permanecer no mecanismo autorizado de segredos.
- Validar primeiro em instância isolada, com os testes automatizados e a configuração específica do provedor; garantir que /api/health retorna apenas ok/configured em sucesso e 503 genérico na falha. Não mudar o serviço publicado nem seus segredos sem autorização.
- PGSSLMODE=disable é aceito exclusivamente no fixture descartável local 127.0.0.1/siash_ci, com SIASH_ISOLATED_CI=1, fora de produção/Render.

Candidato de segurança derivado da PR #107: somente TLS, tratamento de falhas ociosas do pool e health HTTP. Não inclui a alteração de encerramento gracioso do servidor ou reconciliação do censo da antiga PR; essas mudanças serão avaliadas separadamente. Não altera dados clínicos, esquemas ou regras assistenciais.
