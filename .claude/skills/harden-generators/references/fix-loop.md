# Arreglar un hueco del generador (uno por vez, secuencial desde main)

1. **Dónde va.** La tabla «Dónde se añade cada cosa» de `CLAUDE.md` (con la receta entera de cada fila larga en el ancla de `docs/donde-se-anade/` que enlaza) nombra los archivos y la regla de `.claude/rules/` que lleva el razonamiento. Lo que decide QUÉ se genera es neutral (`packages/keel-core/src/lib/gen/`); cada generador solo pone su lenguaje. Si el hueco está en los cuatro, el arreglo empieza en keel-core.
2. **Un sujeto que lo reproduzca.** Si ninguna fixture ni sujeto tiene la forma, un `*-designs.js` en `keel-core/test/helpers/` registrado en `subjects.js`: entra solo en la red de compilación de los cuatro.
3. **El arreglo y su prueba** en cada generador, con paridad contra los otros (los `*-parity.test.js`).
4. **El sabotaje.** Rompe lo emitido conservando la forma y tiene que caer en EXACTAMENTE sus casos (`--sabotage=<id>` de la red que lo mide). Sin sabotaje medido, el arreglo no está hecho.
5. **Verificar en la nube, en paralelo** (sin tokens; las redes del generador tocado y la de tipos):

   ```bash
   node scripts/cloud-runs/nets.js run --nets "keel-<t>:test;keel-<t>:<red>;keel-<t>:<red> --sabotage=<id>"
   node scripts/cloud-runs/nets.js run --group typecheck
   node scripts/cloud-runs/nets.js run --group live:<t>          # si tocó persistencia, mensajería, seguridad…
   ```

   `nets.js` envía el árbol de trabajo (no hace falta commitear antes) y, si la red de tipos pasa entera, escribe su fila en `docs/redes/estado.json`, solo si lo que juzga no cambió desde el envío.
6. **`npm test` del paquete en Windows** (desde Git Bash: desde PowerShell las pruebas que ejecutan bash dan falsos rojos). Es la referencia para lo que depende del sistema.
7. **Commit** con el G en el mensaje (`fix(<paquetes>): … (G<n>)`), con `docs/redes/estado.json` si cambió. El G se marca hecho en el plan, con la red y el sabotaje que lo miden.

Lo que mide una red en Linux y Windows se salta («no medido» en su salida) solo se juzga en la nube: el paso de SIGTERM de `ts-check`, `cs-check` y `go-check` es el primer ejemplo (G65).
