#!/bin/sh
set -eu
umask 077
if [ "${BASTION_RUN_MODE:-}" = stack ] && [ "$#" -eq 2 ] && [ "$1" = node ] && [ "$2" = dist/index.js ]; then
  set -- node scripts/start-stack.mjs
fi
if [ "$(id -u)" -eq 0 ]; then
  if [ "${DATABASE_PATH%/*}" = /app/data ]; then
    chown node:node /app/data
    # Adopt only BASTION's existing database, WAL and SHM, never traverse the mount.
    for file in "$DATABASE_PATH" "$DATABASE_PATH-wal" "$DATABASE_PATH-shm"; do
      if [ -f "$file" ] && [ ! -L "$file" ]; then
        chown node:node "$file"
        chmod 600 "$file"
      fi
    done
  fi
  if [ "${BASTION_BROWSER_ENABLED:-false}" = true ] && [ "${BASTION_RUN_MODE:-}" = stack ] &&
     [ "$#" -eq 2 ] && [ "$1" = node ] && [ "$2" = scripts/start-stack.mjs ]; then
    profile_root=/app/data/.bastion-browser
    if [ -L /app/data ] || [ -L "$profile_root" ]; then
      echo 'Bastion Browser profile volume must be a real directory' >&2
      exit 1
    fi
    if [ ! -d "$profile_root" ]; then mkdir -m 700 "$profile_root"; fi
    chown bastion-browser:bastion-browser "$profile_root"
    chmod 700 "$profile_root"
    if [ -d /app/data/backups ] && [ ! -L /app/data/backups ]; then chmod 700 /app/data/backups; fi
    chmod 711 /app/data
    exec "$@"
  fi
  if [ "${DATABASE_PATH%/*}" = /app/data ]; then chmod 700 /app/data; fi
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
