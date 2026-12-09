'use strict';
/* Génère init.sql (tables + compte de la direction) à coller dans la console SQL de Turso.
   node scripts/make-sql.js DAP-01 "MotDePasseTemporaire" "Direction" > init.sql */
const { SCHEMA, hashPw, newSalt } = require('../lib/core');
const [login, pw, name] = process.argv.slice(2);
if (!login || !pw || pw.length < 8) { console.error('Usage : node scripts/make-sql.js IDENTIFIANT "MotDePasse (8 car. min.)" "Nom"'); process.exit(1); }
const q = x => "'" + String(x).replace(/'/g, "''") + "'", salt = newSalt();
const out = SCHEMA.map(s => s + ';');
out.push(`INSERT OR IGNORE INTO users (login,name,role,dep,ref,hash,salt,must,created) VALUES (${q(login.toUpperCase())},${q(name || 'Direction pédagogique')},'adm',NULL,${q(login.toUpperCase())},${q(hashPw(pw, salt))},${q(salt)},1,${Date.now()});`);
console.log(out.join('\n'));
