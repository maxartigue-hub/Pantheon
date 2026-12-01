# Catalogue universel de PANTHÉON — collecte automatisée

Ce dossier contient le collecteur qui alimente le **Musée universel** du jeu (onglet Galerie → Musée universel).
Il interroge des sources ouvertes, normalise les fiches, repère les doublons, cherche et vérifie les images,
indexe le tout par morceaux et tient un tableau de suivi. Il tourne seul, par lots, et reprend toujours là où il s’était arrêté.

## Sources

| Source | Méthode | Images affichées | État |
|---|---|---|---|
| **Internet Archive — collections** (musées, art, archéologie, numismatique, photographie…) | API « scrape » par curseur, puis image en meilleure résolution (API metadata) | oui si libres | prête, s’exécute en premier |
| **Internet Archive — illustrations d’ouvrages** (catalogues de musées et de ventes, catalogues raisonnés, histoires de l’art, archéologie… publiés avant 1931) | texte océrisé avec positions (DjVu XML / hOCR) + images des pages (IIIF) : repérage des planches, légende voisine, découpe exacte de l’illustration, rapprochement avec une fiche existante ou nouvelle fiche signalée « d’après la légende » | oui (domaine public) | prête |
| National Gallery of Art (Washington) | jeu de données complet (GitHub, CC0) | oui (accès ouvert CC0) | **importée réellement** |
| New York Public Library — domaine public | jeu de données complet (GitHub) | oui | **importée réellement** |
| Art Institute of Chicago | liste complète (GitHub), puis API pour les dates et images | après passage de l’API | **liste importée réellement** |
| Tate | jeu de données complet (GitHub, CC0) | non (photos CC BY-NC-ND : lien seulement) | **importée réellement** |
| Walters Art Museum | jeu de données complet (GitHub, CC0) | oui (CC0) | **importée réellement** |
| Metropolitan Museum of Art | jeu complet (GitHub, Git LFS) + API pour les images | oui (domaine public) | prête |
| MoMA | jeu complet (GitHub, Git LFS) | non (lien seulement) | prête |
| Base Joconde (musées de France, POP) | export complet data.culture.gouv.fr | lien vers la notice POP | prête |
| Wikidata | SPARQL par type d’œuvre et par période (découpage automatique) | oui après vérification de la licence sur Commons | prête |
| Wikimedia Commons | licence exacte, auteur de la photo, taille réelle | oui si libre | prête |
| Rijksmuseum | OAI-PMH (EDM), sans clé | oui (domaine public) | prête |
| Victoria and Albert Museum | API v2 par tranches d’années | non (lien seulement) | prête |
| SMK — Statens Museum for Kunst | API v1 | oui si domaine public | prête |
| Cleveland Museum of Art, Library of Congress | API | oui si CC0 / libres | prêtes |
| Europeana, Smithsonian | API avec clé gratuite | oui si libres | prêtes, **actives dès qu’une clé est fournie** |
| Google Arts & Culture, Sotheby’s, Christie’s, Bonhams, Drouot, British Museum, Louvre, Prado, Offices, Orsay | — | — | **non branchés** : pas d’API ouverte, conditions qui interdisent la collecte automatisée, ou images non réutilisables |
| Gallica, Paris Musées, Getty, Cooper Hewitt, Minneapolis | — | — | pas encore branchés (réutilisation commerciale payante pour Gallica ; clé pour Paris Musées) |

Après les imports, deux passes travaillent sur le catalogue lui-même :
- **recherche d’images** pour chaque fiche sans image libre : Internet Archive d’abord, puis Wikidata (même numéro d’inventaire et même institution), puis Wikimedia Commons (titre + artiste) ;
- **vérification des images** : chaque image est recontrôlée (existence, type, taille) au moins tous les 180 jours ; une image introuvable deux fois est retirée (et gardée pour mémoire), puis recherchée à nouveau.

## Règles appliquées à chaque fiche

- **Rien n’est inventé.** Une donnée absente reste absente ; le jeu affiche « inconnu ». Dates approximatives : « incertain ». Valeurs différentes selon les sources : « contesté ».
- **Statuts distincts** : *importé* (fiche d’une source ouverte), *identifié* (simple référence, par exemple une carte du jeu, à compléter), *repéré, restant à traiter*.
- **Doublons** : fusion seulement sur des identifiants sûrs (Wikidata, numéro du musée, institution + inventaire). Deux fiches d’une même source sous des numéros différents restent deux objets (panneaux d’un retable, épreuves d’une estampe). Même titre, même artiste et même année dans deux institutions : **signalé, jamais fusionné**. Une carte du jeu n’est complétée par une fiche de musée que si la date concorde et s’il ne s’agit pas d’une estampe ou d’une photographie « d’après » le tableau.
- **Images** : affichées seulement si libres (domaine public, CC0, PDM, CC BY, CC BY-SA, « aucune restriction connue »). Licences non commerciales et images protégées : lien vers la source seulement. Une image trouvée ailleurs n’est associée que si titre, artiste et date (ou institution et numéro d’inventaire) concordent ; la raison est inscrite dans la fiche. Aucune image générée.
- **Illustrations d’ouvrages** : seulement dans des livres publiés avant 1931 (ou déclarés libres) ; la fiche garde l’ouvrage, la page, la légende et la découpe exacte.

## Mise en route sur GitHub (une fois)

1. Dans le dépôt du jeu (`maxartigue-hub/Pantheon`), déposez le dossier `pantheon-catalogue/` et créez le fichier `.github/workflows/catalogue.yml`
   (*Add file → Create new file*, collez son contenu). Le dossier `catalog/` n’est pas nécessaire sur GitHub.
2. Onglet **Actions** : autorisez les workflows si GitHub le demande, puis lancez « Catalogue universel PANTHÉON » (*Run workflow*).
3. Ensuite tout est automatique, toutes les 4 heures. Le catalogue est publié sur la branche `catalogue-data` ; le jeu lit automatiquement la copie la plus récente.
   Le premier passage importe en quelques minutes les jeux de données complets (plus d’un million de fiches avec le Met, MoMA et Joconde).

Facultatif — *Settings → Secrets and variables → Actions* : secrets `EUROPEANA_KEY` (pro.europeana.eu) et `SI_KEY` (api.data.gov) ; variable `CONTACT` (adresse e-mail ajoutée aux requêtes, comme le demandent Wikimedia et Internet Archive).

## Lancer à la main (Node 18 ou plus récent, aucune dépendance)

```
node pantheon-catalogue/dumps-fetch.mjs --out dumps --catalog catalog                 # jeux de données complets à (re)lire
node pantheon-catalogue/collect.mjs --out catalog --dumps dumps --minutes 45          # toutes les sources, reprise automatique
node pantheon-catalogue/collect.mjs --out catalog --sources ia,iab --minutes 30       # Internet Archive seulement
node pantheon-catalogue/collect.mjs --out catalog --index-only                         # reconstruire index et tableau de suivi
node pantheon-catalogue/collect.mjs --out catalog --reset wikidata                     # reprendre une source depuis le début
node pantheon-catalogue/test/run.mjs && node pantheon-catalogue/test/iab.mjs && node pantheon-catalogue/test/more.mjs   # tests hors ligne
```

## Notifications appli fermée (`notifs.mjs`, toutes les 10 minutes)

Le jeu enregistre l’abonnement Web Push de chaque joueur qui active les notifications (`push/{uid}` : abonnement, heure où ses 10 packs seront pleins, options).
Le passage `notifs.yml` envoie « 10 packs pleins » à l’échéance et chaque nouvelle annonce (`config/news`) une seule fois.

Mise en route, une seule fois :
1. Console Firebase → ⚙️ Paramètres du projet → Comptes de service → **Générer une nouvelle clé privée**.
2. GitHub → Settings → Secrets and variables → Actions → **New repository secret** : nom `FIREBASE_SA`, valeur = tout le contenu du fichier `.json`.

Au premier passage, le script publie la clé publique d’envoi (`config/push`, dérivée de la clé du compte de service : rien de secret n’est stocké)
et ajoute aux règles Firestore publiées l’autorisation `match /push/{uid}` (le reste des règles est inchangé). S’il n’en a pas le droit,
le résumé du passage donne le bloc à coller à la main dans Firestore → Règles.

## Abonnement Mécène (`mecenes.mjs`, avec les notifications)

4,99 € par mois, encaissés par Stripe ; aucun serveur : le passage automatique lit les paiements et écrit `subs/{uid}`.

1. Stripe → Catalogue de produits : produit « PANTHÉON — Mécène », prix récurrent 4,99 € par mois.
2. Stripe → Liens de paiement : lien vers ce prix ; après paiement, rediriger vers `https://pantheonpack.com/?mecene=merci`.
   Le jeu ajoute lui-même l’identifiant du joueur au lien (`client_reference_id`).
3. Stripe → Paramètres → Portail client : l’activer (résiliation, moyen de paiement), copier son lien de connexion.
4. Stripe → Développeurs → Clés API → Clé restreinte : lecture seule sur « Checkout Sessions » et « Subscriptions ».
5. GitHub → Settings → Secrets and variables → Actions :
   - secret `STRIPE_KEY` = la clé restreinte (`rk_live_…`) — à ne jamais coller ailleurs ;
   - variables `MECENE_LIEN` (lien de paiement `https://buy.stripe.com/…`) et `MECENE_PORTAIL` (`https://billing.stripe.com/…`).

Le passage suivant publie les liens (`config/mecene`), ajoute la règle de lecture de `subs/{uid}` et active les abonnements payés
(fin de période + 2 jours de grâce). Les modérateurs ont les avantages sans abonnement.

## Fichiers publiés (`catalog/`)

- `f/N.json.gz` : fiches complètes, 500 par lot, compressées ; `s/N.json.gz` : résumés pour la grille. Environ 240 octets par objet au total : 1 Go ≈ 4 millions d’objets.
- `x/facets.json`, `x/<filtre>/<valeur>/<page>.json` : listes paginées (catégorie, période, siècle, civilisation, institution, artiste, source, image, statut), images d’abord.
- `q/<préfixe>.json` : recherche par début de mot. `x/a.json` : répertoire des artistes, artisans et ateliers (chacun relié à ses œuvres par le filtre « artiste »).
- `meta/stats.json` : tableau de suivi (chiffres réels, Internet Archive à part) ; `meta/state.json` : reprise ; `meta/keys-*.tsv.gz` : clés de doublons.

Le jeu ne télécharge jamais le catalogue entier : une page de liste, puis les seuls lots utiles, et une fiche complète quand on l’ouvre.

## Ajouter une source

Un module dans `sources/` exporte `async (ctx)` : il lit et met à jour son état `ctx.S`, transforme chaque élément avec `record({...})`
(lib/schema.mjs), appelle `ctx.put(fiche)` puis `await ctx.checkpoint()` après chaque lot. Déclarez-le dans `collect.mjs` (`SOURCES`) et
`config.json` (`ordre`). Pour un jeu de données complet : une entrée dans `DUMPS` (sources/dumps.mjs) suffit pour le téléchargement automatique.

## Limites connues

- Volume : au-delà d’environ 4 millions d’objets (≈ 1 Go), la branche `catalogue-data` dépassera la taille conseillée par GitHub ; il faudra un hébergement de fichiers dédié.
- Les illustrations d’ouvrages reposent sur la reconnaissance du texte : une légende mal lue ne crée pas de fiche (elle est comptée « sans légende exploitable ») ; les fiches créées d’après une légende sont signalées « à vérifier ».
- Images de la New York Public Library : servies par son ancien serveur d’images ; la passe de vérification retire celles qui ne répondraient plus.
- Les formats des API évoluent : chaque erreur est consignée dans le tableau de suivi sans arrêter les autres sources.
