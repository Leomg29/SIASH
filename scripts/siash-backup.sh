#!/usr/bin/env bash
set -euo pipefail
umask 077

fail(){ printf '%s\n' "$*" >&2; exit 1; }
mode=${1:-}
directory=${2:-}
key=${SIASH_BACKUP_KEY_FILE:-}
[[ "$mode" == backup || "$mode" == restore ]] || fail 'Uso: siash-backup.sh backup|restore DIRETÓRIO'
[[ -n "$directory" && -f "$key" && -r "$key" ]] || fail 'Informe o diretório e um arquivo de chave protegido.'
[[ "$(stat -c %a "$key")" == 600 || "$(stat -c %a "$key")" == 400 ]] || fail 'Permissão da chave deve ser 0600 ou 0400.'
[[ "${PGSSLMODE:-}" == verify-full ]] || fail 'Use PGSSLMODE=verify-full.'
[[ -n "${PGHOST:-}" && -n "${PGUSER:-}" && -n "${PGDATABASE:-}" && -z "${PGSERVICE:-}" && -z "${PGHOSTADDR:-}" ]] ||
 fail 'Configure PGHOST, PGUSER e PGDATABASE, sem PGSERVICE ou PGHOSTADDR.'
[[ "$PGDATABASE" =~ ^[a-zA-Z0-9_]+$ ]] || fail 'Use um nome simples de banco.'
[[ -z "${PGPASSWORD:-}" && -r "${PGPASSFILE:-/nonexistent}" ]] || fail 'Use um PGPASSFILE protegido, sem PGPASSWORD.'
[[ "$(stat -c %a "$PGPASSFILE")" == 600 || "$(stat -c %a "$PGPASSFILE")" == 400 ]] || fail 'Permissão de PGPASSFILE deve ser 0600 ou 0400.'
sql(){ psql -X -w -At -v ON_ERROR_STOP=1 -c "$1"; }
crypto=(gpg --no-options --batch --pinentry-mode loopback --no-symkey-cache --passphrase-file "$key")
archive=siash.dump.gpg
manifest=manifest.txt
protected_manifest=manifest.gpg
encrypt(){ "${crypto[@]}" --symmetric --cipher-algo AES256 --force-mdc "$@"; }
validate_archive(){ "${crypto[@]}" --decrypt "$1" | { pg_restore --list >/dev/null; cat >/dev/null; }; }

if [[ "$mode" == backup ]]; then
 [[ "${SIASH_BACKUP_SCOPE_APPROVED:-}" == public-siash ]] || fail 'Confirme a revisão do esquema public e de suas dependências.'
 [[ -d "$(dirname "$directory")" && ! -e "$directory" ]] || fail 'Escolha um novo subdiretório no destino institucional.'
 server=$(sql 'SHOW server_version_num')
 [[ "$server" =~ ^[0-9]+$ ]] || fail 'Versão PostgreSQL não identificada.'
 major=$(pg_dump --version | sed -En 's/.* ([0-9]+)\..*/\1/p')
 [[ "$major" =~ ^[0-9]+$ && "$major" -ge "$((server/10000))" ]] || fail 'pg_dump anterior à versão do servidor.'
 scope_ok=$(sql "SELECT to_regclass('public.siash_state') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f') AND left(c.relname,6)<>'siash_')")
 [[ "$scope_ok" == t ]] || fail 'Escopo public contém relações fora do SIASH ou não contém o estado central.'
 staging=$(mktemp -d "$(dirname "$directory")/.siash-staging.XXXXXXXX")
 trap 'rm -f -- "$staging/$archive" "$staging/SHA256SUMS" "$staging/$manifest" "$staging/$protected_manifest"; rmdir -- "$staging" 2>/dev/null || true' EXIT
 pg_dump -w -Fc --schema=public --lock-wait-timeout=5s --no-owner --no-acl |
  encrypt --output "$staging/$archive"
 validate_archive "$staging/$archive"
 (cd "$staging" && sha256sum "$archive" > SHA256SUMS)
 digest=$(cut -d ' ' -f 1 "$staging/SHA256SUMS")
 printf 'format=siash-public-v2\ncreated_utc=%s\npostgres_version_num=%s\nscope=public-siash\nsha256=%s\n' \
  "$(date -u +%FT%TZ)" "$server" "$digest" > "$staging/$manifest"
 encrypt --output "$staging/$protected_manifest" "$staging/$manifest"
 mv -T -n -- "$staging" "$directory"
 [[ ! -d "$staging" ]] || fail 'O destino foi ocupado por outra operação.'
 printf 'Backup criptografado e inventário validado.\n'
else
 [[ "${SIASH_RESTORE_ISOLATED:-}" == yes && "$PGHOST" == localhost && "$PGDATABASE" =~ ^siash_restore_[a-zA-Z0-9_]+$ ]] ||
  fail 'Use somente um destino segregado via localhost com prefixo siash_restore_.'
 [[ -d "$directory" ]] || fail 'Cópia não encontrada.'
 # Restore uses the same private ciphertext snapshot that passed validation.
 staging=$(mktemp -d)
 trap 'rm -f -- "$staging/$archive" "$staging/$manifest" "$staging/SHA256SUMS" "$staging/gpg-status"; rmdir -- "$staging" 2>/dev/null || true' EXIT
 cp -- "$directory/$archive" "$staging/$archive"
 "${crypto[@]}" --max-output 4096 --status-fd 3 --decrypt "$directory/$protected_manifest" 3>"$staging/gpg-status" > "$staging/$manifest" ||
  fail 'Manifesto criptográfico ausente ou inválido.'
 grep -Fq '[GNUPG:] NEED_PASSPHRASE_SYM ' "$staging/gpg-status" &&
 grep -Fxq '[GNUPG:] GOODMDC' "$staging/gpg-status" || fail 'Proteção simétrica do manifesto não confirmada.'
 cmp -s -- "$staging/$manifest" "$directory/$manifest" || fail 'Manifesto divergente.'
 grep -Fxq 'format=siash-public-v2' "$staging/$manifest" &&
 grep -Fxq 'scope=public-siash' "$staging/$manifest" || fail 'Formato ou escopo de backup incompatível.'
 expected=$(sed -n 's/^sha256=//p' "$staging/$manifest")
 actual=$(sha256sum "$staging/$archive" | cut -d ' ' -f 1)
 [[ "$expected" =~ ^[0-9a-f]{64}$ && "$actual" == "$expected" ]] || fail 'Checksum incompatível.'
 printf '%s  %s\n' "$actual" "$archive" > "$staging/SHA256SUMS"
 cmp -s -- "$staging/SHA256SUMS" "$directory/SHA256SUMS" || fail 'Checksum publicado divergente.'
 validate_archive "$staging/$archive"
 empty=$(sql "SELECT NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f'))")
 [[ "$empty" == t ]] || fail 'O esquema de destino deve estar vazio.'
 "${crypto[@]}" --decrypt "$staging/$archive" |
  pg_restore -w --schema=public --dbname="$PGDATABASE" --single-transaction --exit-on-error --no-owner --no-acl
 printf 'Restauração concluída. Execute a auditoria agregada no destino.\n'
fi
