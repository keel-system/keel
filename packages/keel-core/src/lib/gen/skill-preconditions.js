// Las precondiciones de la skill del proyecto generado que dicen lo mismo en los cuatro generadores.
//
// G43 (corridas de control notifications-spring y notifications-nest del plan de robustez, 2026-12-05): la skill pedía
// comprobar que «esta raíz es un repo git», y dentro del workspace de diseño eso pasa siempre — el proyecto vive en
// `services/<servicio>-<tech>/`, el repo del workspace ignora `services/` y `git status` responde igual. Los commits y el
// `git diff` del pipeline caían entonces en otro repo o no veían nada, y el agente acabó haciendo `git init -b main` al
// cerrar. Lo que hay que comprobar no es que haya un repo, sino que esta raíz sea la SUYA: `git rev-parse --show-prefix`
// sale vacío solo en la raíz de un repo (y falla fuera de cualquiera), sin comparar rutas, que en Windows llegan en dos
// formas (`C:/…` de git, `/c/…` de la shell).

/** La precondición del repo git, como frase de la lista «Comprueba solo: …» de la skill. */
export const GIT_ROOT_PRECONDITION =
  'que esta raíz es la raíz de SU propio repo git: `git rev-parse --show-prefix` tiene que salir vacío (si falla, no hay ' +
  'repo; si imprime una ruta, esta raíz está dentro de otro —el del workspace de diseño, que ignora `services/`— y los ' +
  'commits del pipeline caerían allí). En los dos casos, `git init -b main` aquí, antes de empezar';
