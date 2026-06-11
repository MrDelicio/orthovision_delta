# OrthoVisionΔ Web

Démonstrateur navigateur de lecture de présence visuelle en temps réel.

## Ce que c’est

OrthoVisionΔ Web utilise la caméra du navigateur et traite les images localement dans un canvas.

La caméra ne part pas vers GitHub. Le site sert seulement les fichiers HTML/CSS/JS.

## Modes

- IMAGE
- IMAGE+TRACE
- TRACE SEULE
- ZONES DELTA
- MEMBRANE FINE
- SPECTRE DELTA
- MULTI ECHELLE
- AUDIOPULSE

## AudioPulseΔ

AudioPulseΔ utilise le microphone comme couche de lecture sonore.
Il n’émet pas de son. Ce n’est pas un sonar réel de chauve-souris; c’est une visualisation du champ sonore capté.

## Lancer en local

Depuis le dossier `web/` :

```bash
python -m http.server 8000
```

Puis ouvrir :

```text
http://localhost:8000
```

## GitHub Pages

Déposer le dossier sur GitHub Pages.
La caméra demande HTTPS ou localhost; GitHub Pages fournit HTTPS.
