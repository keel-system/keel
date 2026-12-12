// La LECTURA de un bucket privado (G140, tanda 1 de file-vault, 2026-12-11): el puerto FileStorage solo pide `download` y
// `signedUrl` si alguna operación devuelve un `file` de un bucket privado (`readsPrivateBucket` del modelo). La única fixture
// con bucket privado, asset-vault, solo lo escribe; este sujeto le añade una operación que devuelve el archivo, para que
// esas ramas de los cuatro generadores sigan compilándose.

function exposeDownload(layers) {
  layers['use-cases'].operations.downloadAsset = {
    description: 'Devuelve el binario custodiado de un archivo.',
    kind: 'query',
    input: { fields: { id: { type: 'uuid', required: true } } },
    output: { fields: { content: { type: 'file', bucket: 'assetBinaries', required: true } } },
    errors: [
      { code: 'ASSET_NOT_FOUND', when: 'No existe un archivo con ese id, o su binario ya no está en el bucket.', http: 404 }
    ]
  };
  layers.api.endpoints.downloadAsset = { method: 'GET', path: '/assets/{id}/content' };
}

export const PRIVATE_READ_DESIGNS = [{ name: 'asset-vault-download', from: 'asset-vault', mutate: exposeDownload }];
