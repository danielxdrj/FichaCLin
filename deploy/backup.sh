#!/bin/sh
# Backup do banco do Fichaclin (REQ-29): dump diário, criptografado, guardado fora da VPS.
#
# Variáveis:
#   PGHOST, PGUSER, PGPASSWORD, PGDATABASE   conexão (papel dono)
#   AGE_RECIPIENT                 chave PÚBLICA age (age1...). A chave privada NUNCA fica no servidor.
#   AGE_RECIPIENT_2               (opcional) segunda chave pública, de contingência, guardada offline
#   BACKUP_ALLOW_PLAINTEXT=1      SÓ no ambiente local com dados fictícios (definida apenas no override local)
#   RCLONE_REMOTE                 destino fora da VPS, ex.: "backup:fichaclin-backups" (rclone)
#   BACKUP_HOUR                   hora local (variável TZ) do backup diário; padrão 3
#   BACKUP_KEEP_DAYS              cópias locais mantidas (padrão 7); o histórico longo fica no destino externo
#
# Modos:
#   backup.sh                laço: a cada 10 min reenvia o que estiver pendente e confere se o dump do dia já foi
#                            feito; se não, faz (não deriva com reinícios e recupera um dia perdido ao voltar)
#   backup.sh --once         um backup agora; sai com erro se QUALQUER etapa falhar (dump, criptografia, envio)
#   backup.sh --retry-upload reenvia os arquivos que ficaram pendentes
#   backup.sh --check        healthcheck: falha se o último backup completo (gerado E enviado) tiver mais de 26 h
#
# Se só o envio falhar, o dump do dia continua valendo: ele fica marcado como pendente e é reenviado nas próximas
# voltas do laço, sem gerar um dump novo a cada tentativa (o disco não enche com o destino fora do ar).
set -eu
# pipefail: uma falha do pg_dump no meio do pipe não passa despercebida (o ash do Alpine suporta).
( set -o pipefail ) 2>/dev/null && set -o pipefail

DIR=/backups
OK_MARK="$DIR/.ultimo-sucesso"
DAY_MARK="$DIR/.ultimo-dia"
START_MARK=/tmp/.inicio-backup
KEEP_DAYS="${BACKUP_KEEP_DAYS:-7}"
BACKUP_HOUR="${BACKUP_HOUR:-3}"
MAX_AGE_SECONDS=93600 # 26 h

log() { echo "[backup] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

if [ "${1:-}" = "--check" ]; then
  now=$(date -u +%s)
  if [ -f "$OK_MARK" ]; then
    [ $((now - $(cat "$OK_MARK"))) -lt "$MAX_AGE_SECONDS" ] && exit 0
    exit 1
  fi
  # Container novo, antes do primeiro backup: saudável por até 26 h desde a subida.
  [ -f "$START_MARK" ] && [ $((now - $(cat "$START_MARK"))) -lt "$MAX_AGE_SECONDS" ] && exit 0
  exit 1
fi

mkdir -p "$DIR"

if [ -z "${AGE_RECIPIENT:-}" ] && [ "${BACKUP_ALLOW_PLAINTEXT:-0}" != "1" ]; then
  log "ERRO: defina AGE_RECIPIENT (chave pública age). Backup sem criptografia não é permitido."
  sleep 300
  exit 1
fi

pending_count() { find "$DIR" -maxdepth 1 -name 'fichaclin-*.pendente' -type f | wc -l; }

# Envia os arquivos marcados como pendentes. Devolve erro se algum envio falhar (após 3 tentativas).
upload_pending() {
  [ -n "${RCLONE_REMOTE:-}" ] || return 0
  for mark in "$DIR"/fichaclin-*.pendente; do
    [ -f "$mark" ] || continue
    file="${mark%.pendente}"
    if [ ! -f "$file" ]; then rm -f "$mark"; continue; fi
    n=1
    until rclone copy "$file" "$RCLONE_REMOTE" --immutable --quiet; do
      if [ "$n" -ge 3 ]; then
        log "ERRO: envio de $(basename "$file") para $RCLONE_REMOTE falhou; a cópia local foi mantida e será reenviada"
        return 1
      fi
      log "AVISO: envio falhou (tentativa $n); nova tentativa em 60 s"
      n=$((n + 1))
      sleep 60
    done
    rm -f "$mark"
    log "enviado $(basename "$file") para $RCLONE_REMOTE"
  done
}

# Retenção local: só arquivos antigos que JÁ foram enviados (nunca apaga uma cópia pendente).
prune() {
  find "$DIR" -maxdepth 1 -name 'fichaclin-*' ! -name '*.pendente' -type f -mtime +"$KEEP_DAYS" | while read -r f; do
    [ -f "$f.pendente" ] || rm -f "$f"
  done
  find "$DIR" -maxdepth 1 -name 'fichaclin-*.partial' -type f -mmin +120 -delete
}

mark_success() {
  date -u +%s > "$OK_MARK"
  prune
  log "concluído"
}

run_once() {
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  # Nome único: um segundo backup no mesmo segundo não sobrescreve o primeiro (nem trava o envio --immutable).
  while ls "$DIR"/fichaclin-"$ts".* > /dev/null 2>&1; do
    sleep 1
    ts=$(date -u +%Y%m%dT%H%M%SZ)
  done
  if [ -n "${AGE_RECIPIENT:-}" ]; then
    out="$DIR/fichaclin-$ts.dump.age"
    tmp="$out.partial"
    trap 'rm -f "$tmp"' EXIT
    # O dump vai direto para o age: nenhum arquivo em texto claro toca o disco.
    if [ -n "${AGE_RECIPIENT_2:-}" ]; then
      pg_dump --format=custom | age --recipient "$AGE_RECIPIENT" --recipient "$AGE_RECIPIENT_2" --output "$tmp"
    else
      pg_dump --format=custom | age --recipient "$AGE_RECIPIENT" --output "$tmp"
    fi
  else
    out="$DIR/fichaclin-$ts.dump"
    tmp="$out.partial"
    trap 'rm -f "$tmp"' EXIT
    pg_dump --format=custom --file="$tmp"
    # Sem criptografia (só local) dá para conferir o índice do arquivo.
    pg_restore --list "$tmp" > /dev/null
    log "AVISO: backup SEM criptografia (BACKUP_ALLOW_PLAINTEXT=1). Use só com dados fictícios."
  fi
  [ -s "$tmp" ] || { log "ERRO: arquivo de backup vazio"; exit 1; }
  mv "$tmp" "$out"
  trap - EXIT
  date +%Y-%m-%d > "$DAY_MARK" # o dump do dia está feito (mesmo que o envio ainda falhe)
  log "gerado $(basename "$out") ($(du -h "$out" | cut -f1))"

  if [ -n "${RCLONE_REMOTE:-}" ]; then
    : > "$out.pendente"
    upload_pending || exit 1
  else
    log "AVISO: RCLONE_REMOTE não definido; o backup ficou só nesta máquina (REQ-29 pede cópia fora da VPS)."
  fi
  mark_success
}

case "${1:-}" in
  --once)
    run_once
    exit 0
    ;;
  --retry-upload)
    upload_pending || exit 1
    mark_success
    exit 0
    ;;
esac

date -u +%s > "$START_MARK"
log "agendado para as ${BACKUP_HOUR}h (fuso ${TZ:-UTC}); destino externo: ${RCLONE_REMOTE:-nenhum}"
while true; do
  # Processos separados: o set -e vale dentro deles, e uma falha não derruba o laço.
  if [ "$(pending_count)" -gt 0 ]; then
    "$0" --retry-upload || log "ERRO: ainda há backup não enviado; nova tentativa em 10 min"
  fi
  today=$(date +%Y-%m-%d)
  last=$(cat "$DAY_MARK" 2>/dev/null || true)
  if [ "$last" != "$today" ] && [ "$(date +%H)" -ge "$BACKUP_HOUR" ]; then
    if ! "$0" --once; then
      log "ERRO: backup falhou; nova tentativa em 30 min"
      sleep 1800
      continue
    fi
  fi
  sleep 600
done
