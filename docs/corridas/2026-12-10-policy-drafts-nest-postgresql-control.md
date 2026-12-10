# Sonda `policy-drafts`: control de G116 (nest-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G116 (el borrado condicional con la versión cargada) |
| Generador | `keel-nest@0.3.0` en `1fdf688a` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | OK (12 declarados; el script dice 29, G117) |
| Huella del agente | 6 reescritos de 157; `audit` sin nada sin declarar |
| Clasificación de la huella | 5 TODO · 1 ampliado · 0 generador en el código (G117 en el recuento del arnés) · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 16 k / 881 k, 14 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `policy-drafts-20261210-1315`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- Control de G116: los cuatro agentes cargan con `loadExpecting` y borran con `deleteLoaded`, sin comparar versiones a mano. El adaptador emitido hace la valla con la versión cargada en la misma transacción que el `deleteById`, y el gate `check-conditional-writes.sh` lo vio en verde («✓ deleteDraft borra con deleteLoaded»). FL-DRF-003 y FL-DRF-003-B en OK.
- Ningún hueco nuevo del generador en el código emitido. Vuelven las notas conocidas: el TODO de la factory pide fijar los campos `generated` que build ya rellena (y los cuatro agentes repiten `updatedAt` en `edit`, cosa que sobra con la auditoría); la nota «sin cabecera» con `required`; y en go, la conversión de `*int64` a `int64`.
- **Candidato G117 (arnés, recuento)**: el agente de nest puso a sus casos de rechazo 400 (un `it.each` del punto 6 de la checklist) los ids inventados `FL-DRF-001-V` y `FL-DRF-002-V`, y `score-scenarios.sh` los cuenta: da 29 escenarios donde el diseño declara 12. Dos piezas: la pertenencia por prefijo (`"$declared_id"-*` en `keel-core/gen/junit-scoring.js`) acepta un sufijo inventado, y `RESULTADO` cuenta testcases y no ids distintos (`integration-tests.js` de cada generador). El veredicto no cambia: los 12 ids declarados están en OK. La convención tampoco dice con qué id van los casos de rechazo.
- Para arbitrar, sin escenario que lo mida: `deleteLoaded` da 409 y no 404 si la fila desaparece entre la carga y el borrado; varios casos de rechazo de nest afirman 400 para un texto en blanco que el diseño no declara.
