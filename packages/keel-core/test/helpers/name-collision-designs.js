// Una raíz cuyo nombre es el de un tipo del driver o de la plataforma (G165, gemela file-vault-mongo, 2026-12-14): la raíz
// `Document` chocaba en keel-nest con el `Document` de mongodb, que el adaptador documental importa, y no compilaba (el
// agente renombró el import a mano sin declararlo). Ninguna fixture tiene una raíz así; el sujeto es job-dispatch con su
// raíz `Job` renombrada a `Document`, en los dos modelos.

function renameJobToDocument(layers) {
  const renamed = JSON.parse(JSON.stringify(layers).replace(/\bJob\b/g, 'Document').replace(/\bjob\b/g, 'document'));
  for (const key of Object.keys(layers)) delete layers[key];
  Object.assign(layers, renamed);
}

export const NAME_COLLISION_DESIGNS = [
  { name: 'dispatch-document-root', from: 'job-dispatch', mutate: renameJobToDocument },
  { name: 'dispatch-document-root-mongo', from: 'job-dispatch-mongo', mutate: renameJobToDocument }
];
