# Plataforma de Evaluación Auditiva (UNRC) - v6.1

## Árbol de carpetas para GitHub y Vercel

```text
.
├── index.html
├── styles.css
├── config.js
├── media-manifest.js
├── app.js
├── preparar_assets_github.py
└── assets/
    ├── logos/
    │   └── logo-urc.png
    ├── audios/
    │   ├── G1/     -> G1_C-P-A_B1.mp3, G1_C-P-A_B2.mp3, G1_C-P-A_B3.mp3 (o G1_C-P-A.mp3)
    │   ├── G2/     -> G2_C-SP-A_B1.mp3 .. B3.mp3
    │   ├── G3/     -> G3_C-P-AV_B1.mp4 .. B3.mp4
    │   ├── G4/     -> G4_C-SP-AV_B1.mp4 .. B3.mp4
    │   ├── G5/     -> G5_D-P-A_B1.mp3 .. B3.mp3
    │   ├── G6/     -> G6_D-SP-A_B1.mp3 .. B3.mp3
    │   ├── G7/     -> G7_D-P-AV_B1.mp4 .. B3.mp4
    │   └── G8/     -> G8_D-SP-AV_B1.mp4 .. B3.mp4
    ├── preguntas/
    │   ├── 1/      -> 1.mp3 (o P01.mp3)
    │   ├── ...
    │   └── 25/     -> 25.mp3
    ├── opciones/
    │   ├── 1/      -> 1-A.mp3, 1-B.mp3, 1-C.mp3, 1-D.mp3
    │   ├── ...
    │   └── 15/     -> 15-A.mp3, 15-B.mp3, 15-C.mp3, 15-D.mp3
    └── seleccionar/
        └── 1-A.mp3 .. 3-C.mp3 (15 audios del cierre hipotético)
```

## Cómo inyectar tus carpetas en 2 pasos

1. **Opción automática (recomendada):** corre en la terminal dentro de la carpeta del repositorio:
   ```bash
   python preparar_assets_github.py --origen "C:\ruta\a\tu\carpeta\AUDIOS" --logos "C:\ruta\a\tu\carpeta\LOGOS"
   ```
   Esto copia y organiza todo dentro de `assets/` sin espacios ni acentos y genera `media-manifest.js` con el reporte de verificación.

2. **Opción manual:** copia tus archivos directamente dentro de las subcarpetas de `assets/` (o pega tus carpetas `AUDIOS/` y `LOGOS/` tal cual en la raíz) y ejecuta:
   ```bash
   python preparar_assets_github.py
   ```

3. Cuando todos los archivos aparezcan completos en el reporte, cambia `MODO_DEMO_SIN_AUDIOS` a `false` en `config.js` y sube a GitHub:
   ```bash
   git add .
   git commit -m "Integra arbol multimedia v6.1"
   git push
   ```
