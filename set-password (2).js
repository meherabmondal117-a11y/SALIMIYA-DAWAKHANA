'use strict';
// Usage: node set-password.js   (typed password is hidden; only its scrypt hash is stored)
const readline = require('node:readline');
const { setAdminPassword } = require('./lib/core');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
let muted = false;
const write = rl._writeToOutput.bind(rl);
rl._writeToOutput = (s) => { if (!muted) write(s); };
rl.question('New admin locker password: ', (pw) => {
  muted = false; rl.close(); process.stdout.write('\n');
  try { setAdminPassword(pw); console.log('Password saved. All sessions and login locks cleared.'); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
});
muted = true;
