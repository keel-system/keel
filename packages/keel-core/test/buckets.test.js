import test from 'node:test';
import assert from 'node:assert/strict';


// G143 (tanda 1 de file-vault, 2026-12-11): la nota de la subida nombra el constructor del 413, como el del 415.
test('G143: la nota de la subida dice con qué se lanza el 413', async () => {
  const { uploadNotes } = await import('../src/lib/gen/buckets.js');
  const model = { storage: { buckets: [{ name: 'files', maxSizeMb: 1, allowedContentTypes: ['application/pdf'] }] } };
  const operation = { bodyFields: [{ kind: 'fileUpload', name: 'file', bucket: 'files' }] };
  const [note] = uploadNotes(model, operation, { sizeCode: 'FILE_TOO_LARGE', sizeError: 'new FileTooLarge()', names: { policies: 'p', forBucket: 'f', constant: (n) => n, allowsSize: 'allowsSize', allowsContent: 'allowsContent' } });
  assert.match(note, /→ FILE_TOO_LARGE \(413\) si no cabe, con new FileTooLarge\(\)\./);
});
