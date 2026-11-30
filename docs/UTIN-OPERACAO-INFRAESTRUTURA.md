# SIASH UTIN — habilitação de infraestrutura

A mudança de TLS desta branch exige validação em homologação antes de publicação.
O deploy em produção depende de autorização operacional. A publicação não altera
o esquema clínico.

## Identificação do banco e TLS

1. O operador do serviço **SIASH** no Render confere em **Environment** a origem
   de `DATABASE_URL` e o valor de política em `PGSSLMODE` dentro do console restrito.
   Registra somente provedor, projeto, região, classificação produção/homologação,
   hostname e porta de conexão direta ou pooler. Mantém os valores de conexão no cofre.
2. O dono do projeto PostgreSQL confirma os metadados no console do provedor e
   fornece à homologação o endpoint e a CA pública por canal institucional.
   A conta usada no ensaio de TLS não precisa de acesso clínico.
3. Na configuração candidata, deixe `PGSSLMODE` vazio ou use `verify-full`.
   Na URL, remova opções SSL preexistentes ou use somente `sslmode=verify-full`.
   Se o servidor usar uma CA fora do trust store do Node, monte o bundle público
   e aponte `SIASH_POSTGRES_CA_FILE` para seu caminho. Valide o hostname exato
   usado pelo pooler, se for o caso, e a reconexão após reinício.
4. Configure o health check HTTP no serviço de homologação com `/api/health`.
   Comprove 200 com o banco disponível, 503 sanitizado durante indisponibilidade
   e retorno a 200. Só aplique essa configuração ao serviço ativo após aceite.
5. Antes da publicação anote o deploy conhecido como Live e o alvo de rollback.
   Se o candidato falhar, preserve o banco e mantenha ou restaure o deploy
   anterior da aplicação. Confira novamente o SHA e o HTTP 200. O rollback
   do deploy não restaura tabelas nem desfaz gravações clínicas legítimas.

## Auditoria agregada

O DBA executa `db/audit_operations_aggregate.sql` com `psql -X -qAt -f`
no banco identificado, usando um perfil temporário com CONNECT e SELECT
restritos às tabelas referenciadas, ou executa internamente e entrega somente a
saída JSON. A transação é somente leitura e possui limites de consulta e espera.
A saída registra contagens e sinais de integridade. Cabe à coordenação
avaliar divergências e casos legados. Remova o acesso temporário ao finalizar.

## Backup e restauração

- Confirmar no console do provedor a última execução, janela de retenção,
  PITR, criptografia, responsáveis, acesso e alertas. Preservar evidência sanitizada.
- Para cópia lógica complementar, usar `pg_dump -Fc --no-owner --no-acl`
  a partir de uma conexão oficial com TLS verificado. Transmitir para criptografia
  institucional durante a captura. Guardar o artefato cifrado e um manifesto com
  SHA-256, horário, versão PostgreSQL e identificador do ambiente.
- Restaurar somente em destino segregado e autorizado. Verificar o manifesto,
  decifrar em fluxo e usar `pg_restore --single-transaction --exit-on-error --no-owner --no-acl`.
  Comparar a revisão, os históricos e as trilhas de auditoria por agregados.
  O dump lógico não substitui a gestão de roles, extensões e infraestrutura.
- Medir separadamente o ponto recuperável e o tempo até a retomada. Objetivos
  propostos para aceite institucional: RPO de 15 minutos e RTO de 2 horas.
  Registrar o resultado e revogar acessos ou destinar a restauração conforme política.

## Contingência para o plantão

Use a rotina institucional quando a disponibilidade ou a confirmação de gravação
ficar incerta. Registre o módulo, o horário e a referência. Preserve rascunhos,
consulte o estado central após restabelecer a conexão e confirme a ausência do
registro antes de reapresentá-lo. No censo, use a contagem institucional da
meia-noite, mesmo se a ocupação atual for diferente. A coordenação trata
divergências e autoriza a retomada.

## Encerramento e monitoramento no Render

O Node recebe SIGTERM e SIGINT diretamente. Ele interrompe a aceitação de
novas conexões HTTP, mantém as requisições já aceitas e fecha o pool após a
drenagem. O prazo interno é 20 segundos, inferior ao padrão de 30 segundos
documentado pelo Render. Valide a janela efetiva do serviço antes de publicar.
Quando o prazo expira, a conexão é interrompida e a sessão PostgreSQL termina.
O PostgreSQL preserva commits concluídos e reverte transações abertas.

Se a confirmação de PUT se perder, preserve o rascunho e consulte a versão
central. Compare a operação e a revisão antes de reenviar. Um reenvio com
a revisão anterior recebe 409 quando o primeiro commit já avançou a revisão.
As outras operações seguem os controles próprios de cada endpoint.

Use o monitoramento TCP padrão do serviço para liveness. Use /api/health
como diagnóstico de readiness da dependência, com 200 ou 503 sanitizado.
Falhas do banco de 60 segundos podem provocar reinício de um processo
saudável se o caminho HTTP for ativado no Render. Não aplique o Blueprint
ao serviço existente como forma de alterar seu health check. A reversão
operacional consiste em restaurar o caminho anterior em Settings e conferir
o deploy Live. Preserve o banco ao reverter o código.
