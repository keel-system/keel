import pc from 'picocolors';
import { digestRecordings } from '../lib/digest.js';

/** `keel-recover digest <legacy>`: las grabaciones en una línea por paso y por efecto, para leer en vez del JSON crudo. */
export function digest(legacy, options) {
  try {
    const rounds = options.rounds ? String(options.rounds).split(',').map((r) => r.trim()).filter(Boolean) : null;
    process.stdout.write(digestRecordings(legacy, { rounds, width: Number(options.width) }));
  } catch (err) {
    console.error(pc.red(`✗ ${err.message}`));
    process.exit(1);
  }
}
