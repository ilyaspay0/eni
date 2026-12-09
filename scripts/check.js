'use strict';
/* Diagnostic de connexion Turso : node scripts/check.js */
(async () => {
  const url = process.env.TURSO_DATABASE_URL || '', tok = process.env.TURSO_AUTH_TOKEN || '';
  console.log('URL définie      :', url ? 'oui' : 'NON');
  console.log('Début de l’URL   :', JSON.stringify(url.slice(0, 40)), '… longueur', url.length);
  console.log('Jeton défini     :', tok ? 'oui' : 'NON', '· longueur', tok.length, '· commence par', JSON.stringify(tok.slice(0, 6)), '· guillemets/espaces dans le jeton :', /["'\s]/.test(tok) ? 'OUI (problème)' : 'non');
  if (!url) return console.log('\nTURSO_DATABASE_URL est vide : définissez-la avant de lancer le script.');
  const https = url.replace(/^libsql:\/\//, 'https://').replace(/^wss?:\/\//, 'https://').trim();
  try {
    const r = await fetch(https.replace(/\/+$/, '') + '/v2/pipeline', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok.trim() }, body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql: 'SELECT 1 AS ok' } }, { type: 'close' }] }) });
    const t = await r.text();
    console.log('\nRéponse de Turso : HTTP', r.status);
    console.log(t.slice(0, 600));
    console.log(r.ok ? '\n=> La connexion fonctionne.' : '\n=> Turso refuse la requête : le message ci-dessus donne la raison.');
  } catch (e) { console.log('\nImpossible de joindre Turso :', e.message, e.cause ? '(' + (e.cause.code || e.cause.message) + ')' : ''); }
})();
