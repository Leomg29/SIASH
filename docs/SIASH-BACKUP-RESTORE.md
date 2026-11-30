# Backup lógico criptografado do SIASH

Este procedimento cobre o esquema `public` em um banco dedicado ao SIASH.
Autorize separadamente a exportação e a restauração. Confirme o inventário
de objetos com o DBA antes de definir `SIASH_BACKUP_SCOPE_APPROVED=public-siash`.

## Preparação institucional

- Use clientes PostgreSQL compatíveis com a versão do servidor, GnuPG e conexão
  oficial do projeto. Defina `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`,
  `PGSSLMODE=verify-full` e `PGSSLROOTCERT` quando a CA não estiver na cadeia padrão.
- Use credencial temporária em `PGPASSFILE` e uma chave em
  `SIASH_BACKUP_KEY_FILE`. Proteja os dois arquivos com modo 0600 ou 0400 e guarde
  a chave em cofre separado da cópia.
- Use um novo subdiretório de um destino institucional autorizado. Registre
  responsáveis, retenção, expiração de credenciais e descarte. Não use GitHub.
- Confira proprietários, roles, memberships, privilégios, políticas RLS, extensões
  e versões. O dump não inclui proprietários, ACLs ou roles globais. A política
  de acesso deve ser reconstituída e testada antes de disponibilizar o destino.
  Inventarie extensões, dependências em outros esquemas e objetos geridos pelo
  Supabase. Auth, Storage, objetos externos, segredos e configuração do serviço
  precisam de procedimentos próprios quando fizerem parte da recuperação.

## Captura e verificação

Execute `scripts/siash-backup.sh backup DIRETORIO`. Preserve o arquivo criptografado,
o manifesto e seu checksum pelo mesmo processo de custódia. Compare agregados da
origem e da restauração obtidos do mesmo ponto temporal. Para esse fim, coordene
uma janela sem gravações autorizada ou colete os agregados sob o mesmo snapshot
em um procedimento supervisionado. O manifesto registra a hora de criação do
artefato, não a hora exata do snapshot.

## Ensaio de restauração

- Aponte para um PostgreSQL segregado via localhost, com TLS verificado, banco
  vazio `siash_restore_*` e sem túnel ou encaminhamento para produção.
- Defina `SIASH_RESTORE_ISOLATED=yes` e execute
  `scripts/siash-backup.sh restore DIRETORIO`. Consulte os agregados do estado,
  históricos e auditoria. Confirme constraints, triggers, sequências, extensões
  e permissões sob as identidades institucionais aprovadas.
- Registre o ponto recuperável e o tempo até a aplicação voltar a operar.
  Verifique login e autorização no destino. Revogue os acessos temporários e
  aplique a política de descarte ou retenção da instituição.

## Integridade do manifesto

A cópia usa GnuPG simétrico com proteção de integridade OpenPGP. O
`manifest.gpg` protege os campos de formato, escopo, versão, data e SHA-256 do
arquivo criptografado. Preserve também `manifest.txt` e `SHA256SUMS`. Antes de
conectar ao destino, a restauração compara os metadados publicados com a cópia
protegida e valida o arquivo em um diretório temporário privado. O operador
precisa de espaço para essa segunda cópia cifrada.

Isso detecta alterações de quem não possui a chave. A proteção não identifica
um autor individual nem detecta, sozinha, a substituição de todo o conjunto por
um backup anterior genuíno. Para detectar esse caso, registre o SHA-256 do
arquivo, a data e a origem em inventário institucional independente e confira
esse inventário antes da restauração. Backups legados sem `manifest.gpg`
requerem procedimento institucional de verificação separado.
