#!/usr/bin/env bash
# Lanza UNA red de Keel dentro de un sandbox de la nube. Lo sube y lo ejecuta scripts/cloud-runs/nets.js; no está
# pensado para lanzarlo a mano.
#
#   bash run-net.sh <orden en base64>
#
# Espera en ~/workspace keel-system.tgz, el árbol de trabajo del host (también lo no commiteado), y green-caches.tgz,
# las cachés de verdes de las redes en Linux. Las toolchains y las cachés de descargas las trae la plantilla
# `full` (cloud-runs.js template build --tech full).
#
# Deja en ~/workspace:
#   net.log                 la salida de la red
#   net.start / net.end     inicio y fin en UTC; net.exit, su código de salida
#   resources.log           una muestra por minuto: memoria usada (MB) y carga
#   setup.log               la salida de este script
set -euo pipefail

COMMAND="$(echo "${1:?falta la orden en base64}" | base64 -d)"
WORKSPACE="$HOME/workspace"
cd "$WORKSPACE"
exec > >(tee -a "$WORKSPACE/setup.log") 2>&1
step() { echo; echo "== $(date -u +%H:%M:%S) $*"; }

step "árbol de keel-system"
rm -rf keel-system && mkdir keel-system && tar -xzf keel-system.tgz -C keel-system
cd keel-system
step "dependencias (npm ci, con la caché de la plantilla)"
npm ci --no-audit --no-fund --prefer-offline >/dev/null
# Las cachés de verdes de los sandboxes (green-caches.tgz, node_modules/.cache/keel-*): después de `npm ci`, que vacía
# node_modules.
if [ -f "$WORKSPACE/green-caches.tgz" ]; then tar -xzf "$WORKSPACE/green-caches.tgz"; fi

# El mongod embebido del perfil `test` de keel-spring documental (nets.js, EMBEDDED_MONGO_NETS): el proxy del sandbox
# corta fastdl.mongodb.org, así que se sube y aquí se deja donde flapdoodle lo busca (lib/embedded-mongo.js).
if [ -f "$WORKSPACE/embedmongo-archive.tgz" ] && [ -f "$WORKSPACE/embedmongo.path" ]; then
  target="$HOME/.embedmongo/$(cat "$WORKSPACE/embedmongo.path")"
  mkdir -p "$(dirname "$target")"
  cp "$WORKSPACE/embedmongo-archive.tgz" "$target"
fi

# El Docker de la microVM: los scripts de check lo eligen con esta variable. El archivo que carga CADA bash (BASH_ENV)
# la exportaba a secas y pisaba la de quien lanza el bash (el stub de kcadm de la prueba de init-keycloak.sh): en las
# plantillas ya guardadas se reescribe como default.
if [ -f /etc/sandbox-persistent.sh ]; then
  sudo sed -i 's/^export CONTAINER_RUNTIME=docker$/export CONTAINER_RUNTIME="${CONTAINER_RUNTIME:-docker}"/' /etc/sandbox-persistent.sh
fi
export CONTAINER_RUNTIME=docker
# En el sandbox /tmp es un tmpfs de la mitad de la RAM: los proyectos que generan las redes (tmpDir() cuelga de
# os.tmpdir()) gastaban memoria y lo llenaban (medido el 2026-12-08: cs-check --fixtures, «No space left on device» a
# 816 de 828 ensamblados y 14,5 GB de pico en large). En el disco del sandbox, no.
export TMPDIR="$WORKSPACE/tmp"
mkdir -p "$TMPDIR"

step "muestreo de recursos (cada 60 s en resources.log)"
setsid nohup bash -c 'while true; do
  echo "$(date -u +%FT%TZ) $(free -m | awk "/^Mem:/{print \$3}") $(cut -d" " -f1 /proc/loadavg)"
  sleep 60
done' > "$WORKSPACE/resources.log" 2>/dev/null < /dev/null & disown

step "red: $COMMAND"
date -u +%FT%TZ > "$WORKSPACE/net.start"
printf '%s\n' "$COMMAND" > "$WORKSPACE/net.command"
# setsid + nohup: la red sobrevive al cierre de la sesión de `sbx exec` que la lanzó. La orden se lee de net.command
# para no reinterpretar sus comillas.
setsid nohup bash -lc "cd '$WORKSPACE/keel-system' && export CONTAINER_RUNTIME=docker TMPDIR='$TMPDIR' && bash '$WORKSPACE/net.command' \
    > '$WORKSPACE/net.log' 2>&1; echo \$? > '$WORKSPACE/net.exit'; date -u +%FT%TZ > '$WORKSPACE/net.end'" \
  > /dev/null 2>&1 < /dev/null & disown
sleep 2
echo "red en marcha"
