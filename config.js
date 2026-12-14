/**
 * CONFIGURACIÓN CENTRAL (v2 - Etapa de Prueba Multimodal)
 * Proyecto: "Educar en la era virtual: escuchar como condición necesaria para el aprendizaje"
 * Universidad Nacional Rosario Castellanos
 */

const APP_CONFIG = {
  // URL de producción de tu Web App en Google Apps Script (/exec)
  BACKEND_URL: "https://script.google.com/macros/s/AKfycbynBDgQI-zRNTfL9Bd1wsIYGN269985wSOOgHgrp5V6gPUX5RIcalTiyLCe6X7n5sq5/exec",

  // Identidad institucional
  PROYECTO_TITULO: "Educar en la era virtual: escuchar como condición necesaria para el aprendizaje",
  INSTITUCION: "Universidad Nacional Rosario Castellanos",
  LOGO_URL: "assets/img/logo-urc.png",

  // ==========================================================================
  // MODO DE PRUEBA (ETAPA ACTUAL)
  // true  -> Activa las 25 preguntas simuladas ("Esta es la pregunta X de 25"),
  //          el botón de inicio rápido y el panel de verificación en vivo.
  // false -> Modo producción real (oculta todo lo de prueba y exige MP3 reales).
  // ==========================================================================
  MODO_DEMO_SIN_AUDIOS: true,
  FORZAR_VOZ_SIMULADA_DEMO: true, // Evita esperar errores 404 cuando aún no hay MP3 cargados

  // Reglas de reproducción de estímulos
  PERMITIR_REPETIR_AUDIO_BASE: false,
  BLOQUEAR_AVANCE_HASTA_FIN_BASE: true,
  BLOQUEAR_RESPUESTA_HASTA_FIN_PREGUNTA: false, // Cambia a true si deseas exigir escuchar toda la pregunta antes de responder
  PERMITIR_REPETIR_PREGUNTA: true,

  // Prueba acústica de Hertz:
  // "oscilador" -> Generador nativo Web Audio API (20 Hz a 20,000 Hz)
  // "video"     -> Archivo MP4 en VIDEO_HERTZ_URL con captura de video.currentTime
  MODO_PRUEBA_ACUSTICA: "oscilador",
  VIDEO_HERTZ_URL: "assets/video/prueba_hertz.mp4",
  OSCILADOR_DURACION_SEG: 30,

  // Evaluación con Gemini API en el backend
  EVALUAR_CON_GEMINI: true,

  // Límites de selección en la pantalla final hipotética
  CIERRE_MIN_SELECCIONES: 1,
  CIERRE_MAX_SELECCIONES: null,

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

  // 25 preguntas simuladas: "Esta es la pregunta 1 de 25" hasta "Esta es la pregunta 25 de 25"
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
      opciones: [
        { letra: "A", audio: `assets/audio/P${pad}_A.mp3`, textoDemo: `Opción A: esta es la pregunta ${num} de 25.` },
        { letra: "B", audio: `assets/audio/P${pad}_B.mp3`, textoDemo: `Opción B: esta es la pregunta ${num} de 25.` },
        { letra: "C", audio: `assets/audio/P${pad}_C.mp3`, textoDemo: `Opción C: esta es la pregunta ${num} de 25.` },
        { letra: "D", audio: `assets/audio/P${pad}_D.mp3`, textoDemo: `Opción D: esta es la pregunta ${num} de 25.` }
      ]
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
