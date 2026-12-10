// Los diseños DERIVADOS con los que se mide la escritura condicional (DSL 2.25, api.concurrency) en los cuatro
// generadores, el mismo patrón que finder-designs.js. Sujeto: catalog-extended, cuya raíz Product tiene versión (el
// default `all`), una lectura que da el ETag (getProductBySlug) y dos escrituras que la devuelven (updateProduct por
// PATCH y retireProduct, una transición). En relacional y en documental, para que db-check y doc-check midan el MISMO
// diseño (CW-1 a CW-5 en las dos ramas).
//
// Mientras la fixture no declare `concurrency` (los generadores la rechazan en su frontera hasta su incremento), estos
// son los sujetos.

// G116 (tanda de policy-drafts, 2026-12-10): un borrado condicional de la raíz, para medir CW-13 (la carrera entre la
// carga y el borrado) en relacional y en documental.
const withConcurrency = (layers) => {
  layers['use-cases'].operations.deleteProduct = {
    description: 'Borra un producto del catálogo, si nadie lo ha cambiado desde que se leyó.',
    kind: 'command',
    input: { fields: { id: { type: 'uuid', required: true } } },
    output: 'void',
    errors: [{ code: 'PRODUCT_NOT_FOUND', when: 'No existe un producto con ese id.', http: 404 }]
  };
  layers.api.endpoints.deleteProduct = { method: 'DELETE', path: '/products/{id}', successStatus: 204 };
  layers.api.concurrency = { conditionalWrites: 'required', operations: ['updateProduct', 'retireProduct', 'deleteProduct'] };
};

export const CONDITIONAL_WRITE_DESIGNS = [
  { name: 'catalog-conditional', from: 'catalog-extended', mutate: withConcurrency },
  // Con seguridad y CORS (CW-9: ETag expuesto) y un id de texto: updateProduct sobre ProductInfo, leído por getProduct.
  {
    name: 'shop-conditional',
    from: 'shop-api',
    mutate(layers) {
      layers.api.concurrency = { conditionalWrites: 'required', operations: ['updateProduct'] };
    }
  },
  {
    name: 'catalog-conditional-mongo',
    from: 'catalog-extended',
    mutate(layers) {
      withConcurrency(layers);
      layers.persistence.default = { ...layers.persistence.default, model: 'document' };
    }
  }
];
