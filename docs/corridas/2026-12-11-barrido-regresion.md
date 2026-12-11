# Barrido de regresión tras G120-G136 (2026-12-11)

Tres sondas que llevaban días sin correr, con los generadores en `a8fb0829`, cuatro corridas cada una (`claude-sonnet-5-5`, small). Un `corrida-classifier` por sonda.

| Sonda (lote) | Mecanismo | Matriz | Huella (spring / nest / dotnet / go) | audit sin declarar | Min de reloj |
|---|---|---|---|---|---|
| job-dispatch-cycles (`20261211-1228`) | cronómetro, reclamo y rescate | 4×12/12 | 5 / 6 / 6 / 6 | 0 | 4-8,4 |
| profile-directory (`20261211-1231`) | ciclo de vida del dato, historial, `ownership` | 4×37/37 | 6 / 7 / 7 / 7 | 0 | 3,9-5,8 |
| title-search (`20261211-1233`) | búsqueda (`in`, `ne`, `sortable`, sombras plegadas) | 4×16/16 | 3 / 4 / 4 / 4 | 0 | 2,8-3,6 |

**Ninguna regresión ni hueco nuevo del generador.** Los 65 reescritos son TODO legítimos (más la sección de despliegue del README, que keel-spring emite en build y los otros tres dejan al agente: de ahí la huella de una menos). Se ven funcionando G124 (`utf8mb4_0900_bin` en las baselines de MySQL), G129 (los agentes usan el id de build sin decidir nada) y G131 (keel-go estampa `createdAt`). G127 y G132-G136 no los ejercitan estos diseños.

Apuntes de los clasificadores, sin G:
- **`validate-infra.sh` en frío en la nube**: con Keycloak (unos 25 s en arrancar), spring/MySQL falló el primer intento y go tuvo que subir `KEEL_CHECK_RETRIES`/`KEEL_CHECK_DELAY`. Candidato a revisar los reintentos por defecto de `gen/infra-scripts.js`.
- **Prosa de job-dispatch-cycles**: «El reloj» de `validation-scenarios.md` dice que el escenario «nunca llama a nada para dispararlo», y el arnés de los cuatro ofrece `fireTimer`/`fireSchedule` (spring, nest y go lo usan; dotnet espera al cron). Es de la sonda, en keel-probes.
- Errata de G129 corregida: con un solo campo, la nota concuerda en singular.
- En profile-directory, keel-spring lanza los errores con mensajes en inglés y los otros tres con el `when` del diseño; el diseño no fija el `message`.
