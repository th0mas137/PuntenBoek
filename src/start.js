// Entry point (pm2 / npm start). Checks the Node version before anything loads, then starts the server.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Node.js ${process.versions.node} is too old: puntenboek needs >= 22.13 (built-in SQLite). See README → Requirements.`);
  process.exit(1);
}

// Hide only the "SQLite is an experimental feature" notice; all other warnings are still printed.
// (Done here instead of a --disable-warning flag, so pm2 never fails on an unknown node option.)
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name === 'ExperimentalWarning' && /sqlite/i.test(w.message)) return;
  console.warn(w);
});

await import('./server.js');
