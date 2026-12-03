# Kora Jarvis

Assistant personnel **privé** : chat IA (style Claude/ChatGPT), réponses automatiques à tes contacts autorisés (WhatsApp, Messenger, SMS…), tâches, règles, mémoire. Une seule instance, un compte propriétaire, quelques invités, données séparées par utilisateur.

```
Téléphone (APK Capacitor)  ──►  Backend Node (Render)  ──►  Supabase (base + comptes)
        │  lit les notifications         │  clés IA cachées          Cloudflare R2 (fichiers)
        └─ répond via la notification    └─ Groq · Gemini · OpenRouter · LLM7 (choix auto + secours)
```

* **Code** : GitHub · **Backend + interface web** : Render · **Base de données** : Supabase · **Fichiers** : Cloudflare R2 · **APK** : GitHub Actions.
* Le backend n'a aucune dépendance npm. Aucune clé n'est jamais dans l'interface.

## 1. Supabase

1. Crée un projet. Dans **SQL Editor**, colle tout `supabase/schema.sql` et exécute.
2. **Authentication → Providers → Email** : désactive *Allow new users to sign up* (accès sur invitation seulement).
3. **Authentication → Users → Add user** : crée **ton** compte en premier. Le premier compte créé devient automatiquement **administrateur**. Les invités se créent ensuite dans l'app (Réglages → Administration).
4. **Settings → API** : note `URL`, `anon` et `service_role` (cette dernière ne va que sur Render).

## 2. Cloudflare R2 (optionnel, pour joindre des fichiers)

Crée un bucket, une clé API R2 (lecture/écriture), puis dans le bucket **Settings → CORS** :

```json
[{"AllowedOrigins":["https://kora-jarvice.onrender.com","https://localhost"],"AllowedMethods":["PUT","GET"],"AllowedHeaders":["*"],"MaxAgeSeconds":3600}]
```

Sans R2, le trombone est simplement masqué.

## 3. Render

Nouveau **Web Service** depuis ton dépôt GitHub (`render.yaml` est lu automatiquement). Renseigne dans *Environment* les variables listées dans `.env.example` (Supabase, au moins une clé IA, R2 si utilisé). Santé : `/api/health`.

## 4. APK Android (GitHub Actions)

1. Dans GitHub : *Settings → Secrets and variables → Actions → Variables* : `KORA_API_URL` = l'URL Render (par défaut `https://kora-jarvice.onrender.com`).
2. *Actions → Build APK Android → Run workflow*. L'APK est dans les *Artifacts* (`kora-apk`).
3. Installe-le (autoriser les sources inconnues).

### Premier lancement sur le téléphone

1. Connecte-toi, puis **Réglages → Autorisations Android** : accorde *Accès aux notifications*, *Superposition*, *Contacts*, *Micro*, *Notifications*, *Batterie sans restriction* (indispensable sur Xiaomi/Tecno/Infinix/Samsung pour que le service ne soit pas tué).
2. **Réglages → Appareils → Connecter ce téléphone** (crée un jeton qui ne sert **qu'à la réponse automatique**).
3. Active le *Service d'arrière-plan* (et la bulle si tu veux), puis **Réponse automatique**.
4. **Contacts** : ajoute ou importe les personnes autorisées. Kora ne répond **jamais** à un contact non autorisé, ni dans les groupes.

## 5. Libérer de l'espace

**Réglages → Données & stockage** : voir ce qui est stocké, vider l'historique des réponses auto, les tâches terminées, les conversations (les fichiers R2 joints sont supprimés aussi). Tu peux aussi choisir une **suppression automatique** (30 j / 90 j / 6 mois) : un nettoyage tourne chaque jour sur le serveur. Tes règles, souvenirs et contacts ne sont jamais effacés par ces actions. Secours en SQL : `select public.purge_user_data('<user_id>', 30);`.

## Développer en local

```bash
node scripts/demo.js      # interface complète avec faux Supabase + faux IA, http://localhost:8787
npm test                  # 37 tests (API, isolation des utilisateurs, SigV4 R2, Markdown, purge)
npm run check             # syntaxe de tout le JS
```

Mode Zen / animation à venir : le calque `#flux` et la classe `html.zen` sont prêts pour l'animation des flux lumineux.

## À savoir (limites honnêtes)

* **Non testé en réel ici** : Supabase, Groq/Gemini/OpenRouter/LLM7, R2, Render et la compilation de l'APK n'ont pas pu être exécutés dans mon environnement. Le backend est testé contre des simulateurs ; le SQL n'a pas été joué sur un vrai Postgres ; le code Java a seulement été vérifié syntaxiquement. Attends-toi à quelques ajustements au premier vrai déploiement.
* **Noms de modèles** (`GROQ_MODEL`, `GEMINI_MODEL`…) : vérifie-les chez chaque fournisseur, ils changent souvent.
* **Render gratuit s'endort** après ~15 min : la première réponse automatique peut avoir 30–60 s de retard. `KEEP_AWAKE=true` auto-ping le serveur (ou utilise un pinger externe).
* **Confidentialité** : le texte des messages reçus est envoyé aux fournisseurs IA. La mémoire personnelle n'est jamais utilisée dans les réponses aux contacts.
* Les règles d'horaire (« pas avant 8h ») sont appliquées par l'IA au mieux, pas de façon garantie.
* Android peut restreindre l'écoute des notifications selon la marque : garde l'optimisation batterie désactivée.
* La police Exo 2 n'est pas embarquée (polices système utilisées) ; tu peux l'ajouter dans `frontend/css/`.


## Structure du projet

* `backend/` : serveur Node.js (routes, IA, Supabase, R2)
* `frontend/` : interface web (HTML/CSS/JS)
* `android-plugin/` : code natif Android (notifications, réponses auto)
* `supabase/` : schéma SQL
* `.github/` : build de l'APK
