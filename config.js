/**
 * CONFIGURACIÓN CENTRAL (v6.3 - Modo Desarrollador sin bloqueos + Pausa/Reanudar en audios y videos)
 * Proyecto: "Educar en la era virtual: escuchar como condición necesaria para el aprendizaje"
 * Universidad Nacional Rosario Castellanos
 *
 * Estructura recomendada dentro del repositorio:
 *   assets/
 *     logos/          -> logo-urc.png (o .svg / .jpg)
 *     audios/         -> subcarpetas G1/ .. G8/ (o archivos directos G1_C-P-A.mp3 / _B1.._B3)
 *     preguntas/      -> subcarpetas 1/ .. 25/ (o archivos 1.mp3 .. 25.mp3 / P01.mp3 .. P25.mp3)
 *     opciones/       -> subcarpetas 1/ .. 15/ con 1-A.mp3 .. 1-D.mp3 (también soporta 1A.mp3 o A.mp3)
 *     seleccionar/    -> 1-A.mp3 .. 3-C.mp3 (15 audios del cierre hipotético)
 *
 * Si ejecutas "python preparar_assets_github.py", se generará media-manifest.js con las rutas
 * exactas detectadas en tus carpetas, anulando cualquier diferencia de nombres.
 */

const RUTAS_MEDIA = {
  LOGOS_DIR: "assets/logos",
  AUDIOS_DIR: "assets/audios",
  PREGUNTAS_DIR: "assets/preguntas",
  OPCIONES_DIR: "assets/opciones",
  SELECCIONAR_DIR: "assets/seleccionar"
};

// Convierte minutos y segundos a segundos totales (ej. mmss(5, 15) -> 315)
function mmss(min, seg = 0) {
  return (Number(min) * 60) + Number(seg);
}

// Cortes provisionales por defecto (5 min por bloque) para los 8 archivos completos.
// Cuando tengas los minutos exactos de cada grupo, edita el arreglo "segmentos" del grupo correspondiente.
function segmentosPorDefecto() {
  return [
    { inicioSeg: mmss(0, 0),  finSeg: mmss(5, 0) },   // Bloque 1: 00:00 a 05:00
    { inicioSeg: mmss(5, 0),  finSeg: mmss(10, 0) },  // Bloque 2: 05:00 a 10:00
    { inicioSeg: mmss(10, 0), finSeg: null }          // Bloque 3: 10:00 hasta el final del archivo
  ];
}

const CLAVES_PRUEBA_25 = [
  "B", "D", "A", "C", "A",
  "C", "B", "D", "C", "A",
  "D", "B", "B", "A", "C",
  null, null, null, null, null,
  null, null, null, null, null
];

function obtenerNivelComplejidadReal(num) {
  if (num <= 5) return "Ajustividad";
  if (num <= 10) return "Efectividad";
  if (num <= 15) return "Pertinencia";
  if (num <= 20) return "Congruencia";
  return "Coherencia";
}

function construirCandidatosBloque(codigo, prefijoReal, ext, numBloque) {
  const base = RUTAS_MEDIA.AUDIOS_DIR;
  return [
    // 1. Subcarpeta por grupo con bloques cortados (estructura recomendada)
    `${base}/${codigo}/B${numBloque}.${ext}`,
    `${base}/${codigo}/${prefijoReal}_B${numBloque}.${ext}`,
    // 2. Bloques cortados directamente dentro de assets/audios/
    `${base}/${prefijoReal}_B${numBloque}.${ext}`,
    // 3. Archivo completo sin cortar (útil si pruebas antes de dividir en 3 bloques)
    `${base}/${codigo}/${prefijoReal}.${ext}`,
    `${base}/${prefijoReal}.${ext}`,
    // 4. Respaldo si inyectaste la carpeta original de Drive tal cual (AUDIOS/Audios/)
    `AUDIOS/Audios/${prefijoReal}_B${numBloque}.${ext}`,
    `AUDIOS/Audios/${prefijoReal}.${ext}`
  ];
}

function construirCandidatosPregunta(num, pad) {
  const dir = RUTAS_MEDIA.PREGUNTAS_DIR;
  return [
    // 1. Subcarpeta individual por pregunta (assets/preguntas/1/...)
    `${dir}/${num}/${num}.mp3`,
    `${dir}/${num}/P${pad}.mp3`,
    `${dir}/${num}/pregunta.mp3`,
    `${dir}/${num}/Pregunta_${num}.mp3`,
    // 2. Archivos planos en assets/preguntas/
    `${dir}/${num}.mp3`,
    `${dir}/${pad}.mp3`,
    `${dir}/P${pad}.mp3`,
    // 3. Respaldo si inyectaste la carpeta original de Drive (AUDIOS/Ítems/)
    `AUDIOS/Ítems/${num}.mp3`,
    `AUDIOS/Ítems/${pad}.mp3`,
    `AUDIOS/Ítems/P${pad}.mp3`,
    `AUDIOS/Ítems/${num}/${num}.mp3`
  ];
}

function construirOpcionesItem(num, pad) {
  const letras = ["A", "B", "C", "D"];
  const letraCorrecta = CLAVES_PRUEBA_25[num - 1] || "A";
  const numerosIncorrectos = [
    (num % 25) + 1,
    ((num - 2 + 25) % 25) + 1,
    ((num + 4) % 25) + 1
  ];
  const dir = RUTAS_MEDIA.OPCIONES_DIR;

  let idxDistractor = 0;
  return letras.map(letra => {
    const esCorrecta = letra === letraCorrecta;
    const numeroMostrado = esCorrecta ? num : numerosIncorrectos[idxDistractor++];
    return {
      letra,
      // Prioriza exactamente la nomenclatura real de Drive (1-A.mp3) dentro de su subcarpeta (1/)
      audio: [
        `${dir}/${num}/${num}-${letra}.mp3`,
        `${dir}/${num}/${num}${letra}.mp3`,
        `${dir}/${num}/${letra}.mp3`,
        `${dir}/${num}/P${pad}_${letra}.mp3`,
        `AUDIOS/Opciones de respuesta/${num}/${num}-${letra}.mp3`,
        `AUDIOS/Opciones de respuesta/${num}/${num}${letra}.mp3`
      ],
      textoDemo: `Opción ${letra}: esta es la pregunta ${numeroMostrado} de 25.`
    };
  });
}

function construirCandidatosCierre(id) {
  return [
    `${RUTAS_MEDIA.SELECCIONAR_DIR}/${id}.mp3`,
    `AUDIOS/Seleccionar/${id}.mp3`
  ];
}

const APP_CONFIG = {
  // URL de producción de tu Web App en Google Apps Script (/exec)
  BACKEND_URL: "https://script.google.com/macros/s/AKfycbynBDgQI-zRNTfL9Bd1wsIYGN269985wSOOgHgrp5V6gPUX5RIcalTiyLCe6X7n5sq5/exec",

  // Identidad institucional
  PROYECTO_TITULO: "Educar en la era virtual: escuchar como condición necesaria para el aprendizaje",
  INSTITUCION: "Universidad Nacional Rosario Castellanos",
  LOGO_URL: `${RUTAS_MEDIA.LOGOS_DIR}/UNRC.png`,
  LOGO_CANDIDATOS: [
    `${RUTAS_MEDIA.LOGOS_DIR}/UNRC.png`,
    `${RUTAS_MEDIA.LOGOS_DIR}/unrc.png`,
    `${RUTAS_MEDIA.LOGOS_DIR}/logo-urc.png`,
    `${RUTAS_MEDIA.LOGOS_DIR}/logo-urc.svg`,
    `${RUTAS_MEDIA.LOGOS_DIR}/logo-urc.jpg`,
    "assets/img/logo-urc.png",
    "LOGOS/UNRC.png"
  ],

  // ==========================================================================
  // MODO DE OPERACIÓN (PRUEBAS VS PRODUCCIÓN)
  // - MODO_DEMO_SIN_AUDIOS:
  //     true  -> Modo prueba (habilita monitor inferior y herramientas de desarrollador).
  //     false -> PRODUCCIÓN DEFINITIVA: oculta todo lo de prueba y reactiva TODOS los bloqueos
  //              estrictos para participantes automáticamente.
  // - MODO_DESARROLLADOR_SIN_BLOQUEOS:
  //     true  -> (Solo activo mientras MODO_DEMO_SIN_AUDIOS sea true) Permite saltarse bloqueos
  //              de espera de audio/video, pruebas acústicas, preguntas y cierre para pruebas rápidas.
  // - FORZAR_VOZ_SIMULADA_DEMO:
  //     false -> Reproduce PRIMERO tus archivos reales en assets/ y solo usa voz simulada si falta alguno.
  // - PERMITIR_PAUSAR_MEDIA:
  //     true  -> Permite pausar y reanudar todos los videos y audios (estímulos, preguntas,
  //              opciones y cierre) sin exponer barra para adelantar.
  // ==========================================================================
  MODO_DEMO_SIN_AUDIOS: true,
  MODO_DESARROLLADOR_SIN_BLOQUEOS: true,
  FORZAR_VOZ_SIMULADA_DEMO: false,
  PERMITIR_PAUSAR_MEDIA: true,

  // Reglas de reproducción de estímulos (se aplican estrictamente en producción)
  PERMITIR_REPETIR_AUDIO_BASE: false,
  BLOQUEAR_AVANCE_HASTA_FIN_BASE: true,
  BLOQUEAR_RESPUESTA_HASTA_FIN_PREGUNTA: false,
  PERMITIR_REPETIR_PREGUNTA: true,

  // Batería de Tamizaje Acústico de 4 Pruebas (Web Audio API)
  ACUSTICA_CONFIG: {
    DURACION_P1_GRAVES_SEG: 12,       // Barrido 20 Hz -> 1,000 Hz (logarítmico suave)
    DURACION_P2_ASCENDENTE_SEG: 24,   // Barrido 8,000 Hz -> 20,000 Hz (500 Hz/seg)
    DURACION_P3_DESCENDENTE_SEG: 24,  // Barrido 20,000 Hz -> 8,000 Hz (500 Hz/seg)
    GANANCIA_SEGURA: 0.14,            // Nivel cómodo y seguro para audífonos
    RAMP_MS: 45,                      // Envolvente anti-chasquidos (45 ms)
    ESCALONES_P4: [
      { hz: 8000,  edad: "60+ años",     etiqueta: "Base aguda" },
      { hz: 10000, edad: "50 - 59 años", etiqueta: "Agudo medio" },
      { hz: 12000, edad: "40 - 49 años", etiqueta: "Agudo alto" },
      { hz: 14000, edad: "30 - 39 años", etiqueta: "Muy agudo" },
      { hz: 15000, edad: "25 - 29 años", etiqueta: "Agudo fino" },
      { hz: 16000, edad: "20 - 24 años", etiqueta: "Joven adulto" },
      { hz: 17500, edad: "< 20 años",    etiqueta: "Alta sensibilidad" },
      { hz: 18500, edad: "< 18 años",    etiqueta: "Ultra agudo" }
    ]
  },

  // ==========================================================================
  // PASO 5: CUESTIONARIO DE CONOCIMIENTO PREVIO (5 PREGUNTAS)
  // Reemplaza por las 5 preguntas definitivas en cuanto Edgar las entregue.
  // ==========================================================================
  CONOCIMIENTO_PREVIO_PREGUNTAS: [
    {
      num: 1,
      pregunta: "¿Qué criterio suele considerarse fundamental en psicología clínica para distinguir una conducta anormal de una variación esperada?",
      opciones: [
        { letra: "A", texto: "Únicamente la opinión personal de los familiares del individuo." },
        { letra: "B", texto: "La presencia de malestar clínicamente significativo o deterioro en el funcionamiento cotidiano." },
        { letra: "C", texto: "Cualquier comportamiento poco frecuente sin importar su impacto adaptativo." },
        { letra: "D", texto: "No lo sé / Prefiero no responder al azar." }
      ],
      claveCorrecta: "B"
    },
    {
      num: 2,
      pregunta: "¿Cuál es el objetivo principal de los modelos de intervención psicológica?",
      opciones: [
        { letra: "A", texto: "Ofrecer un marco teórico y metodológico para explicar, evaluar y modificar problemáticas psicológicas." },
        { letra: "B", texto: "Sustituir cualquier evaluación diagnóstica por prescripción farmacológica." },
        { letra: "C", texto: "Aplicar una única técnica idéntica para todos los casos clínicos." },
        { letra: "D", texto: "No lo sé / Prefiero no responder al azar." }
      ],
      claveCorrecta: "A"
    },
    {
      num: 3,
      pregunta: "En el estudio de la psicopatología, ¿cómo se entiende el enfoque biopsicosocial?",
      opciones: [
        { letra: "A", texto: "Como la explicación exclusiva de los trastornos a partir de factores genéticos." },
        { letra: "B", texto: "Como el análisis centrado únicamente en el contexto económico del paciente." },
        { letra: "C", texto: "Como la interacción entre factores biológicos, psicológicos y sociales en el origen y mantenimiento de un problema." },
        { letra: "D", texto: "No lo sé / Prefiero no responder al azar." }
      ],
      claveCorrecta: "C"
    },
    {
      num: 4,
      pregunta: "¿Qué caracteriza al modelo cognitivo-conductual frente a otros modelos de intervención?",
      opciones: [
        { letra: "A", texto: "Analizar la relación entre pensamientos, emociones y conductas para promover cambios observables." },
        { letra: "B", texto: "Trabajar exclusivamente con la interpretación de sueños infantiles." },
        { letra: "C", texto: "Evitar el establecimiento de objetivos terapéuticos medibles." },
        { letra: "D", texto: "No lo sé / Prefiero no responder al azar." }
      ],
      claveCorrecta: "A"
    },
    {
      num: 5,
      pregunta: "¿Por qué es relevante diferenciar entre un síntoma aislado y un trastorno psicológico?",
      opciones: [
        { letra: "A", texto: "Porque ambos términos son sinónimos y siempre requieren hospitalización." },
        { letra: "B", texto: "Porque un trastorno implica un patrón de síntomas con duración, intensidad y afectación funcional específicas." },
        { letra: "C", texto: "Porque un síntoma aislado solo puede evaluarse mediante estudios de laboratorio." },
        { letra: "D", texto: "No lo sé / Prefiero no responder al azar." }
      ],
      claveCorrecta: "B"
    }
  ],

  // ==========================================================================
  // BLOQUES DE ESTÍMULO + PREGUNTAS INTERCALADAS
  // ==========================================================================
  BLOQUES_ESTRUCTURA: [
    { id: 1, etiqueta: "Bloque 1 de 3", subtitulo: "Primera parte del material",  preguntas: [1, 2, 3, 4, 5, 6, 7, 8] },
    { id: 2, etiqueta: "Bloque 2 de 3", subtitulo: "Segunda parte del material",  preguntas: [9, 10, 11, 12, 13, 14, 15, 16, 17] },
    { id: 3, etiqueta: "Bloque 3 de 3", subtitulo: "Tercera parte del material",  preguntas: [18, 19, 20, 21, 22, 23, 24, 25] }
  ],

  // Mapeo OFICIAL G1-G8 alineado a los archivos de Drive:
  // Solo audio (MP3): G1, G2, G5, G6 | Audiovisual (MP4): G3, G4, G7, G8
  GRUPOS: {
    G1: {
      codigo: "G1",
      etiquetaSelector: "Grupo 1 (G1)",
      tipoMedia: "audio",
      bloquesMedia: [
        construirCandidatosBloque("G1", "G1_C-P-A", "mp3", 1),
        construirCandidatosBloque("G1", "G1_C-P-A", "mp3", 2),
        construirCandidatosBloque("G1", "G1_C-P-A", "mp3", 3)
      ],
      // Edita aqui los cortes exactos (min, seg) de este grupo sin recortar el archivo:
      segmentos: [
        { inicioSeg: mmss(0, 0),  finSeg: mmss(5, 0) },
        { inicioSeg: mmss(5, 0),  finSeg: mmss(10, 0) },
        { inicioSeg: mmss(10, 0), finSeg: null }
      ]
    },
    G2: {
      codigo: "G2",
      etiquetaSelector: "Grupo 2 (G2)",
      tipoMedia: "audio",
      bloquesMedia: [
        construirCandidatosBloque("G2", "G2_C-SP-A", "mp3", 1),
        construirCandidatosBloque("G2", "G2_C-SP-A", "mp3", 2),
        construirCandidatosBloque("G2", "G2_C-SP-A", "mp3", 3)
      ],
      // Edita aqui los cortes exactos (min, seg) de este grupo sin recortar el archivo:
      segmentos: [
        { inicioSeg: mmss(0, 0),  finSeg: mmss(5, 0) },
        { inicioSeg: mmss(5, 0),  finSeg: mmss(10, 0) },
        { inicioSeg: mmss(10, 0), finSeg: null }
      ]
    },
    G3: {
      codigo: "G3",
      etiquetaSelector: "Grupo 3 (G3)",
      tipoMedia: "video",
      bloquesMedia: [
        construirCandidatosBloque("G3", "G3_C-P-AV", "mp4", 1),
        construirCandidatosBloque("G3", "G3_C-P-AV", "mp4", 2),
        construirCandidatosBloque("G3", "G3_C-P-AV", "mp4", 3)
      ],
      // Edita aqui los cortes exactos (min, seg) de este grupo sin recortar el archivo:
      segmentos: [
        { inicioSeg: mmss(0, 0),  finSeg: mmss(5, 0) },
        { inicioSeg: mmss(5, 0),  finSeg: mmss(10, 0) },
        { inicioSeg: mmss(10, 0), finSeg: null }
      ]
    },
    G4: {
      codigo: "G4",
      etiquetaSelector: "Grupo 4 (G4)",
      tipoMedia: "video",
      bloquesMedia: [
        construirCandidatosBloque("G4", "G4_C-SP-AV", "mp4", 1),
        construirCandidatosBloque("G4", "G4_C-SP-AV", "mp4", 2),
        construirCandidatosBloque("G4", "G4_C-SP-AV", "mp4", 3)
      ],
      // Edita aqui los cortes exactos (min, seg) de este grupo sin recortar el archivo:
      segmentos: [
        { inicioSeg: mmss(0, 0),  finSeg: mmss(5, 0) },
        { inicioSeg: mmss(5, 0),  finSeg: mmss(10, 0) },
        { inicioSeg: mmss(10, 0), finSeg: null }
      ]
    },
    G5: {
      codigo: "G5",
      etiquetaSelector: "Grupo 5 (G5)",
      tipoMedia: "audio",
      bloquesMedia: [
        construirCandidatosBloque("G5", "G5_D-P-A", "mp3", 1),
        construirCandidatosBloque("G5", "G5_D-P-A", "mp3", 2),
        construirCandidatosBloque("G5", "G5_D-P-A", "mp3", 3)
      ],
      // Edita aqui los cortes exactos (min, seg) de este grupo sin recortar el archivo:
      segmentos: [
        { inicioSeg: mmss(0, 0),  finSeg: mmss(5, 0) },
        { inicioSeg: mmss(5, 0),  finSeg: mmss(10, 0) },
        { inicioSeg: mmss(10, 0), finSeg: null }
      ]
    },
    G6: {
      codigo: "G6",
      etiquetaSelector: "Grupo 6 (G6)",
      tipoMedia: "audio",
      bloquesMedia: [
        construirCandidatosBloque("G6", "G6_D-SP-A", "mp3", 1),
        construirCandidatosBloque("G6", "G6_D-SP-A", "mp3", 2),
        construirCandidatosBloque("G6", "G6_D-SP-A", "mp3", 3)
      ],
      // Edita aqui los cortes exactos (min, seg) de este grupo sin recortar el archivo:
      segmentos: [
        { inicioSeg: mmss(0, 0),  finSeg: mmss(5, 0) },
        { inicioSeg: mmss(5, 0),  finSeg: mmss(10, 0) },
        { inicioSeg: mmss(10, 0), finSeg: null }
      ]
    },
    G7: {
      codigo: "G7",
      etiquetaSelector: "Grupo 7 (G7)",
      tipoMedia: "video",
      bloquesMedia: [
        construirCandidatosBloque("G7", "G7_D-P-AV", "mp4", 1),
        construirCandidatosBloque("G7", "G7_D-P-AV", "mp4", 2),
        construirCandidatosBloque("G7", "G7_D-P-AV", "mp4", 3)
      ],
      // Edita aqui los cortes exactos (min, seg) de este grupo sin recortar el archivo:
      segmentos: [
        { inicioSeg: mmss(0, 0),  finSeg: mmss(5, 0) },
        { inicioSeg: mmss(5, 0),  finSeg: mmss(10, 0) },
        { inicioSeg: mmss(10, 0), finSeg: null }
      ]
    },
    G8: {
      codigo: "G8",
      etiquetaSelector: "Grupo 8 (G8)",
      tipoMedia: "video",
      bloquesMedia: [
        construirCandidatosBloque("G8", "G8_D-SP-AV", "mp4", 1),
        construirCandidatosBloque("G8", "G8_D-SP-AV", "mp4", 2),
        construirCandidatosBloque("G8", "G8_D-SP-AV", "mp4", 3)
      ],
      // Edita aqui los cortes exactos (min, seg) de este grupo sin recortar el archivo:
      segmentos: [
        { inicioSeg: mmss(0, 0),  finSeg: mmss(5, 0) },
        { inicioSeg: mmss(5, 0),  finSeg: mmss(10, 0) },
        { inicioSeg: mmss(10, 0), finSeg: null }
      ]
    }
  },

  // Evaluación con Gemini API en el backend
  EVALUAR_CON_GEMINI: true,

  // 25 preguntas: ítems 1-15 permiten Escribir/Hablar/Elegir; ítems 16-25 BLOQUEAN Elegir
  PREGUNTAS: Array.from({ length: 25 }, (_, index) => {
    const num = index + 1;
    const pad = String(num).padStart(2, "0");
    const permitirElegir = num <= 15;
    return {
      num,
      id: `P${pad}`,
      nivelComplejidad: obtenerNivelComplejidadReal(num),
      permitirElegir,
      audioPregunta: construirCandidatosPregunta(num, pad),
      textoDemo: `Esta es la pregunta ${num} de 25.`,
      opciones: permitirElegir ? construirOpcionesItem(num, pad) : []
    };
  }),

  // ==========================================================================
  // PASO 8: CIERRE HIPOTÉTICO (15 AUDIOS REALES, EXACTAMENTE 10 SELECCIONES)
  // ==========================================================================
  CIERRE_SELECCIONES_EXACTAS: 10,
  BLOQUEAR_SELECCION_CIERRE_HASTA_ESCUCHAR: true,

  CIERRE_ITEMS: [
    { id: "1-A",    titulo: "Pregunta adicional 1",  nivelComplejidad: "Ajustividad", audio: construirCandidatosCierre("1-A"),    textoDemo: "Esta es la pregunta adicional 1 de 15." },
    { id: "1-E",    titulo: "Pregunta adicional 2",  nivelComplejidad: "Efectividad", audio: construirCandidatosCierre("1-E"),    textoDemo: "Esta es la pregunta adicional 2 de 15." },
    { id: "1-P",    titulo: "Pregunta adicional 3",  nivelComplejidad: "Pertinencia", audio: construirCandidatosCierre("1-P"),    textoDemo: "Esta es la pregunta adicional 3 de 15." },
    { id: "1-Cong", titulo: "Pregunta adicional 4",  nivelComplejidad: "Congruencia", audio: construirCandidatosCierre("1-Cong"), textoDemo: "Esta es la pregunta adicional 4 de 15." },
    { id: "1-C",    titulo: "Pregunta adicional 5",  nivelComplejidad: "Coherencia",  audio: construirCandidatosCierre("1-C"),    textoDemo: "Esta es la pregunta adicional 5 de 15." },
    { id: "2-A",    titulo: "Pregunta adicional 6",  nivelComplejidad: "Ajustividad", audio: construirCandidatosCierre("2-A"),    textoDemo: "Esta es la pregunta adicional 6 de 15." },
    { id: "2-E",    titulo: "Pregunta adicional 7",  nivelComplejidad: "Efectividad", audio: construirCandidatosCierre("2-E"),    textoDemo: "Esta es la pregunta adicional 7 de 15." },
    { id: "2-P",    titulo: "Pregunta adicional 8",  nivelComplejidad: "Pertinencia", audio: construirCandidatosCierre("2-P"),    textoDemo: "Esta es la pregunta adicional 8 de 15." },
    { id: "2-Cong", titulo: "Pregunta adicional 9",  nivelComplejidad: "Congruencia", audio: construirCandidatosCierre("2-Cong"), textoDemo: "Esta es la pregunta adicional 9 de 15." },
    { id: "2-C",    titulo: "Pregunta adicional 10", nivelComplejidad: "Coherencia",  audio: construirCandidatosCierre("2-C"),    textoDemo: "Esta es la pregunta adicional 10 de 15." },
    { id: "3-A",    titulo: "Pregunta adicional 11", nivelComplejidad: "Ajustividad", audio: construirCandidatosCierre("3-A"),    textoDemo: "Esta es la pregunta adicional 11 de 15." },
    { id: "3-E",    titulo: "Pregunta adicional 12", nivelComplejidad: "Efectividad", audio: construirCandidatosCierre("3-E"),    textoDemo: "Esta es la pregunta adicional 12 de 15." },
    { id: "3-P",    titulo: "Pregunta adicional 13", nivelComplejidad: "Pertinencia", audio: construirCandidatosCierre("3-P"),    textoDemo: "Esta es la pregunta adicional 13 de 15." },
    { id: "3-Cong", titulo: "Pregunta adicional 14", nivelComplejidad: "Congruencia", audio: construirCandidatosCierre("3-Cong"), textoDemo: "Esta es la pregunta adicional 14 de 15." },
    { id: "3-C",    titulo: "Pregunta adicional 15", nivelComplejidad: "Coherencia",  audio: construirCandidatosCierre("3-C"),    textoDemo: "Esta es la pregunta adicional 15 de 15." }
  ]
};
