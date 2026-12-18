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
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
