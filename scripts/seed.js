'use strict';
/* Crée le premier compte (direction pédagogique) : node scripts/seed.js DAP-01 "MotDePasse" "Nom affiché"
   Option --demo : crée aussi des comptes de démonstration (mot de passe "demo-ensmr"), à ne PAS utiliser en production. */
const { init, db, hashPw, newSalt } = require('../lib/core');
(async () => {
  await init(); const [login, pw, name] = process.argv.slice(2).filter(a => !a.startsWith('--')), demo = process.argv.includes('--demo');
  if (!login || !pw || pw.length < 8) { console.error('Usage : node scripts/seed.js IDENTIFIANT "MotDePasse (8 caractères min.)" "Nom affiché" [--demo]'); process.exit(1); }
  const add = async (l, n, role, dep, ref, p, must) => { const s = newSalt(); await db().execute({ sql: 'INSERT INTO users (login,name,role,dep,ref,hash,salt,must,created) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(login) DO UPDATE SET hash=excluded.hash, salt=excluded.salt, name=excluded.name', args: [l.toUpperCase(), n, role, dep, ref, hashPw(p, s), s, must, Date.now()] }); console.log('Compte prêt :', l.toUpperCase(), '(' + role + ')'); };
  await add(login, name || 'Direction pédagogique', 'adm', null, login.toUpperCase(), pw, 0);
  if (demo) { const d = 'demo-ensmr'; await add('P-0142', 'Pr. Démo', 'prof', 'Informatique', 'P-0142', d, 0); await add('CH-INFO', 'Chef du département Informatique', 'chef', 'Informatique', 'CH-INFO', d, 0); await add('E-2613', 'Étudiant démo', 'etu', null, 's12', d, 0); }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
