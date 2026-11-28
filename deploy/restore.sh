#!/bin/sh
# Restaura um backup em um banco VAZIO (teste de restauração mensal e recuperação de desastre — REQ-29).
#
# Uso (dentro do container de backup):
#   restore.sh /backups/fichaclin-AAAAMMDDTHHMMSSZ.dump.age  banco_destino  [/caminho/chave-privada.txt]
#
# - Recusa restaurar por cima do banco em uso (PGDATABASE) e falha se o banco destino já existir.
# - O papel da aplicação (fichaclin_app) não vem no dump (é do cluster): se faltar, é criado SEM login,
#   só para os GRANTs voltarem. A senha e o login são definidos depois pelo job de migração.
# - Restauração estrita: qualquer erro desfaz tudo (--single-transaction --exit-on-error).
# A chave privada age é trazida só no momento do teste e apagada depois; nunca fica no servidor.
set -eu
( set -o pipefail ) 2>/dev/null && set -o pipefail

FILE="$1"
TARGET_DB="$2"
KEY="${3:-}"

if [ "$TARGET_DB" = "${PGDATABASE:-fichaclin}" ]; then
  echo "Recusado: restaure em um banco separado (ex.: fichaclin_restore_teste), nunca por cima do banco em uso."
  exit 1
fi
[ -f "$FILE" ] || { echo "Arquivo não encontrado: $FILE"; exit 1; }

start=$(date +%s)
psql -v ON_ERROR_STOP=1 -qAt -d "${PGDATABASE:-postgres}" -c \
  "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fichaclin_app') THEN
     CREATE ROLE fichaclin_app NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END \$\$;"
createdb "$TARGET_DB"
case "$FILE" in
  *.age)
    [ -n "$KEY" ] || { echo "Informe a chave privada age para descriptografar."; exit 1; }
    age --decrypt --identity "$KEY" "$FILE" | pg_restore --no-owner --exit-on-error --single-transaction --dbname="$TARGET_DB"
    ;;
  *)
    pg_restore --no-owner --exit-on-error --single-transaction --dbname="$TARGET_DB" "$FILE"
    ;;
esac
end=$(date +%s)

echo "Restaurado em $TARGET_DB em $((end - start)) s. Conferência:"
psql -v ON_ERROR_STOP=1 --dbname="$TARGET_DB" -c "
  SELECT (SELECT count(*) FROM clinics) AS consultorios, (SELECT count(*) FROM patients) AS pacientes,
         (SELECT count(*) FROM clinical_entries) AS registros_clinicos, (SELECT count(*) FROM audit_log) AS eventos_auditoria,
         (SELECT count(*) FROM schema_migrations) AS migracoes;"
psql -v ON_ERROR_STOP=1 -qAt --dbname="$TARGET_DB" -c "
  SELECT 'cadeias de auditoria íntegras: ' || count(*) FILTER (WHERE verify_audit_chain(id) IS NULL) || ' de ' || count(*) FROM clinics;"
