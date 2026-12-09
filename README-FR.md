# e-ENSMR — version serveur (comptes, base de données, plusieurs utilisateurs)

Une seule application, deux façons de l'utiliser :

| Mode | Pour quoi faire | Base de données |
|---|---|---|
| **A. Sur votre PC + ngrok** | Essais avec quelques collègues, dès aujourd'hui | Fichier local `data/ensmr.db` |
| **B. Vercel + Turso** | Pilote réel, accessible en permanence | Base hébergée Turso (gratuite pour démarrer) |

Chaque utilisateur a son compte (enseignant, chef de département, direction pédagogique, étudiant). Les droits sont **vérifiés par le serveur** : un étudiant ne reçoit que ses propres données ; un enseignant ne modifie que ses éléments ; un chef ne gère que son département.

---

## A. Essai sur votre PC avec ngrok (15 minutes)

1. Installer **Node.js 20 ou plus** (nodejs.org).
2. Dans ce dossier : `npm install`
3. Créer le premier compte de la direction (et, pour essayer, des comptes de démonstration) :
   ```
   node scripts/seed.js DAP-01 "UnMotDePasseSolide" "Direction" --demo
   ```
   Sans `--demo`, seul le compte de direction est créé. Avec `--demo`, 3 comptes d'essai sont ajoutés (P-0142 enseignant, CH-INFO chef, E-2613 étudiant, mot de passe `demo-ensmr`). **Supprimez-les avant le vrai pilote.**
4. Lancer : `SESSION_SECRET="une-longue-phrase-secrete-au-hasard" npm start` (Windows PowerShell : `$env:SESSION_SECRET="…"; npm start`)
5. Ouvrir http://localhost:3000 et se connecter.
6. Pour que les collègues y accèdent : installer ngrok, puis `ngrok http 3000`. Donnez l'adresse `https://….ngrok-free.app` affichée. Le PC doit rester allumé.

## B. Déploiement sur Vercel + Turso

### 1. Base de données Turso
1. Créer un compte sur turso.tech, installer la ligne de commande `turso`.
2. `turso db create ensmr`
3. `turso db show ensmr --url` → c'est `TURSO_DATABASE_URL`
4. `turso db tokens create ensmr` → c'est `TURSO_AUTH_TOKEN`

### 2. Vercel
1. Mettre ce dossier dans un dépôt GitHub (le `.gitignore` exclut déjà `node_modules` et `data/`), puis sur vercel.com : *Add New → Project → Import*. (Ou installer la CLI : `npm i -g vercel` puis `vercel` dans ce dossier.)
2. Dans *Settings → Environment Variables*, ajouter :
   - `SESSION_SECRET` : une longue phrase aléatoire (32 caractères minimum)
   - `TURSO_DATABASE_URL`
   - `TURSO_AUTH_TOKEN`
3. Déployer (*Deploy*). Vous obtenez `https://votre-projet.vercel.app`.

### 3. Premier compte de la direction (méthode la plus simple, sans terminal)
Ajoutez sur Vercel la variable `SETUP_KEY` (une longue phrase secrète), redéployez, puis ouvrez le site : un écran « Première installation » apparaît tant qu'aucun compte n'existe. Entrez la clé, choisissez l'identifiant et le mot de passe de la direction. L'écran disparaît ensuite ; supprimez `SETUP_KEY` de Vercel.

### 3 bis. Autre méthode : en ligne de commande
Depuis votre PC, dans ce dossier, avec les mêmes variables Turso :
```
TURSO_DATABASE_URL="libsql://…" TURSO_AUTH_TOKEN="…" node scripts/seed.js DAP-01 "UnMotDePasseSolide" "Direction"
```
(PowerShell : définir d'abord `$env:TURSO_DATABASE_URL=…` et `$env:TURSO_AUTH_TOKEN=…`.) Les tables sont créées automatiquement.

---

## Première utilisation (dans l'ordre)

1. **Direction (DAP-01)** : se connecter, changer le mot de passe (*Mon compte*).
2. **Calendrier** : vérifier/modifier les dates de l'année.
3. **Étudiants** : créer les classes et importer les listes (Excel). Puis **Comptes → Créer les comptes étudiants** : un fichier Excel est téléchargé avec les mots de passe initiaux à remettre aux étudiants (identifiant = matricule). Ils doivent le changer à la première connexion.
4. **Comptes → Comptes du personnel** : importer un fichier ou coller des lignes `role;identifiant;nom;departement;motdepasse` (rôles : `prof`, `chef`, `adm`). Mot de passe vide = généré, et fourni dans le fichier Excel téléchargé.
5. **Éléments** : la direction ajoute le catalogue et le répartit par département (glisser-déposer).
6. **Chef de département** : affecte les éléments aux enseignants, gère les salles et génère les emplois du temps.
7. **Enseignants** : saisissent leurs disponibilités, séances, notes, appel (manuel / QR / les deux).
8. Mot de passe oublié : Direction → *Comptes → Réinitialiser le mot de passe*.

Si vous voulez juste tester sans rien saisir : sur la page *Comptes*, base vide, bouton **Charger les données de démonstration**.

---

## Sécurité et données personnelles

- Mots de passe hachés (scrypt), jamais stockés en clair. Cookie de session signé, `HttpOnly`. Blocage temporaire après 8 essais ratés.
- **Toujours utiliser HTTPS** (Vercel et ngrok le fournissent).
- Les données d'étudiants (notes, absences, sanctions) sont sensibles : limitez les comptes de direction, changez les mots de passe initiaux, et vérifiez avec l'administration de l'école le cadre légal applicable (loi 09-08 au Maroc, déclaration CNDP) avant un usage réel.
- Les droits d'écriture : la direction peut charger ou corriger toutes les données ; elle n'a pas d'interface pour modifier les notes d'un enseignant, mais le serveur l'autorise (utile pour reprise de données). Dites-moi si vous préférez l'interdire.
- Faire des **sauvegardes** : page *Comptes → Sauvegarde* (téléchargement d'un fichier JSON de toutes les données, restauration possible). En plus : Turso permet `turso db shell ensmr .dump > sauvegarde.sql` ; en local, copier `data/ensmr.db`.

## Limites à connaître

- Vercel *Hobby* (gratuit) est réservé à un usage **non commercial** ; pour un établissement, vérifiez que votre usage est conforme ou passez au plan Pro.
- La synchronisation se fait toutes les ~8 secondes (appel QR : ~1,2 s). Deux personnes qui modifient *exactement le même élément* au même instant : la dernière modification gagne.
- Si une page est en cours de saisie, elle n'est pas rafraîchie automatiquement pour ne pas vous faire perdre ce que vous tapez.
- Pas d'envoi d'e-mails ni de SMS (identifiants remis en main propre ou via fichier Excel).
- Le chapitre IV du règlement (stages, PFE, double diplôme, césure) n'est pas encore géré.
