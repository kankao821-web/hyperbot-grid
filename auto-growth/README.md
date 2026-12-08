# Aster Auto Growth

Simulateur indépendant de perpétuels Aster USDT. Solde initial de 20 USDT fictifs, un long à la fois, levier ×3. Le moteur utilise des requêtes GET publiques. Il fonctionne sans clé, portefeuille, compte ou droit d’exécution.

## Exécuter

Depuis ce dossier, lancer `python app.py` puis ouvrir `http://localhost:8080`. Lancer `python -m unittest -v` pour vérifier la comptabilité et le cycle de position.

## Règles simulées

- Classement CoinGecko par capitalisation, rafraîchi chaque heure. Les stablecoins sont exclus. Le simulateur retient jusqu’à dix actifs disposant d’un perpétuel USDT ouvert sur Aster.
- Le modèle de Markov estime les transitions entre cinq bandes de rendement sur jusqu’à 500 bougies clôturées de 15 minutes. L’horizon est d’une heure. Une entrée exige au moins 55 % de probabilité estimée de hausse et 0,10 % de rendement attendu après spread, frais et glissement. L’entrée est limitée à une position par bougie. Le long peut être fermé quand la probabilité repasse sous 50 % ou que le rendement attendu devient inférieur aux frais aller-retour. Les seuils sont des paramètres de départ, à valider hors échantillon. Le prix d’entrée utilise le meilleur ask, le prix de sortie le meilleur bid, avec un glissement de 0,05 % par sens.
- La taille tient compte du budget de perte, du pas de quantité, du minimum notionnel, de la quantité disponible au meilleur ask et d’un plafond de marge de 25 % du solde réalisé. Les bénéfices nets modifient automatiquement le solde de référence pour le calcul de la prochaine position.
- Stop à 0,6 % sous le prix d’entrée et objectif à 1,2 % au-dessus. Aucune nouvelle entrée après un seuil de 0,20 USDT de perte sur la journée UTC ou 1 USDT sous le solde initial. Ces seuils suspendent les entrées et peuvent être dépassés en cas de saut de prix, de funding ou d’interruption de données.
- Frais de simulation de 0,04 % par exécution. Le barème effectif d’un compte peut différer. Le funding est signé, dédoublonné et basé sur les événements publics Aster. Lorsque l’événement ne fournit pas son prix de référence, le moteur utilise le prix de référence du relevé. Le moteur attend la publication du funding si une échéance vient de passer.
- Le seuil de liquidation est une estimation de marge isolée sur le prix de référence observé. Il inclut le funding, les frais et les paramètres de maintenance publics. Les tranches privées, les mouvements entre deux observations et la profondeur à la sortie ne sont pas reproduits. La stratégie et ses paramètres n’ont pas été validés sur un historique de performance.

## Déploiement Railway

Créer un service dédié qui suit `aster-auto-growth-paper`. Choisir `/auto-growth` comme dossier racine et `/auto-growth/railway.toml` comme chemin de configuration Railway. Le conteneur utilise `PORT` et expose `/health`, `/` et `/api/state`.

Utiliser une seule réplique, sans mise en veille, avec un volume persistant monté sur `/app/data`. Le moteur utilise automatiquement `RAILWAY_VOLUME_MOUNT_PATH` lorsque Railway l’expose. En local, `PAPER_STATE_PATH` peut désigner explicitement le fichier d’état. Sans volume, la recréation du conteneur peut faire perdre l’historique.
