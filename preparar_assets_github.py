#!/usr/bin/env python3
"""
preparar_assets_github.py
Organiza tus subcarpetas de audios, preguntas, opciones, cierre y logos dentro
de la estructura limpia de GitHub (assets/) y genera automáticamente
media-manifest.js con las rutas exactas verificadas.

Uso en tu computadora (Windows / Mac / Linux):
  1) Si ya copiaste tus archivos dentro de assets/ (o pegaste AUDIOS/ y LOGOS/
     en la raíz del repositorio) y solo quieres generar el mapa exacto:
       python preparar_assets_github.py

  2) Si descargaste la carpeta AUDIOS de Google Drive en otra ubicación y quieres
     inyectar y normalizar todo automáticamente dentro de assets/ sin acentos ni espacios:
       python preparar_assets_github.py --origen "C:\\ruta\\a\\AUDIOS" --logos "C:\\ruta\\a\\LOGOS"

No requiere instalar librerías externas (solo Python 3 estándar).
"""

import argparse
import json
import os
import re
import shutil
import unicodedata
from pathlib import Path

AUDIO_EXTS = {".mp3", ".m4a", ".wav", ".ogg", ".webm"}
VIDEO_EXTS = {".mp4", ".webm", ".mov"}
MEDIA_EXTS = AUDIO_EXTS | VIDEO_EXTS
IMG_EXTS = {".png", ".svg", ".jpg", ".jpeg", ".webp"}

GRUPOS_META = {
    "G1": {"prefijo": "G1_C-P-A",   "ext": ".mp3", "tipo": "audio"},
    "G2": {"prefijo": "G2_C-SP-A",  "ext": ".mp3", "tipo": "audio"},
    "G3": {"prefijo": "G3_C-P-AV",  "ext": ".mp4", "tipo": "video"},
    "G4": {"prefijo": "G4_C-SP-AV", "ext": ".mp4", "tipo": "video"},
    "G5": {"prefijo": "G5_D-P-A",   "ext": ".mp3", "tipo": "audio"},
    "G6": {"prefijo": "G6_D-SP-A",  "ext": ".mp3", "tipo": "audio"},
    "G7": {"prefijo": "G7_D-P-AV",  "ext": ".mp4", "tipo": "video"},
    "G8": {"prefijo": "G8_D-SP-AV", "ext": ".mp4", "tipo": "video"},
}

CIERRE_IDS = [
    "1-A", "1-E", "1-P", "1-Cong", "1-C",
    "2-A", "2-E", "2-P", "2-Cong", "2-C",
    "3-A", "3-E", "3-P", "3-Cong", "3-C",
]

GITHUB_WARN_MB = 95.0


def norm_key(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text)
    sin_acentos = "".join(c for c in nfkd if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", "", sin_acentos.lower())


def rel_posix(path: Path, root: Path) -> str:
    return path.resolve().relative_to(root.resolve()).as_posix()


def ensure_tree(root: Path):
    assets = root / "assets"
    dirs = [assets / "logos", assets / "seleccionar"]
    for g in GRUPOS_META:
        dirs.append(assets / "audios" / g)
    for i in range(1, 26):
        dirs.append(assets / "preguntas" / str(i))
    for i in range(1, 16):
        dirs.append(assets / "opciones" / str(i))
    for d in dirs:
        d.mkdir(parents=True, exist_ok=True)


def find_subfolder(parent: Path, candidates):
    if not parent or not parent.exists():
        return None
    wanted = {norm_key(c) for c in candidates}
    for entry in parent.iterdir():
        if entry.is_dir() and norm_key(entry.name) in wanted:
            return entry
    return None


def list_media_files(folder: Path, exts=MEDIA_EXTS):
    if not folder or not folder.exists():
        return []
    return sorted(
        [p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in exts],
        key=lambda p: str(p).lower(),
    )


def extract_group_and_block(path: Path):
    text = f"{path.parent.name}/{path.stem}"
    m_g = re.search(r"\bG([1-8])\b|(?:^|[_/\-])G([1-8])(?:[_.\-/]|$)", text, re.IGNORECASE)
    if not m_g:
        return None, None
    g_num = m_g.group(1) or m_g.group(2)
    grupo = f"G{g_num}"

    m_b = re.search(r"(?:^|[_\-\s/])(?:B|BLOQUE|PARTE)[_\-\s]?([1-3])(?:[_\-\s.]|$)", path.stem, re.IGNORECASE)
    bloque = int(m_b.group(1)) if m_b else 0  # 0 = archivo completo sin cortar
    return grupo, bloque


def extract_question_number(path: Path, base_dir: Path):
    # Primero intenta con el nombre de subcarpeta numérica inmediata (ej. preguntas/1/audio.mp3)
    rel_parts = path.relative_to(base_dir).parts
    if len(rel_parts) >= 2:
        m_dir = re.search(r"(\d+)", rel_parts[0])
        if m_dir:
            n = int(m_dir.group(1))
            if 1 <= n <= 25:
                return n
    # Luego intenta con el nombre del archivo (ej. 1.mp3, P01.mp3, Pregunta 1.mp3)
    m_file = re.search(r"(\d+)", path.stem)
    if m_file:
        n = int(m_file.group(1))
        if 1 <= n <= 25:
            return n
    return None


def extract_option_num_and_letter(path: Path, base_dir: Path):
    rel_parts = path.relative_to(base_dir).parts
    num = None
    if len(rel_parts) >= 2:
        m_dir = re.search(r"(\d+)", rel_parts[0])
        if m_dir:
            num = int(m_dir.group(1))
    if num is None:
        m_num = re.search(r"(\d+)", path.stem)
        if m_num:
            num = int(m_num.group(1))

    # Busca letra A, B, C o D (ej. 1-A, 1A, P01_B, A, opcion_c)
    m_let = re.search(r"(?:^|[\d_\-\s])([ABCD])(?:$|[_\-\s])", path.stem, re.IGNORECASE)
    if not m_let:
        m_let = re.search(r"([ABCD])$", path.stem, re.IGNORECASE)
    letra = m_let.group(1).upper() if m_let else None

    if num is not None and 1 <= num <= 25 and letra in {"A", "B", "C", "D"}:
        return num, letra
    return None, None


def match_cierre_id(path: Path):
    stem_norm = norm_key(path.stem)
    for cid in CIERRE_IDS:
        if stem_norm == norm_key(cid):
            return cid
    return None


def copy_if_needed(src: Path, dst: Path):
    dst.parent.mkdir(parents=True, exist_ok=True)
    if src.resolve() == dst.resolve():
        return
    shutil.copy2(src, dst)

def pick_institutional_logo(imgs):
    """Elige prioritariamente el logo institucional (UNRC/URC/logo) y evita tomar íconos como Micrófono o Grabar."""
    if not imgs:
        return None
    prioridad_alta = ("unrc", "urc", "rosario", "castellanos", "logo")
    evitar = ("microfono", "grabar", "grabacion", "pulsa", "iniciar", "flecha")

    for p in imgs:
        k = norm_key(p.stem)
        if any(tok in k for tok in prioridad_alta) and not any(bad in k for bad in evitar):
            return p
    for p in imgs:
        k = norm_key(p.stem)
        if not any(bad in k for bad in evitar):
            return p
    return imgs[0]


def ingest_logos_only(logos_dir: Path, root: Path):
    ensure_tree(root)
    assets = root / "assets"
    if not logos_dir or not logos_dir.exists():
        print(f"[AVISO] No se encontró la carpeta de logos: {logos_dir}")
        return 0

    imgs = list_media_files(logos_dir, IMG_EXTS)
    if not imgs:
        print(f"[AVISO] No hay imágenes dentro de: {logos_dir}")
        return 0

    elegido = pick_institutional_logo(imgs)
    # Conserva nombre limpio (UNRC.png si es UNRC, o logo-urc.<ext>)
    ext = elegido.suffix.lower()
    dst_name = f"UNRC{ext}" if "unrc" in norm_key(elegido.stem) else f"logo-urc{ext}"
    copy_if_needed(elegido, assets / "logos" / dst_name)

    omitidos = [p.name for p in imgs if p != elegido]
    print(f"[OK] Logo institucional copiado -> assets/logos/{dst_name} (desde {elegido.name})")
    if omitidos:
        print(f"[INFO] Íconos auxiliares en LOGOS omitidos del encabezado: {', '.join(omitidos)}")
    return 1




def ingest_from_source(origen: Path, logos_dir: Path, root: Path):
    ensure_tree(root)
    assets = root / "assets"

    src_audios = find_subfolder(origen, ["Audios", "Audio", "Media", "Estimulos", "Bloques"]) or origen
    src_preg = find_subfolder(origen, ["Items", "Preguntas", "Pregunta"])
    src_opc = find_subfolder(origen, ["Opciones de respuesta", "Opciones", "Respuestas"])
    src_sel = find_subfolder(origen, ["Seleccionar", "Seleccion", "Cierre"])

    copiados = 0

    # 1. Estímulos base G1-G8
    for f in list_media_files(src_audios):
        grupo, bloque = extract_group_and_block(f)
        if not grupo:
            continue
        meta = GRUPOS_META[grupo]
        ext = f.suffix.lower()
        if bloque in (1, 2, 3):
            dst_name = f"{meta['prefijo']}_B{bloque}{ext}"
        else:
            dst_name = f"{meta['prefijo']}{ext}"
        copy_if_needed(f, assets / "audios" / grupo / dst_name)
        copiados += 1

    # 2. Preguntas 1-25
    if src_preg:
        for f in list_media_files(src_preg, AUDIO_EXTS):
            num = extract_question_number(f, src_preg)
            if num:
                copy_if_needed(f, assets / "preguntas" / str(num) / f"{num}{f.suffix.lower()}")
                copiados += 1

    # 3. Opciones 1-25 (subcarpetas 1/ .. 15/ con 1-A.mp3 .. 1-D.mp3)
    if src_opc:
        for f in list_media_files(src_opc, AUDIO_EXTS):
            num, letra = extract_option_num_and_letter(f, src_opc)
            if num and letra:
                copy_if_needed(f, assets / "opciones" / str(num) / f"{num}-{letra}{f.suffix.lower()}")
                copiados += 1

    # 4. Cierre hipotético (15 audios)
    if src_sel:
        for f in list_media_files(src_sel, AUDIO_EXTS):
            cid = match_cierre_id(f)
            if cid:
                copy_if_needed(f, assets / "seleccionar" / f"{cid}{f.suffix.lower()}")
                copiados += 1

    # 5. Logo institucional (prioriza UNRC.png y evita íconos de micrófono/grabación)
    logo_search = logos_dir or find_subfolder(origen.parent, ["LOGOS", "Logos", "Logo"])
    if logo_search and logo_search.exists():
        copiados += ingest_logos_only(logo_search, root)

    print(f"[OK] Se organizaron/copiaron {copiados} archivos en assets/.")


def build_manifest(root: Path):
    assets = root / "assets"
    alt_drive = find_subfolder(root, ["AUDIOS"])
    alt_logos = find_subfolder(root, ["LOGOS"])

    manifest = {
        "logo": None,
        "grupos": {},
        "preguntas": {},
        "opciones": {},
        "seleccionar": {},
    }

    pesados = []
    total_bytes = 0

    def register_size(p: Path):
        nonlocal total_bytes
        sz = p.stat().st_size
        total_bytes += sz
        mb = sz / (1024 * 1024)
        if mb >= GITHUB_WARN_MB:
            pesados.append((rel_posix(p, root), mb))

    # 1. Logo institucional (prioriza UNRC.png / logo-urc)
    for folder in [assets / "logos", assets / "img", alt_logos]:
        imgs = list_media_files(folder, IMG_EXTS) if folder else []
        if imgs:
            elegido = pick_institutional_logo(imgs)
            manifest["logo"] = rel_posix(elegido, root)
            register_size(elegido)
            break

    # 2. Grupos G1-G8 (busca bloques B1, B2, B3; si solo hay archivo completo, lo asigna como respaldo)
    audios_roots = [
        assets / "audios",
        assets / "media",
        find_subfolder(alt_drive, ["Audios"]) if alt_drive else None,
    ]
    found_groups = {g: {0: None, 1: None, 2: None, 3: None} for g in GRUPOS_META}
    for ar in audios_roots:
        if not ar or not ar.exists():
            continue
        for f in list_media_files(ar, MEDIA_EXTS):
            grupo, bloque = extract_group_and_block(f)
            if grupo and found_groups[grupo][bloque] is None:
                found_groups[grupo][bloque] = f

    for g, slots in found_groups.items():
        bloques_paths = []
        tiene_alguno = False
        for b in (1, 2, 3):
            chosen = slots[b] or slots[0]
            if chosen:
                bloques_paths.append(rel_posix(chosen, root))
                tiene_alguno = True
            else:
                bloques_paths.append(None)
        if tiene_alguno:
            manifest["grupos"][g] = {
                "bloquesMedia": bloques_paths,
                "divididoEnBloques": all(slots[b] is not None for b in (1, 2, 3)),
            }
            for unique_f in {f for f in slots.values() if f is not None}:
                register_size(unique_f)

    # 3. Preguntas 1-25
    preg_roots = [
        assets / "preguntas",
        assets / "audio" / "items",
        find_subfolder(alt_drive, ["Items", "Preguntas"]) if alt_drive else None,
    ]
    for pr in preg_roots:
        if not pr or not pr.exists():
            continue
        for f in list_media_files(pr, AUDIO_EXTS):
            num = extract_question_number(f, pr)
            if num and str(num) not in manifest["preguntas"]:
                manifest["preguntas"][str(num)] = rel_posix(f, root)
                register_size(f)

    # 4. Opciones 1-15 (y hasta 25 si existieran)
    opc_roots = [
        assets / "opciones",
        assets / "audio" / "opciones",
        find_subfolder(alt_drive, ["Opciones de respuesta", "Opciones"]) if alt_drive else None,
    ]
    for oroot in opc_roots:
        if not oroot or not oroot.exists():
            continue
        for f in list_media_files(oroot, AUDIO_EXTS):
            num, letra = extract_option_num_and_letter(f, oroot)
            if num and letra:
                key = str(num)
                manifest["opciones"].setdefault(key, {})
                if letra not in manifest["opciones"][key]:
                    manifest["opciones"][key][letra] = rel_posix(f, root)
                    register_size(f)

    # 5. Cierre hipotético (15 ítems)
    sel_roots = [
        assets / "seleccionar",
        assets / "audio" / "seleccionar",
        find_subfolder(alt_drive, ["Seleccionar", "Seleccion"]) if alt_drive else None,
    ]
    for sr in sel_roots:
        if not sr or not sr.exists():
            continue
        for f in list_media_files(sr, AUDIO_EXTS):
            cid = match_cierre_id(f)
            if cid and cid not in manifest["seleccionar"]:
                manifest["seleccionar"][cid] = rel_posix(f, root)
                register_size(f)

    # Escribir media-manifest.js
    out_file = root / "media-manifest.js"
    js_content = (
        "/**\n"
        " * MANIFIESTO DE RUTAS MULTIMEDIA (generado automáticamente por preparar_assets_github.py)\n"
        " */\n"
        "window.MEDIA_MANIFEST = "
        + json.dumps(manifest, ensure_ascii=False, indent=2)
        + ";\n"
    )
    out_file.write_text(js_content, encoding="utf-8")

    # Reporte de auditoría
    print("\n================ REPORTE DE VERIFICACIÓN GITHUB ================")
    print(f"Logo detectado      : {manifest['logo'] or 'NO ENCONTRADO (usará insignia UNRC)'}")
    grupos_ok = len(manifest["grupos"])
    grupos_bloques = sum(1 for g in manifest["grupos"].values() if g.get("divididoEnBloques"))
    print(f"Grupos G1-G8        : {grupos_ok}/8 encontrados ({grupos_bloques}/8 divididos en 3 bloques)")
    print(f"Preguntas (1-25)    : {len(manifest['preguntas'])}/25 encontradas")

    opts_1_15_ok = sum(
        1 for i in range(1, 16)
        if all(l in manifest["opciones"].get(str(i), {}) for l in ("A", "B", "C", "D"))
    )
    print(f"Opciones A-D (1-15) : {opts_1_15_ok}/15 preguntas completas")
    print(f"Cierre (15 audios)  : {len(manifest['seleccionar'])}/15 encontrados")
    print(f"Peso total detectado: {total_bytes / (1024 * 1024):.2f} MB")
    print(f"Manifiesto generado : {out_file.name}")

    if pesados:
        print("\n[ALERTA GITHUB] Archivos cerca o por encima del límite de 100 MB:")
        for p_rel, mb in pesados:
            print(f"  - {p_rel} ({mb:.1f} MB) -> Comprime o divide en 3 bloques con ffmpeg antes de subir.")

    if grupos_ok == 8 and len(manifest["preguntas"]) == 25 and opts_1_15_ok == 15 and len(manifest["seleccionar"]) == 15:
        print("\n[LISTO PARA PRODUCCIÓN] Todos los archivos están completos.")
        print("Recuerda cambiar MODO_DEMO_SIN_AUDIOS a false en config.js antes de publicar.")
    print("================================================================\n")


def main():
    parser = argparse.ArgumentParser(description="Prepara el árbol de carpetas multimedia y genera media-manifest.js para GitHub/Vercel.")
    parser.add_argument("--origen", type=str, default="", help="Ruta a tu carpeta descargada de Drive (ej. AUDIOS) para copiar y normalizar dentro de assets/.")
    parser.add_argument("--logos", type=str, default="", help="Ruta opcional a tu carpeta LOGOS.")
    parser.add_argument("--crear-arbol", action="store_true", help="Crea todas las subcarpetas vacías de assets/ sin copiar archivos.")
    args = parser.parse_args()

    root = Path(__file__).resolve().parent

    if args.crear_arbol:
        ensure_tree(root)
        print("[OK] Árbol de carpetas creado dentro de assets/.")

    logos = Path(args.logos).expanduser().resolve() if args.logos else None
    if args.origen:
        origen = Path(args.origen).expanduser().resolve()
        if not origen.exists():
            raise SystemExit(f"[ERROR] No existe la ruta de origen: {origen}")
        ingest_from_source(origen, logos, root)
    elif logos:
        if not logos.exists():
            raise SystemExit(f"[ERROR] No existe la ruta de logos: {logos}")
        ingest_logos_only(logos, root)

    build_manifest(root)


if __name__ == "__main__":
    main()
