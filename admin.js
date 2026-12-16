// Manage licence keys from the command line.
//   npm run key -- create jane@example.com "Toolbelt bonus"
//   npm run key -- list
//   npm run key -- disable LL-XXXX-XXXX-XXXX
//   npm run key -- enable  LL-XXXX-XXXX-XXXX
import 'dotenv/config';
import { db, createLicence, setActiveByKey } from './db.js';
import { newSetupCode } from './config.js';

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'setup-code') {
  const c = newSetupCode();
  console.log('\n  Your setup code is:  ' + c.slice(0, 4) + '-' + c.slice(4) + '\n  It works for 3 hours. Go to your website /setup and type it in.\n');
} else if (cmd === 'create') {
  const l = createLicence({ email: a || null, note: b || 'manual' });
  console.log(`Created key ${l.key}${l.email ? ' for ' + l.email : ''}`);
} else if (cmd === 'list') {
  console.table(db.prepare('SELECT key, email, active, note, created_at FROM licences ORDER BY created_at DESC').all());
} else if (cmd === 'disable' || cmd === 'enable') {
  const r = setActiveByKey(String(a).toUpperCase(), cmd === 'enable');
  console.log(r.changes ? `${cmd}d ${a}` : 'Key not found');
} else {
  console.log('Commands: setup-code | create [email] [note] | list | disable KEY | enable KEY');
}
