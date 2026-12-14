/**
 * CONFIGURACIÓN CENTRAL (v5 - Tamizaje Acústico de 4 Pruebas + Opciones Variadas)
 * Proyecto: "Educar en la era virtual: escuchar como condición necesaria para el aprendizaje"
 * Universidad Nacional Rosario Castellanos
 */

// Clave de opción correcta por pregunta (1 a 25) para el Modo Prueba.
// Coincide exactamente con cargarRubricaModoPrueba25() en Code.gs.
const CLAVES_PRUEBA_25 = [
  "B", "D", "A", "C", "A",
  "C", "B", "D", "C", "A",
  "D", "B", "B", "A", "C",
  "D", "A", "D", "B", "C",
  "D", "B", "A", "C", "B"
];

function construirOpcionesPrueba(num, pad) {
  const letras = ["A", "B", "C", "D"];
  const letraCorrecta = CLAVES_PRUEBA_25[num - 1] || "A";

  // Tres distractores con números distintos al número real de la pregunta
  const numerosIncorrectos = [
    (num % 25) + 1,
    ((num - 2 + 25) % 25) + 1,
    ((num + 4) % 25) + 1
  ];

  let idxDistractor = 0;
  return letras.map(letra => {
    const esCorrecta = letra === letraCorrecta;
    const numeroMostrado = esCorrecta ? num : numerosIncorrectos[idxDistractor++];
    return {
      letra,
      audio: `assets/audio/P${pad}_${letra}.mp3`,
      textoDemo: `Opción ${letra}: esta es la pregunta ${numeroMostrado} de 25.`
    };
  });
}

const APP_CONFIG = {
  // URL de producción de tu Web App en Google Apps Script (/exec)
  BACKEND_URL: "https://script.google.com/macros/s/AKfycbynBDgQI-zRNTfL9Bd1wsIYGN269985wSOOgHgrp5V6gPUX5RIcalTiyLCe6X7n5sq5/exec",

  // Identidad institucional
  PROYECTO_TITULO: "Educar en la era virtual: escuchar como condición necesaria para el aprendizaje",
  INSTITUCION: "Universidad Nacional Rosario Castellanos",
  LOGO_URL: "assets/img/logo-urc.png",

  // ==========================================================================
  // MODO DE PRUEBA (ETAPA ACTUAL)
  // true  -> Activa las 25 preguntas simuladas con 1 opción correcta y 3 incorrectas.
  // false -> Modo producción real (oculta todo lo de prueba y exige MP3 reales).
  // ==========================================================================
  MODO_DEMO_SIN_AUDIOS: true,
  FORZAR_VOZ_SIMULADA_DEMO: true,

  // Reglas de reproducción de estímulos
  PERMITIR_REPETIR_AUDIO_BASE: false,
  BLOQUEAR_AVANCE_HASTA_FIN_BASE: true,
  BLOQUEAR_RESPUESTA_HASTA_FIN_PREGUNTA: false,
  PERMITIR_REPETIR_PREGUNTA: true,

  // Batería de Tamizaje Acústico de 4 Pruebas (Web Audio API sin compresión)
  ACUSTICA_CONFIG: {
    DURACION_P1_GRAVES_SEG: 12,       // Barrido 20 Hz -> 1,000 Hz (logarítmico suave)
    DURACION_P2_ASCENDENTE_SEG: 24,   // Barrido 8,000 Hz -> 20,000 Hz (500 Hz/seg)
    DURACION_P3_DESCENDENTE_SEG: 24,  // Barrido 20,000 Hz -> 8,000 Hz (500 Hz/seg)
    GANANCIA_SEGURA: 0.14,            // Nivel cómodo para audífonos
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

  // Evaluación con Gemini API en el backend
  EVALUAR_CON_GEMINI: true,

  // Reglas de la pantalla final hipotética (tarjetas en verde)
  CIERRE_MIN_SELECCIONES: 1,
  CIERRE_MAX_SELECCIONES: null,
  BLOQUEAR_SELECCION_CIERRE_HASTA_ESCUCHAR: true,

  // Configuración de los 8 grupos experimentales (prosodia x género lingüístico x apoyo visual)
  GRUPOS: {
    G1: {
      codigo: "G1",
      etiquetaSelector: "Grupo 1 (G1)",
      audioBase: "assets/audio/Base_G1.mp3",
      tieneVisuales: true,
      diapositivas: [
        { tiempoSeg: 0, imagen: "assets/img/slides/G1_01.jpg", tituloDemo: "Diapositiva 1 (Grupo 1)", textoDemo: "Apoyo visual sincronizado para la sección inicial del estímulo." },
        { tiempoSeg: 120, imagen: "assets/img/slides/G1_02.jpg", tituloDemo: "Diapositiva 2 (Grupo 1)", textoDemo: "Segunda lámina sincronizada automáticamente con el minuto 2:00." },
        { tiempoSeg: 240, imagen: "assets/img/slides/G1_03.jpg", tituloDemo: "Diapositiva 3 (Grupo 1)", textoDemo: "Tercera lámina sincronizada con el desarrollo conceptual." }
      ]
    },
    G2: { codigo: "G2", etiquetaSelector: "Grupo 2 (G2)", audioBase: "assets/audio/Base_G2.mp3", tieneVisuales: false, diapositivas: [] },
    G3: {
      codigo: "G3",
      etiquetaSelector: "Grupo 3 (G3)",
      audioBase: "assets/audio/Base_G3.mp3",
      tieneVisuales: true,
      diapositivas: [
        { tiempoSeg: 0, imagen: "assets/img/slides/G3_01.jpg", tituloDemo: "Diapositiva 1 (Grupo 3)", textoDemo: "Apoyo visual sincronizado para el estímulo del Grupo 3." },
        { tiempoSeg: 120, imagen: "assets/img/slides/G3_02.jpg", tituloDemo: "Diapositiva 2 (Grupo 3)", textoDemo: "Segunda lámina sincronizada del Grupo 3." }
      ]
    },
    G4: { codigo: "G4", etiquetaSelector: "Grupo 4 (G4)", audioBase: "assets/audio/Base_G4.mp3", tieneVisuales: false, diapositivas: [] },
    G5: {
      codigo: "G5",
      etiquetaSelector: "Grupo 5 (G5)",
      audioBase: "assets/audio/Base_G5.mp3",
      tieneVisuales: true,
      diapositivas: [
        { tiempoSeg: 0, imagen: "assets/img/slides/G5_01.jpg", tituloDemo: "Diapositiva 1 (Grupo 5)", textoDemo: "Apoyo visual sincronizado para el debate del Grupo 5." },
        { tiempoSeg: 120, imagen: "assets/img/slides/G5_02.jpg", tituloDemo: "Diapositiva 2 (Grupo 5)", textoDemo: "Segunda lámina sincronizada del debate." }
      ]
    },
    G6: { codigo: "G6", etiquetaSelector: "Grupo 6 (G6)", audioBase: "assets/audio/Base_G6.mp3", tieneVisuales: false, diapositivas: [] },
    G7: {
      codigo: "G7",
      etiquetaSelector: "Grupo 7 (G7)",
      audioBase: "assets/audio/Base_G7.mp3",
      tieneVisuales: true,
      diapositivas: [
        { tiempoSeg: 0, imagen: "assets/img/slides/G7_01.jpg", tituloDemo: "Diapositiva 1 (Grupo 7)", textoDemo: "Apoyo visual sincronizado para el Grupo 7." },
        { tiempoSeg: 120, imagen: "assets/img/slides/G7_02.jpg", tituloDemo: "Diapositiva 2 (Grupo 7)", textoDemo: "Segunda lámina sincronizada del Grupo 7." }
      ]
    },
    G8: { codigo: "G8", etiquetaSelector: "Grupo 8 (G8)", audioBase: "assets/audio/Base_G8.mp3", tieneVisuales: false, diapositivas: [] }
  },

  // 25 preguntas simuladas: cada una con 1 opción correcta y 3 incorrectas en orden variado
  PREGUNTAS: Array.from({ length: 25 }, (_, index) => {
    const num = index + 1;
    const pad = String(num).padStart(2, "0");
    const nivel = num <= 5 ? "Nivel 1" : (num <= 10 ? "Nivel 2" : (num <= 15 ? "Nivel 3" : (num <= 20 ? "Nivel 4" : "Nivel 5")));
    return {
      num,
      id: `P${pad}`,
      nivelComplejidad: nivel,
      audioPregunta: `assets/audio/P${pad}.mp3`,
      textoDemo: `Esta es la pregunta ${num} de 25.`,
      opciones: construirOpcionesPrueba(num, pad)
    };
  }),

  // 10 preguntas adicionales del cierre hipotético
  CIERRE_ITEMS: Array.from({ length: 10 }, (_, index) => {
    const num = index + 1;
    const pad = String(num).padStart(2, "0");
    const nivel = num <= 2 ? "Nivel 1" : (num <= 4 ? "Nivel 2" : (num <= 6 ? "Nivel 3" : (num <= 8 ? "Nivel 4" : "Nivel 5")));
    return {
      id: `C${pad}`,
      titulo: `Pregunta adicional ${num}`,
      nivelComplejidad: nivel,
      audio: `assets/audio/C${pad}.mp3`,
      textoDemo: `Esta es la pregunta adicional ${num} de 10.`
    };
  })
};
