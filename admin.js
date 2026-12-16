// Manage licence keys from the command line.
//   npm run key -- create jane@example.com "Toolbelt bonus"
//   npm run key -- list
//   npm run key -- disable LL-XXXX-XXXX-XXXX
//   npm run key -- enable  LL-XXXX-XXXX-XXXX
import 'dotenv/config';
import { db, createLicence, setActiveByKey } from './db.js';

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'create') {
  const l = createLicence({ email: a || null, note: b || 'manual' });
  console.log(`Created key ${l.key}${l.email ? ' for ' + l.email : ''}`);
} else if (cmd === 'list') {
  console.table(db.prepare('SELECT key, email, active, note, created_at FROM licences ORDER BY created_at DESC').all());
} else if (cmd === 'disable' || cmd === 'enable') {
  const r = setActiveByKey(String(a).toUpperCase(), cmd === 'enable');
  console.log(r.changes ? `${cmd}d ${a}` : 'Key not found');
} else {
  console.log('Commands: create [email] [note] | list | disable KEY | enable KEY');
}
