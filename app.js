/**
 * MOTOR LÓGICO (v6.3) - Plataforma de Evaluación Auditiva (UNRC)
 * - Pausa y reanudación en todos los videos y audios (sin adelantar).
 * - Modo desarrollador sin bloqueos (se desactiva automáticamente en producción).
 * - Reproducción segmentada por marcas de tiempo (inicioSeg/finSeg) sin recortar archivos físicos.
 * - Resolución inteligente de rutas por subcarpetas + soporte de media-manifest.js para GitHub/Vercel.
 * - Paso 3: Respuesta única (radio) en Condición física y Situación emocional.
 * - Paso 4: Tamizaje acústico de 4 pruebas compacto y con instrucciones destacadas.
 * - Paso 5: Cuestionario de conocimiento previo (5 preguntas).
 * - Paso 6 y 7: Estímulo dividido en bloques (Audio MP3 o Video MP4 según grupo G1-G8)
 *               intercalado con las 25 preguntas; bloqueo de "Elegir" en ítems 16-25
 *               y tarjetas minimalistas con ícono de flecha en ítems 1-15.
 * - Paso 8: Cierre hipotético con 15 preguntas reales y 10 selecciones exactas en verde.
 * - Cola continua resiliente con IndexedDB y cero retroalimentación al participante.
 */

(function () {
  "use strict";

  // ==========================================================================
  // 1. ESTADO DE LA SESIÓN
  // ==========================================================================
  const state = {
    clave: "",
    grupo: "",
    dispositivo: detectarDispositivo(),
    folderId: null,
    folderUrl: null,
    sheetId: null,
    sheetUrl: null,
    datosIniciales: {},

    // Cronómetros
    experimentoInicioMs: null,
    itemInicioMs: null,

    // Flujo por bloques intercalados
    currentBlockIndex: 0,       // 0..2 en APP_CONFIG.BLOQUES_ESTRUCTURA
    currentBlockQuestionPos: 0, // posición dentro del arreglo bloque.preguntas
    currentItemNum: 1,          // número global 1..25
    currentModality: null,
    selectedMcqOption: null,
    questionPlayed: false,
    baseMediaFinished: false,

    // Contadores de prueba
    modalityStats: { Escribir: 0, Hablar: 0, Elegir: 0 },

    // Grabador de voz
    mediaRecorder: null,
    audioStream: null,
    audioChunks: [],
    recordedBlob: null,
    recordedBlobUrl: null,
    recordedBase64: null,
    recordedMime: "",
    recTimerInterval: null,
    recSeconds: 0,

    // Cierre hipotético (15 ítems)
    closingState: APP_CONFIG.CIERRE_ITEMS.map(item => ({
      id: item.id,
      titulo: item.titulo,
      nivelComplejidad: item.nivelComplejidad,
      audio: item.audio,
      textoDemo: item.textoDemo,
      reproducido: false,
      seleccionado: false
    }))
  };

  // ==========================================================================
  // 2. MONITOR DE VERIFICACIÓN (SOLO MODO PRUEBA)
  // ==========================================================================
  function appendDemoLog(texto, tipo = "pending") {
    if (!APP_CONFIG.MODO_DEMO_SIN_AUDIOS) return;
    const list = document.getElementById("demoLogList");
    if (!list) return;
    const li = document.createElement("li");
    li.className = tipo;
    li.textContent = `[${new Date().toLocaleTimeString()}] ${texto}`;
    list.prepend(li);
  }

  function updateDemoStatsUI() {
    if (!APP_CONFIG.MODO_DEMO_SIN_AUDIOS) return;
    document.getElementById("statEscritas").textContent = state.modalityStats.Escribir;
    document.getElementById("statHabladas").textContent = state.modalityStats.Hablar;
    document.getElementById("statElegidas").textContent = state.modalityStats.Elegir;
  }

  function setDemoSessionLinks(folderUrl, sheetUrl) {
    if (!APP_CONFIG.MODO_DEMO_SIN_AUDIOS) return;
    const linkFolder = document.getElementById("demoLinkFolder");
    const linkSheet = document.getElementById("demoLinkSheet");
    if (folderUrl) {
      linkFolder.href = folderUrl;
      linkFolder.classList.remove("hidden");
    }
    if (sheetUrl) {
      linkSheet.href = sheetUrl;
      linkSheet.classList.remove("hidden");
    }
  }

  // ==========================================================================
  // 3. INDEXEDDB + COLA CONTINUA RESILIENTE DE ENVÍOS EN SEGUNDO PLANO
  // ==========================================================================
  const DB_NAME = "UNRC_EvaluacionAuditiva_DB";
  const STORE_NAME = "pending_queue";
  let dbInstance = null;
  let queueProcessing = false;
  const skippedTaskIds = new Set();

  function openDB() {
    return new Promise((resolve) => {
      if (!window.indexedDB) return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "taskId" });
        }
      };
      req.onsuccess = (e) => {
        dbInstance = e.target.result;
        resolve(dbInstance);
      };
      req.onerror = () => resolve(null);
    });
  }

  async function dbPutTask(task) {
    if (!dbInstance) return;
    return new Promise((resolve) => {
      const tx = dbInstance.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(task);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async function dbDeleteTask(taskId) {
    if (!dbInstance) return;
    return new Promise((resolve) => {
      const tx = dbInstance.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(taskId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async function dbGetAllTasks() {
    if (!dbInstance) return [];
    return new Promise((resolve) => {
      const tx = dbInstance.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });
  }

  function updateSyncBadge(mode, text) {
    const badge = document.getElementById("syncBadge");
    const label = document.getElementById("syncBadgeText");
    badge.classList.remove("hidden", "ok", "syncing", "warn");
    badge.classList.add(mode);
    label.textContent = text;
  }

  async function postToBackend(payload) {
    const res = await fetch(APP_CONFIG.BACKEND_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      throw new Error(`Error HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!data.ok) {
      throw new Error(data.error || "El servidor reportó un error.");
    }
    return data;
  }

  async function enqueueItemUpload(payload, labelDesc) {
    const task = {
      taskId: `${state.clave}_${payload.action}_${payload.itemNum || "end"}_${Date.now()}`,
      labelDesc: labelDesc || payload.action,
      payload
    };
    await dbPutTask(task);
    appendDemoLog(`En cola -> ${task.labelDesc}`, "pending");
    processUploadQueue();
  }

  async function processUploadQueue() {
    if (queueProcessing) return;
    queueProcessing = true;

    try {
      while (true) {
        const allTasks = await dbGetAllTasks();
        const runnable = allTasks.filter(t => !skippedTaskIds.has(t.taskId));
        if (runnable.length === 0) break;

        const task = runnable[0];
        let success = false;
        let lastErr = null;

        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            updateSyncBadge("syncing", `Guardando (${runnable.length})...`);
            await postToBackend(task.payload);
            success = true;
            break;
          } catch (err) {
            lastErr = err;
            await sleep(attempt * 1500);
          }
        }

        if (success) {
          await dbDeleteTask(task.taskId);
          appendDemoLog(`Guardado OK en Drive/Sheet -> ${task.labelDesc}`, "ok");
        } else {
          skippedTaskIds.add(task.taskId);
          appendDemoLog(`Error al subir (${task.labelDesc}): ${lastErr ? lastErr.message : "red"}`, "err");
        }
      }

      const remaining = await dbGetAllTasks();
      if (remaining.length > 0) {
        updateSyncBadge("warn", `${remaining.length} pendiente(s)`);
      } else {
        updateSyncBadge("ok", "Guardado en la nube");
      }
    } finally {
      queueProcessing = false;
    }
  }

  async function waitForQueueDrain() {
    while (queueProcessing) {
      await sleep(250);
    }
    const remaining = await dbGetAllTasks();
    if (remaining.length > 0) {
      skippedTaskIds.clear();
      await processUploadQueue();
    }
    return await dbGetAllTasks();
  }

  // ==========================================================================
  // 4. UTILIDADES GENERALES Y REPRODUCCIÓN DE AUDIO / VIDEO
  // ==========================================================================
  function detectarDispositivo() {
    const ua = navigator.userAgent || "";
    if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return "Tableta";
    if (/Mobi|Android|iPhone|iPod/i.test(ua)) return "Celular";
    return "Computadora";
  }

  function esModoDevSinBloqueos() {
    return Boolean(APP_CONFIG.MODO_DEMO_SIN_AUDIOS && APP_CONFIG.MODO_DESARROLLADOR_SIN_BLOQUEOS);
  }

  function permitirPausaMedia() {
    return APP_CONFIG.PERMITIR_PAUSAR_MEDIA !== false;
  }

  function truncarDecimales(num, decimales = 2) {
    const n = Number(num);
    if (!Number.isFinite(n)) return 0;
    const factor = Math.pow(10, decimales);
    return Math.trunc(n * factor) / factor;
  }

  function formatMMSS(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "00:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  function showAlert(id, msg) {
    const el = document.getElementById(id);
    if (!el) return;
    if (!msg) {
      el.classList.remove("show");
      el.textContent = "";
      return;
    }
    el.textContent = msg;
    el.classList.add("show");
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function setLoader(show, title = "Procesando...", message = "Por favor espera un momento.") {
    const overlay = document.getElementById("overlayLoader");
    document.getElementById("loaderTitle").textContent = title;
    document.getElementById("loaderMessage").textContent = message;
    overlay.classList.toggle("show", show);
  }

  const SCREEN_ORDER = [
    "screen-welcome",
    "screen-demographics",
    "screen-disposicionales",
    "screen-acustica",
    "screen-prior-knowledge",
    "screen-stimulus",
    "screen-questions",
    "screen-closing",
    "screen-done"
  ];

  function goToScreen(screenId) {
    stopAllAudiosAndSpeech();
    document.querySelectorAll(".screen").forEach(s => s.classList.remove("active"));
    const target = document.getElementById(screenId);
    if (target) target.classList.add("active");

    const idx = SCREEN_ORDER.indexOf(screenId);
    const pct = idx >= 0 ? Math.round((idx / (SCREEN_ORDER.length - 1)) * 100) : 0;
    document.getElementById("globalProgressBar").style.width = `${pct}%`;
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  let activeSpeechTimer = null;
  let activeSegmentTimer = null;
  let activeSpeechToken = 0;

  // Controlador único de reproducción activa (permite pausar/reanudar cualquier audio o video)
  const playbackCtrl = {
    key: null,
    mediaEl: null,
    isDemoSpeech: false,
    isPaused: false,
    isFinished: true,
    onPause: null,
    onResume: null,
    onStop: null,
    startWatch: null,
    stopWatch: null,
    getRelTimes: null
  };

  function resetPlaybackCtrl(notifyStop = false) {
    const prevOnStop = playbackCtrl.onStop;
    const wasActive = !playbackCtrl.isFinished && playbackCtrl.key !== null;

    playbackCtrl.key = null;
    playbackCtrl.mediaEl = null;
    playbackCtrl.isDemoSpeech = false;
    playbackCtrl.isPaused = false;
    playbackCtrl.isFinished = true;
    playbackCtrl.onPause = null;
    playbackCtrl.onResume = null;
    playbackCtrl.onStop = null;
    playbackCtrl.startWatch = null;
    playbackCtrl.stopWatch = null;
    playbackCtrl.getRelTimes = null;

    if (notifyStop && wasActive && typeof prevOnStop === "function") {
      try { prevOnStop(); } catch (_) {}
    }
  }

  function togglePauseForKey(key) {
    if (!permitirPausaMedia()) return false;
    if (playbackCtrl.key !== key || playbackCtrl.isFinished) return false;

    if (!playbackCtrl.isPaused) {
      // Pausar reproducción activa
      playbackCtrl.isPaused = true;
      if (typeof playbackCtrl.stopWatch === "function") playbackCtrl.stopWatch();
      if (playbackCtrl.isDemoSpeech) {
        if ("speechSynthesis" in window && window.speechSynthesis.speaking) {
          try { window.speechSynthesis.pause(); } catch (_) {}
        }
      } else if (playbackCtrl.mediaEl && !playbackCtrl.mediaEl.paused) {
        try { playbackCtrl.mediaEl.pause(); } catch (_) {}
      }
      const times = typeof playbackCtrl.getRelTimes === "function" ? playbackCtrl.getRelTimes() : { cur: 0, dur: 0 };
      if (typeof playbackCtrl.onPause === "function") playbackCtrl.onPause(times.cur, times.dur);
      return true;
    } else {
      // Reanudar reproducción pausada
      playbackCtrl.isPaused = false;
      if (playbackCtrl.isDemoSpeech) {
        if ("speechSynthesis" in window && window.speechSynthesis.paused) {
          try { window.speechSynthesis.resume(); } catch (_) {}
        }
        if (typeof playbackCtrl.startWatch === "function") playbackCtrl.startWatch();
      } else if (playbackCtrl.mediaEl) {
        const p = playbackCtrl.mediaEl.play();
        if (p && typeof p.catch === "function") p.catch(() => {});
        if (typeof playbackCtrl.startWatch === "function") playbackCtrl.startWatch();
      }
      const times = typeof playbackCtrl.getRelTimes === "function" ? playbackCtrl.getRelTimes() : { cur: 0, dur: 0 };
      if (typeof playbackCtrl.onResume === "function") playbackCtrl.onResume(times.cur, times.dur);
      return true;
    }
  }

  function stopAllAudiosAndSpeech() {
    activeSpeechToken++;
    if (activeSpeechTimer) {
      clearInterval(activeSpeechTimer);
      activeSpeechTimer = null;
    }
    if (activeSegmentTimer) {
      clearInterval(activeSegmentTimer);
      activeSegmentTimer = null;
    }
    resetPlaybackCtrl(true);
    ["baseAudioElement", "baseVideoElement", "questionAudioElement", "optionAudioElement", "closingAudioElement"].forEach(id => {
      const m = document.getElementById(id);
      if (m) {
        m.onplay = null;
        m.onloadedmetadata = null;
        m.ontimeupdate = null;
        m.onended = null;
        m.onerror = null;
        if (!m.paused) m.pause();
      }
    });
    stopOscillator();
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  function normalizarListaCandidatos(srcOrList) {
    const raw = Array.isArray(srcOrList) ? srcOrList : [srcOrList];
    const seen = new Set();
    const clean = [];
    raw.forEach(item => {
      const s = String(item || "").trim();
      if (!s) return;
      const encoded = encodeURI(s);
      if (!seen.has(encoded)) {
        seen.add(encoded);
        clean.push(encoded);
      }
    });
    return clean;
  }

  function reproducirMediaConRespaldo(mediaEl, srcOrList, textoDemo, callbacks = {}) {
    stopAllAudiosAndSpeech();
    const tokenActual = activeSpeechToken;
    const key = callbacks.key || null;
    const onStart = callbacks.onStart || (() => {});
    const onProgress = callbacks.onProgress || (() => {});
    const onEnd = callbacks.onEnd || (() => {});
    const onPause = callbacks.onPause || (() => {});
    const onResume = callbacks.onResume || (() => {});
    const onStop = callbacks.onStop || (() => {});
    const onMissingAll = callbacks.onMissingAll || (() => {});
    const segmento = callbacks.segmento || null;

    const candidatos = normalizarListaCandidatos(srcOrList);
    let idxCandidato = 0;
    let fallbackUsed = false;

    const lanzarDemoSpeech = () => {
      if (fallbackUsed || tokenActual !== activeSpeechToken) return;
      fallbackUsed = true;

      let fakePct = 15;
      const startSpeechWatch = () => {
        if (activeSpeechTimer) clearInterval(activeSpeechTimer);
        activeSpeechTimer = setInterval(() => {
          if (tokenActual !== activeSpeechToken || playbackCtrl.isPaused) return;
          fakePct = Math.min(95, fakePct + 15);
          onProgress(fakePct, 0, 0);
        }, 280);
      };
      const stopSpeechWatch = () => {
        if (activeSpeechTimer) {
          clearInterval(activeSpeechTimer);
          activeSpeechTimer = null;
        }
      };

      playbackCtrl.key = key;
      playbackCtrl.mediaEl = null;
      playbackCtrl.isDemoSpeech = true;
      playbackCtrl.isPaused = false;
      playbackCtrl.isFinished = false;
      playbackCtrl.onPause = onPause;
      playbackCtrl.onResume = onResume;
      playbackCtrl.onStop = onStop;
      playbackCtrl.startWatch = startSpeechWatch;
      playbackCtrl.stopWatch = stopSpeechWatch;
      playbackCtrl.getRelTimes = () => ({ cur: 0, dur: 0 });

      onStart(true);

      if ("speechSynthesis" in window && textoDemo) {
        const utter = new SpeechSynthesisUtterance(textoDemo);
        utter.lang = "es-MX";
        utter.rate = 1.05;
        onProgress(fakePct, 0, 0);
        startSpeechWatch();
        utter.onend = () => {
          if (tokenActual !== activeSpeechToken) return;
          stopSpeechWatch();
          resetPlaybackCtrl(false);
          onProgress(100, 0, 0);
          onEnd(true);
        };
        utter.onerror = () => {
          if (tokenActual !== activeSpeechToken) return;
          stopSpeechWatch();
          resetPlaybackCtrl(false);
          onProgress(100, 0, 0);
          onEnd(true);
        };
        window.speechSynthesis.speak(utter);
      } else {
        onProgress(100, 0, 0);
        setTimeout(() => {
          if (tokenActual === activeSpeechToken) {
            resetPlaybackCtrl(false);
            onEnd(true);
          }
        }, 800);
      }
    };

    if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS && APP_CONFIG.FORZAR_VOZ_SIMULADA_DEMO) {
      lanzarDemoSpeech();
      return;
    }

    const intentarSiguiente = () => {
      if (tokenActual !== activeSpeechToken) return;

      if (idxCandidato >= candidatos.length) {
        if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS) {
          lanzarDemoSpeech();
        } else {
          resetPlaybackCtrl(false);
          onMissingAll(candidatos[0] || "archivo multimedia");
          onEnd(false);
        }
        return;
      }

      const urlActual = candidatos[idxCandidato++];
      let yaFalloEste = false;
      let segmentoTerminado = false;
      let startedNotified = false;
      let inicioEf = 0;
      let finEf = null;

      const limpiarRelojSegmento = () => {
        if (activeSegmentTimer) {
          clearInterval(activeSegmentTimer);
          activeSegmentTimer = null;
        }
      };

      const calcularLimitesSegmento = () => {
        const durTotal = Number.isFinite(mediaEl.duration) && mediaEl.duration > 0 ? mediaEl.duration : null;
        if (!segmento) {
          inicioEf = 0;
          finEf = durTotal;
          return;
        }
        const reqIni = Math.max(0, Number(segmento.inicioSeg) || 0);
        const reqFin = (segmento.finSeg !== null && segmento.finSeg !== undefined && Number.isFinite(Number(segmento.finSeg)))
          ? Number(segmento.finSeg)
          : null;

        if (durTotal !== null) {
          inicioEf = reqIni < durTotal ? reqIni : 0;
          finEf = reqFin !== null ? Math.min(durTotal, reqFin) : durTotal;
          if (finEf <= inicioEf) finEf = durTotal;
        } else {
          inicioEf = reqIni;
          finEf = reqFin;
        }
      };

      const getRelTimes = () => {
        calcularLimitesSegmento();
        const curAbs = mediaEl.currentTime || 0;
        if (finEf !== null && finEf > inicioEf) {
          return {
            cur: Math.max(0, curAbs - inicioEf),
            dur: Math.max(0.1, finEf - inicioEf)
          };
        }
        return {
          cur: curAbs,
          dur: Number.isFinite(mediaEl.duration) && mediaEl.duration > 0 ? mediaEl.duration : 0
        };
      };

      const finalizarReproduccion = (durRel) => {
        if (segmentoTerminado || tokenActual !== activeSpeechToken) return;
        segmentoTerminado = true;
        limpiarRelojSegmento();
        if (!mediaEl.paused) {
          try { mediaEl.pause(); } catch (_) {}
        }
        resetPlaybackCtrl(false);
        const d = Number.isFinite(durRel) && durRel > 0 ? durRel : (mediaEl.duration || 0);
        onProgress(100, d, d);
        onEnd(false);
      };

      const actualizarProgreso = () => {
        if (segmentoTerminado || playbackCtrl.isPaused || tokenActual !== activeSpeechToken) return;
        calcularLimitesSegmento();

        const curAbs = mediaEl.currentTime || 0;
        if (finEf !== null && curAbs >= finEf - 0.05) {
          finalizarReproduccion(Math.max(0.1, finEf - inicioEf));
          return;
        }

        if (finEf !== null && finEf > inicioEf) {
          const curRel = Math.max(0, curAbs - inicioEf);
          const durRel = Math.max(0.1, finEf - inicioEf);
          onProgress(Math.min(100, (curRel / durRel) * 100), curRel, durRel);
        } else if (mediaEl.duration > 0) {
          onProgress((curAbs / mediaEl.duration) * 100, curAbs, mediaEl.duration);
        }
      };

      const iniciarRelojSegmento = () => {
        limpiarRelojSegmento();
        if (segmento) {
          activeSegmentTimer = setInterval(actualizarProgreso, 80);
        }
      };

      const manejarFallo = () => {
        if (yaFalloEste || tokenActual !== activeSpeechToken) return;
        yaFalloEste = true;
        limpiarRelojSegmento();
        mediaEl.dataset.loadedUrl = "";
        intentarSiguiente();
      };

      mediaEl.onplay = () => {
        if (tokenActual !== activeSpeechToken) return;
        playbackCtrl.key = key;
        playbackCtrl.mediaEl = mediaEl;
        playbackCtrl.isDemoSpeech = false;
        playbackCtrl.isPaused = false;
        playbackCtrl.isFinished = false;
        playbackCtrl.onPause = onPause;
        playbackCtrl.onResume = onResume;
        playbackCtrl.onStop = onStop;
        playbackCtrl.startWatch = iniciarRelojSegmento;
        playbackCtrl.stopWatch = limpiarRelojSegmento;
        playbackCtrl.getRelTimes = getRelTimes;

        if (!startedNotified) {
          startedNotified = true;
          onStart(false);
        }
        iniciarRelojSegmento();
      };
      mediaEl.ontimeupdate = actualizarProgreso;
      mediaEl.onended = () => {
        calcularLimitesSegmento();
        const durRel = (finEf !== null && finEf > inicioEf) ? (finEf - inicioEf) : (mediaEl.duration || 0);
        finalizarReproduccion(durRel);
      };
      mediaEl.onerror = manejarFallo;

      const iniciarEnPosicion = () => {
        if (tokenActual !== activeSpeechToken || yaFalloEste) return;
        calcularLimitesSegmento();
        try {
          mediaEl.currentTime = inicioEf;
        } catch (_) {}

        const playPromise = mediaEl.play();
        if (playPromise !== undefined) {
          playPromise.catch((err) => {
            if (err && err.name !== "AbortError") {
              manejarFallo();
            }
          });
        }
      };

      // Reutilizar el mismo archivo ya cargado entre Bloques 1, 2 y 3 para evitar redescargar 35 MB
      const yaCargadoMismoArchivo = mediaEl.dataset.loadedUrl === urlActual && mediaEl.readyState >= 1;
      if (yaCargadoMismoArchivo) {
        iniciarEnPosicion();
      } else {
        mediaEl.dataset.loadedUrl = urlActual;
        mediaEl.onloadedmetadata = () => {
          mediaEl.onloadedmetadata = null;
          iniciarEnPosicion();
        };
        mediaEl.src = urlActual;
        try { mediaEl.load(); } catch (_) {}
      }
    };

    intentarSiguiente();
  }

  function aplicarMediaManifestSiExiste() {
    const manifest = window.MEDIA_MANIFEST;
    if (!manifest || typeof manifest !== "object") return;

    if (manifest.logo) {
      APP_CONFIG.LOGO_URL = manifest.logo;
      APP_CONFIG.LOGO_CANDIDATOS = [manifest.logo].concat(APP_CONFIG.LOGO_CANDIDATOS || []);
    }

    if (manifest.grupos) {
      Object.keys(manifest.grupos).forEach(cod => {
        const gCfg = APP_CONFIG.GRUPOS[cod];
        const mGrupo = manifest.grupos[cod];
        if (!gCfg || !mGrupo) return;
        gCfg.divididoEnBloques = Boolean(mGrupo.divididoEnBloques);
        if (Array.isArray(mGrupo.bloquesMedia) && mGrupo.bloquesMedia.length > 0) {
          gCfg.bloquesMedia = mGrupo.bloquesMedia.map((ruta, i) => {
            if (ruta) return [ruta];
            return gCfg.bloquesMedia[i] || [];
          });
        }
      });
    }

    if (manifest.preguntas) {
      APP_CONFIG.PREGUNTAS.forEach(q => {
        const rutaQ = manifest.preguntas[String(q.num)];
        if (rutaQ) q.audioPregunta = [rutaQ];
      });
    }

    if (manifest.opciones) {
      APP_CONFIG.PREGUNTAS.forEach(q => {
        const mapaOpts = manifest.opciones[String(q.num)];
        if (!mapaOpts || !Array.isArray(q.opciones)) return;
        q.opciones.forEach(opt => {
          if (mapaOpts[opt.letra]) opt.audio = [mapaOpts[opt.letra]];
        });
      });
    }

    if (manifest.seleccionar) {
      APP_CONFIG.CIERRE_ITEMS.forEach(item => {
        const rutaC = manifest.seleccionar[item.id];
        if (rutaC) {
          item.audio = [rutaC];
          const stItem = state.closingState.find(s => s.id === item.id);
          if (stItem) stItem.audio = [rutaC];
        }
      });
    }
  }

  function cargarLogoConRespaldo() {
    const logoImg = document.getElementById("brandLogoImg");
    const logoFallback = document.getElementById("brandLogoFallback");
    const lista = normalizarListaCandidatos(
      [APP_CONFIG.LOGO_URL].concat(APP_CONFIG.LOGO_CANDIDATOS || [])
    );
    let idx = 0;

    const probarSiguiente = () => {
      if (idx >= lista.length) return;
      logoImg.src = lista[idx++];
    };

    logoImg.onload = () => {
      logoImg.classList.remove("hidden");
      logoFallback.classList.add("hidden");
    };
    logoImg.onerror = probarSiguiente;
    probarSiguiente();
  }

  // ==========================================================================
  // 5. INICIALIZACIÓN DE INTERFAZ Y PARÁMETROS URL
  // ==========================================================================
  async function initApp() {
    await openDB();

    const oldTasks = await dbGetAllTasks();
    for (const t of oldTasks) {
      await dbDeleteTask(t.taskId);
    }
    skippedTaskIds.clear();

    document.getElementById("headerInstitucion").textContent = APP_CONFIG.INSTITUCION;
    document.getElementById("headerProyecto").textContent = APP_CONFIG.PROYECTO_TITULO;

    if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS) {
      const badge = document.getElementById("demoBadge");
      badge.classList.remove("hidden");
      if (esModoDevSinBloqueos()) {
        badge.textContent = "MODO DEV (SIN BLOQUEOS)";
        document.querySelectorAll(".dev-only").forEach(el => el.classList.remove("hidden"));
      }
      document.getElementById("demoQuickStartBox").classList.remove("hidden");
      document.getElementById("demoDebugDrawer").classList.remove("hidden");
    }

    aplicarMediaManifestSiExiste();
    cargarLogoConRespaldo();

    const selectGrupo = document.getElementById("selectGrupo");
    Object.values(APP_CONFIG.GRUPOS).forEach(g => {
      const opt = document.createElement("option");
      opt.value = g.codigo;
      opt.textContent = g.etiquetaSelector;
      selectGrupo.appendChild(opt);
    });

    const params = new URLSearchParams(window.location.search);
    const paramGrupo = (params.get("grupo") || "").trim().toUpperCase();
    const paramClave = (params.get("clave") || "").trim();

    if (paramGrupo && APP_CONFIG.GRUPOS[paramGrupo]) {
      selectGrupo.value = paramGrupo;
      selectGrupo.disabled = true;
      document.getElementById("grupoHint").textContent = "Grupo preasignado automáticamente mediante el enlace.";
    }
    if (paramClave) {
      document.getElementById("inputClave").value = paramClave;
    }

    const btnToggleLog = document.getElementById("btnToggleDemoLog");
    btnToggleLog.addEventListener("click", () => {
      const body = document.getElementById("demoDrawerBody");
      const hidden = body.classList.toggle("hidden");
      btnToggleLog.textContent = hidden ? "Ver registro" : "Ocultar registro";
    });

    // Atajos de navegación rápida para desarrolladores (solo activos en Modo Dev)
    const btnDevNextBlock = document.getElementById("btnDevNextBlock");
    if (btnDevNextBlock) {
      btnDevNextBlock.addEventListener("click", () => {
        if (!esModoDevSinBloqueos()) return;
        if (!state.sheetId) {
          alert("Primero inicia una sesión (con 'Ir directo al Bloque 1' o completando hasta el Paso 5).");
          return;
        }
        if (state.currentBlockIndex < APP_CONFIG.BLOQUES_ESTRUCTURA.length - 1) {
          state.currentBlockIndex++;
          prepareStimulusBlock(state.currentBlockIndex);
          goToScreen("screen-stimulus");
        } else {
          renderClosingGrid();
          goToScreen("screen-closing");
        }
      });
    }

    const btnDevGoClosing = document.getElementById("btnDevGoClosing");
    if (btnDevGoClosing) {
      btnDevGoClosing.addEventListener("click", () => {
        if (!esModoDevSinBloqueos()) return;
        if (!state.sheetId) {
          alert("Primero inicia una sesión para poder probar el cierre y guardado en Drive.");
          return;
        }
        renderClosingGrid();
        goToScreen("screen-closing");
      });
    }

    // Botón rápido en Modo Prueba: crea sesión real y salta al Bloque 1
    document.getElementById("btnDemoQuickStart").addEventListener("click", async () => {
      const claveInput = document.getElementById("inputClave").value.trim() || `P-PRUEBA_${String(Math.floor(Math.random() * 900 + 100))}`;
      const grupoInput = document.getElementById("selectGrupo").value || "G3";

      state.clave = claveInput;
      state.grupo = grupoInput;
      state.datosIniciales = {
        consentimiento: true,
        semestre: "Cuarto",
        edad: 21,
        genero: "Prefiero no responder",
        carrera: "Psicología (Prueba)",
        ultimoNivelEstudios: "Bachillerato / Preparatoria",
        disposicionales: {
          estadoFisico: "Ninguna",
          estadoEmocional: "Tranquilo/a",
          lugar: "Estudio/cuarto de estudio",
          actividadPrevia: "Me encontraba tranquilo/descansando",
          actividadPreviaOtro: ""
        },
        precurrentes: {
          escucharOtros: "Bueno",
          atencionClase: "Bueno",
          puntoVista: "Bueno",
          tonosRitmos: "Bueno",
          psicologiaClinica: "Bueno"
        },
        pruebaAcustica: {
          tipoSalida: "Audífonos alámbricos",
          calibracionRealizada: true,
          p1GravesHz: 45,
          p1GravesSeg: 2.5,
          p2AscendenteHz: 16500,
          p2AscendenteSeg: 17.0,
          p3DescendenteHz: 16200,
          p3DescendenteSeg: 7.6,
          p4EscalonesHz: 16000,
          promedioAgudosHz: 16233,
          edadAuditivaPromedio: "20 - 24 años",
          dispersionHz: 500,
          consistencia: "Alta",
          claridad: "Sí",
          molestia: "No"
        },
        conocimientoPrevio: APP_CONFIG.CONOCIMIENTO_PREVIO_PREGUNTAS.map(p => ({
          num: p.num,
          pregunta: p.pregunta,
          respuesta: p.claveCorrecta,
          claveCorrecta: p.claveCorrecta
        }))
      };

      showAlert("alert-welcome", "");
      setLoader(true, "Creando sesión de prueba v6...", "Generando subcarpeta y Google Sheet individual en tu Drive.");

      try {
        const res = await postToBackend({
          action: "init_session",
          clave: state.clave,
          grupo: state.grupo,
          dispositivo: state.dispositivo,
          datosIniciales: state.datosIniciales
        });

        state.folderId = res.folderId;
        state.folderUrl = res.folderUrl;
        state.sheetId = res.sheetId;
        state.sheetUrl = res.sheetUrl;
        state.experimentoInicioMs = performance.now();

        updateSyncBadge("ok", "Sesión de prueba activa");
        setDemoSessionLinks(res.folderUrl, res.sheetUrl);
        appendDemoLog(`Sesión creada (${state.clave} / ${state.grupo}) -> Subcarpeta y Sheet listos`, "ok");

        setLoader(false);
        state.currentBlockIndex = 0;
        prepareStimulusBlock(0);
        goToScreen("screen-stimulus");
      } catch (err) {
        setLoader(false);
        showAlert("alert-welcome", `No se pudo iniciar la sesión de prueba: ${err.message}`);
      }
    });

    buildLikertPrecurrentes();
    buildPriorKnowledgeForm();
    setupNavigationAndForms();
    setupAcusticaModule();
    setupPriorKnowledgeModule();
    setupStimulusModule();
    setupQuestionsModule();
    setupClosingModule();
  }

  // ==========================================================================
  // 6. FORMULARIOS INICIALES (PANTALLAS 1 A 3 - RESPUESTA ÚNICA EN PASO 3)
  // ==========================================================================
  const PRECURRENTES_ITEMS = [
    { key: "escucharOtros", texto: "1. Tu habilidad para escuchar con atención a otras personas" },
    { key: "atencionClase", texto: "2. Tu capacidad para mantener la atención durante una clase o exposición" },
    { key: "puntoVista", texto: "3. Tu disposición para comprender distintos puntos de vista al escuchar" },
    { key: "tonosRitmos", texto: "4. Tu facilidad para distinguir tonos de voz, ritmos y énfasis al hablar" },
    { key: "psicologiaClinica", texto: "5. Tu nivel de familiaridad previa con el tema de la sesión" }
  ];
  const LIKERT_OPTIONS = ["Muy malo", "Malo", "Regular", "Bueno", "Muy bueno"];

  function buildLikertPrecurrentes() {
    const container = document.getElementById("likertPrecurrentes");
    container.innerHTML = "";
    PRECURRENTES_ITEMS.forEach(item => {
      const row = document.createElement("div");
      row.className = "likert-row";
      row.innerHTML = `
        <div class="likert-question">${item.texto}</div>
        <div class="likert-scale">
          ${LIKERT_OPTIONS.map(opt => `
            <label>
              <input type="radio" name="prec_${item.key}" value="${opt}">
              <span>${opt}</span>
            </label>
          `).join("")}
        </div>
      `;
      container.appendChild(row);
    });
  }

  function setupNavigationAndForms() {
    document.querySelectorAll("[data-back]").forEach(btn => {
      btn.addEventListener("click", () => goToScreen(btn.dataset.back));
    });

    document.getElementById("inputActividadPrevia").addEventListener("change", (e) => {
      document.getElementById("wrapActividadOtro").classList.toggle("hidden", e.target.value !== "Otro");
    });

    document.getElementById("btnStartWelcome").addEventListener("click", () => {
      const clave = document.getElementById("inputClave").value.trim();
      const grupo = document.getElementById("selectGrupo").value;
      const consent = document.getElementById("checkConsentimiento").checked;

      if (!clave) return showAlert("alert-welcome", "Por favor ingresa tu clave de participante.");
      if (!grupo) return showAlert("alert-welcome", "Por favor selecciona el grupo asignado.");
      if (!consent) return showAlert("alert-welcome", "Debes aceptar el consentimiento informado para continuar.");

      showAlert("alert-welcome", "");
      state.clave = clave;
      state.grupo = grupo;
      state.datosIniciales.consentimiento = true;
      goToScreen("screen-demographics");
    });

    document.getElementById("btnNextDemographics").addEventListener("click", () => {
      const semestre = document.getElementById("inputSemestre").value;
      const edad = document.getElementById("inputEdad").value.trim();
      const genero = document.getElementById("inputGenero").value;
      const carrera = document.getElementById("inputCarrera").value.trim();
      const nivel = document.getElementById("inputNivelEstudios").value;

      if (!semestre || !edad || !genero || !carrera || !nivel) {
        return showAlert("alert-demographics", "Completa todos los campos antes de continuar.");
      }

      showAlert("alert-demographics", "");
      state.datosIniciales.semestre = semestre;
      state.datosIniciales.edad = Number(edad);
      state.datosIniciales.genero = genero;
      state.datosIniciales.carrera = carrera;
      state.datosIniciales.ultimoNivelEstudios = nivel;
      goToScreen("screen-disposicionales");
    });

    document.getElementById("btnNextDisposicionales").addEventListener("click", () => {
      const fisicoChecked = document.querySelector('input[name="estadoFisico"]:checked');
      const emocionalChecked = document.querySelector('input[name="estadoEmocional"]:checked');
      const lugar = document.getElementById("inputLugar").value;
      const actividadPrevia = document.getElementById("inputActividadPrevia").value;
      const actividadPreviaOtro = document.getElementById("inputActividadOtro").value.trim();

      if (!fisicoChecked) return showAlert("alert-disposicionales", "Selecciona una opción en condición física (o marca Ninguna).");
      if (!emocionalChecked) return showAlert("alert-disposicionales", "Selecciona una opción en situación emocional.");
      if (!lugar || !actividadPrevia) return showAlert("alert-disposicionales", "Completa tu lugar actual y actividad previa.");
      if (actividadPrevia === "Otro" && !actividadPreviaOtro) return showAlert("alert-disposicionales", "Especifica la actividad que realizabas.");

      const precurrentes = {};
      for (const item of PRECURRENTES_ITEMS) {
        const checked = document.querySelector(`input[name="prec_${item.key}"]:checked`);
        if (!checked) return showAlert("alert-disposicionales", "Responde las 5 preguntas de autoevaluación antes de continuar.");
        precurrentes[item.key] = checked.value;
      }

      showAlert("alert-disposicionales", "");
      state.datosIniciales.disposicionales = {
        estadoFisico: fisicoChecked.value,
        estadoEmocional: emocionalChecked.value,
        lugar,
        actividadPrevia,
        actividadPreviaOtro
      };
      state.datosIniciales.precurrentes = precurrentes;
      goToScreen("screen-acustica");
    });
  }

  // ==========================================================================
  // 7. PANTALLA 4: TAMIZAJE ACÚSTICO DE 4 PRUEBAS (COMPACTO Y CLARO)
  // ==========================================================================
  const AC_CFG = APP_CONFIG.ACUSTICA_CONFIG;

  const acState = {
    activeSubtest: 1,
    calibracionRealizada: false,
    p1: { done: false, hz: null, seg: null },
    p2: { done: false, hz: null, seg: null, edad: null },
    p3: { done: false, hz: null, seg: null, edad: null },
    p4: { done: false, hz: null, edad: null, stepIdx: 0, running: false, highestConfirmedHz: null, stepResults: {} },
    summary: {
      promedioAgudosHz: null,
      edadAuditivaPromedio: null,
      dispersionHz: null,
      consistencia: null
    }
  };

  let audioCtx = null;
  let oscNode = null;
  let gainNode = null;
  let sweepRunning = false;
  let sweepElapsedSec = 0;
  let sweepLastTickMs = 0;
  let sweepRafId = null;
  let pulseIntervalId = null;
  let calibTimeoutId = null;

  function ensureAudioContext() {
    const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx) audioCtx = new AudioCtxClass();
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }

  function formatHz(hz) {
    if (hz === null || hz === undefined || !Number.isFinite(Number(hz))) return "Pendiente";
    return `${Math.round(Number(hz)).toLocaleString("es-MX")} Hz`;
  }

  function estimarEdadAuditiva(hz) {
    const f = Number(hz);
    if (!Number.isFinite(f)) return "En espera";
    if (f < 8000) return "60+ años (< 8 kHz)";
    if (f >= 18500) return "< 18 años";
    if (f >= 17500) return "< 20 años";
    if (f >= 16000) return "20 - 24 años";
    if (f >= 15000) return "25 - 29 años";
    if (f >= 14000) return "30 - 39 años";
    if (f >= 12000) return "40 - 49 años";
    if (f >= 10000) return "50 - 59 años";
    return "60+ años";
  }

  function obtenerBandaFrecuencia(hz) {
    if (hz < 250) return "Graves profundos";
    if (hz < 1000) return "Graves / Medios-bajos";
    if (hz < 8000) return "Medios";
    if (hz < 14000) return "Agudos medios";
    return "Agudos altos (edad auditiva)";
  }

  function calcularFrecuenciaSubtest(subtest, seg) {
    if (subtest === 1) {
      const dur = AC_CFG.DURACION_P1_GRAVES_SEG;
      const ratio = Math.min(1, Math.max(0, seg / dur));
      return Math.round(20 * Math.pow(50, ratio));
    }
    if (subtest === 2) {
      const dur = AC_CFG.DURACION_P2_ASCENDENTE_SEG;
      const ratio = Math.min(1, Math.max(0, seg / dur));
      return Math.round(8000 + 12000 * ratio);
    }
    if (subtest === 3) {
      const dur = AC_CFG.DURACION_P3_DESCENDENTE_SEG;
      const ratio = Math.min(1, Math.max(0, seg / dur));
      return Math.round(20000 - 12000 * ratio);
    }
    return 8000;
  }

  function duracionSubtest(subtest) {
    if (subtest === 1) return AC_CFG.DURACION_P1_GRAVES_SEG;
    if (subtest === 2) return AC_CFG.DURACION_P2_ASCENDENTE_SEG;
    if (subtest === 3) return AC_CFG.DURACION_P3_DESCENDENTE_SEG;
    return 1;
  }

  function startSmoothTone(freqHz, gainTarget = AC_CFG.GANANCIA_SEGURA) {
    stopOscillator();
    const ctx = ensureAudioContext();
    const now = ctx.currentTime;
    const rampSec = (AC_CFG.RAMP_MS || 45) / 1000;

    oscNode = ctx.createOscillator();
    gainNode = ctx.createGain();
    oscNode.type = "sine";
    oscNode.frequency.setValueAtTime(freqHz, now);

    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.linearRampToValueAtTime(gainTarget, now + rampSec);

    oscNode.connect(gainNode);
    gainNode.connect(ctx.destination);
    oscNode.start(now);
  }

  function playSingleSmoothPulse(freqHz, durationMs = 650, gainTarget = AC_CFG.GANANCIA_SEGURA) {
    const ctx = ensureAudioContext();
    const now = ctx.currentTime;
    const rampSec = (AC_CFG.RAMP_MS || 45) / 1000;
    const totalSec = durationMs / 1000;

    const localOsc = ctx.createOscillator();
    const localGain = ctx.createGain();
    localOsc.type = "sine";
    localOsc.frequency.setValueAtTime(freqHz, now);

    localGain.gain.setValueAtTime(0.0001, now);
    localGain.gain.linearRampToValueAtTime(gainTarget, now + rampSec);
    localGain.gain.setValueAtTime(gainTarget, Math.max(now + rampSec, now + totalSec - rampSec));
    localGain.gain.linearRampToValueAtTime(0.0001, now + totalSec);

    localOsc.connect(localGain);
    localGain.connect(ctx.destination);
    localOsc.start(now);
    localOsc.stop(now + totalSec + 0.02);
  }

  function stopOscillator() {
    sweepRunning = false;
    acState.p4.running = false;
    if (sweepRafId) {
      cancelAnimationFrame(sweepRafId);
      sweepRafId = null;
    }
    if (pulseIntervalId) {
      clearInterval(pulseIntervalId);
      pulseIntervalId = null;
    }
    if (calibTimeoutId) {
      clearTimeout(calibTimeoutId);
      calibTimeoutId = null;
    }

    if (oscNode && gainNode && audioCtx) {
      const oldOsc = oscNode;
      const oldGain = gainNode;
      const now = audioCtx.currentTime;
      const rampSec = (AC_CFG.RAMP_MS || 45) / 1000;
      try {
        oldGain.gain.cancelScheduledValues(now);
        oldGain.gain.setValueAtTime(Math.max(0.0001, oldGain.gain.value), now);
        oldGain.gain.linearRampToValueAtTime(0.0001, now + rampSec);
        oldOsc.stop(now + rampSec + 0.02);
      } catch (e) {
        try { oldOsc.stop(); } catch (_) {}
      }
    }
    oscNode = null;
    gainNode = null;

    const pulseLbl = document.getElementById("acusticaPulseLabel");
    if (pulseLbl) pulseLbl.textContent = "Sin sonido";
  }

  function buildAgeLadder() {
    const grid = document.getElementById("ageLadderGrid");
    if (!grid) return;
    grid.innerHTML = "";
    AC_CFG.ESCALONES_P4.forEach(step => {
      const div = document.createElement("div");
      div.className = "age-rung";
      div.dataset.hz = step.hz;
      div.innerHTML = `
        <span class="rung-hz">${(step.hz / 1000).toFixed(step.hz % 1000 === 0 ? 0 : 1)} kHz</span>
        <span class="rung-age">${step.edad}</span>
      `;
      grid.appendChild(div);
    });
  }

  function highlightAgeLadder(currentHz) {
    const rungs = document.querySelectorAll("#ageLadderGrid .age-rung");
    const sub = acState.activeSubtest;

    let activeStepHz = null;
    if (currentHz !== null && currentHz >= 8000) {
      for (const s of AC_CFG.ESCALONES_P4) {
        if (currentHz >= s.hz) activeStepHz = s.hz;
      }
    }

    rungs.forEach(rung => {
      const hz = Number(rung.dataset.hz);
      rung.classList.remove("active-now", "confirmed", "missed");

      if (sub === 4) {
        const res = acState.p4.stepResults[hz];
        if (res === true) rung.classList.add("confirmed");
        if (res === false) rung.classList.add("missed");
        if (acState.p4.running && AC_CFG.ESCALONES_P4[acState.p4.stepIdx]?.hz === hz) {
          rung.classList.add("active-now");
        }
      } else if (sub === 2 || sub === 3) {
        if (activeStepHz === hz) rung.classList.add("active-now");
      }
    });
  }

  function updateDisplayReadout(hz, elapsedSec, progressPct, pulseMsg) {
    document.getElementById("acusticaHzBig").textContent = formatHz(hz);
    document.getElementById("acusticaBandLabel").textContent = obtenerBandaFrecuencia(hz);

    if (acState.activeSubtest === 1) {
      document.getElementById("acusticaAgeBig").textContent = "En espera";
      document.getElementById("acusticaAgeSub").textContent = "Aplica desde 8,000 Hz";
    } else {
      const edad = estimarEdadAuditiva(hz);
      document.getElementById("acusticaAgeBig").textContent = edad;
      document.getElementById("acusticaAgeSub").textContent = `Para ${formatHz(hz)}`;
    }

    document.getElementById("acusticaTimeBig").textContent = `${truncarDecimales(elapsedSec, 2).toFixed(2)} s`;
    document.getElementById("acusticaProgressFill").style.width = `${Math.min(100, Math.max(0, progressPct))}%`;
    if (pulseMsg !== undefined) {
      document.getElementById("acusticaPulseLabel").textContent = pulseMsg;
    }
    highlightAgeLadder(hz);
  }

  function renderSubtestView(subtestNum) {
    stopOscillator();
    acState.activeSubtest = subtestNum;
    acState.p4.running = false;
    sweepElapsedSec = 0;

    document.querySelectorAll(".acustica-step-tab").forEach(tab => {
      tab.classList.toggle("active", Number(tab.dataset.subtest) === subtestNum);
    });

    const pill = document.getElementById("acusticaTestPill");
    const inst = document.getElementById("acusticaTestInstruction");
    const controlsSweep = document.getElementById("controlsSweep");
    const controlsDiscrete = document.getElementById("controlsDiscrete");
    const btnStart = document.getElementById("btnSweepStart");
    const btnMark = document.getElementById("btnSweepMark");

    if (subtestNum === 1) {
      controlsSweep.classList.remove("hidden");
      controlsDiscrete.classList.add("hidden");
      pill.textContent = "Prueba 1 de 4 · Umbral grave (20 a 1,000 Hz)";
      inst.innerHTML = '¡ATENCIÓN! Presiona <strong>"▶ Iniciar prueba 1"</strong> y pulsa el <strong>BOTÓN VERDE "¡YA LO ESCUCHO!"</strong> en cuanto percibas el tono grave.';
      btnStart.textContent = acState.p1.done ? "▶ Repetir prueba 1" : "▶ Iniciar prueba 1";
      btnMark.textContent = "✓ ¡YA LO ESCUCHO!";
      btnMark.disabled = true;
      updateDisplayReadout(acState.p1.done ? acState.p1.hz : 20, acState.p1.done ? acState.p1.seg : 0, acState.p1.done ? 100 : 0, acState.p1.done ? "Registrada" : "Listo");
    } else if (subtestNum === 2) {
      controlsSweep.classList.remove("hidden");
      controlsDiscrete.classList.add("hidden");
      pill.textContent = "Prueba 2 de 4 · Agudos ascendente (8,000 a 20,000 Hz)";
      inst.innerHTML = '¡ATENCIÓN! El tono subirá lentamente. Pulsa el <strong>BOTÓN VERDE "¡DEJÉ DE ESCUCHAR!"</strong> en el instante exacto en que desaparezca el sonido.';
      btnStart.textContent = acState.p2.done ? "▶ Repetir prueba 2" : "▶ Iniciar prueba 2";
      btnMark.textContent = "✓ ¡DEJÉ DE ESCUCHAR!";
      btnMark.disabled = true;
      updateDisplayReadout(acState.p2.done ? acState.p2.hz : 8000, acState.p2.done ? acState.p2.seg : 0, acState.p2.done ? 100 : 0, acState.p2.done ? "Registrada" : "Listo");
    } else if (subtestNum === 3) {
      controlsSweep.classList.remove("hidden");
      controlsDiscrete.classList.add("hidden");
      pill.textContent = "Prueba 3 de 4 · Agudos descendente (20,000 a 8,000 Hz)";
      inst.innerHTML = '¡ATENCIÓN! El tono bajará desde 20,000 Hz (inaudible al inicio). Pulsa el <strong>BOTÓN VERDE "¡EMPECÉ A ESCUCHAR!"</strong> en cuanto logres oírlo.';
      btnStart.textContent = acState.p3.done ? "▶ Repetir prueba 3" : "▶ Iniciar prueba 3";
      btnMark.textContent = "✓ ¡EMPECÉ A ESCUCHAR!";
      btnMark.disabled = true;
      updateDisplayReadout(acState.p3.done ? acState.p3.hz : 20000, acState.p3.done ? acState.p3.seg : 0, acState.p3.done ? 100 : 0, acState.p3.done ? "Registrada" : "Listo");
    } else if (subtestNum === 4) {
      controlsSweep.classList.add("hidden");
      controlsDiscrete.classList.remove("hidden");
      pill.textContent = "Prueba 4 de 4 · Escalones discretos (8,000 a 18,500 Hz)";
      inst.innerHTML = '¡ATENCIÓN! Escucharás tonos pulsados paso a paso. Pulsa el <strong>BOTÓN VERDE "¡SÍ LO ESCUCHO!"</strong> mientras oigas el pulso, o <strong>"YA NO LO ESCUCHO"</strong> al dejar de oírlo.';
      document.getElementById("btnDiscreteStart").classList.remove("hidden");
      document.getElementById("btnDiscreteStart").textContent = acState.p4.done ? "▶ Repetir escalones" : "▶ Iniciar escalones (8,000 Hz)";
      document.getElementById("btnDiscreteYes").classList.add("hidden");
      document.getElementById("btnDiscreteNo").classList.add("hidden");
      updateDisplayReadout(acState.p4.done ? acState.p4.hz : 8000, 0, acState.p4.done ? 100 : 0, acState.p4.done ? "Registrada" : "Listo");
    }
  }

  function startCurrentSweep() {
    const sub = acState.activeSubtest;
    if (sub < 1 || sub > 3) return;

    sweepElapsedSec = 0;
    const initHz = calcularFrecuenciaSubtest(sub, 0);
    startSmoothTone(initHz, AC_CFG.GANANCIA_SEGURA);

    sweepRunning = true;
    sweepLastTickMs = performance.now();
    document.getElementById("btnSweepMark").disabled = false;
    document.getElementById("btnSweepStart").textContent = "⏸ Pausar";

    const dur = duracionSubtest(sub);

    const tick = (now) => {
      if (!sweepRunning) return;
      sweepElapsedSec += (now - sweepLastTickMs) / 1000;
      sweepLastTickMs = now;

      if (sweepElapsedSec >= dur) {
        sweepElapsedSec = dur;
        const finalHz = calcularFrecuenciaSubtest(sub, dur);
        updateDisplayReadout(finalHz, dur, 100, "Finalizado");
        registrarResultadoBarrido(sub, finalHz, dur);
        return;
      }

      const hz = calcularFrecuenciaSubtest(sub, sweepElapsedSec);
      if (oscNode && audioCtx) {
        oscNode.frequency.setTargetAtTime(hz, audioCtx.currentTime, 0.025);
      }
      updateDisplayReadout(hz, sweepElapsedSec, (sweepElapsedSec / dur) * 100, "Sonando...");
      sweepRafId = requestAnimationFrame(tick);
    };
    sweepRafId = requestAnimationFrame(tick);
  }

  function registrarResultadoBarrido(sub, hz, seg) {
    stopOscillator();
    const segTrunc = truncarDecimales(seg, 2);

    if (sub === 1) acState.p1 = { done: true, hz, seg: segTrunc };
    if (sub === 2) acState.p2 = { done: true, hz, seg: segTrunc, edad: estimarEdadAuditiva(hz) };
    if (sub === 3) acState.p3 = { done: true, hz, seg: segTrunc, edad: estimarEdadAuditiva(hz) };

    recalcularTamizajeAcustico();

    if (sub === 1 && !acState.p2.done) renderSubtestView(2);
    else if (sub === 2 && !acState.p3.done) renderSubtestView(3);
    else if (sub === 3 && !acState.p4.done) renderSubtestView(4);
    else renderSubtestView(sub);
  }

  function lanzarEscalonActual() {
    stopOscillator();
    const steps = AC_CFG.ESCALONES_P4;
    if (acState.p4.stepIdx >= steps.length) {
      finalizarPrueba4();
      return;
    }

    const step = steps[acState.p4.stepIdx];
    acState.p4.running = true;
    const pct = ((acState.p4.stepIdx + 1) / steps.length) * 100;
    updateDisplayReadout(step.hz, 0, pct, `Escalón ${acState.p4.stepIdx + 1}/${steps.length}`);

    playSingleSmoothPulse(step.hz, 650, AC_CFG.GANANCIA_SEGURA);
    pulseIntervalId = setInterval(() => {
      if (!acState.p4.running) return;
      playSingleSmoothPulse(step.hz, 650, AC_CFG.GANANCIA_SEGURA);
    }, 1050);
  }

  function finalizarPrueba4() {
    stopOscillator();
    acState.p4.running = false;
    const finalHz = acState.p4.highestConfirmedHz !== null ? acState.p4.highestConfirmedHz : 7500;
    acState.p4.hz = finalHz;
    acState.p4.edad = estimarEdadAuditiva(finalHz);
    acState.p4.done = true;

    document.getElementById("btnDiscreteStart").classList.remove("hidden");
    document.getElementById("btnDiscreteStart").textContent = "▶ Repetir escalones";
    document.getElementById("btnDiscreteYes").classList.add("hidden");
    document.getElementById("btnDiscreteNo").classList.add("hidden");

    updateDisplayReadout(finalHz, 0, 100, "Completada");
    recalcularTamizajeAcustico();
  }

  function recalcularTamizajeAcustico() {
    const actualizarTab = (num, done, valText) => {
      const tab = document.querySelector(`.acustica-step-tab[data-subtest="${num}"]`);
      if (tab) tab.classList.toggle("done", done);
      document.getElementById(`resVal${num}`).textContent = done ? valText : "Pendiente";
    };

    actualizarTab(1, acState.p1.done, formatHz(acState.p1.hz));
    actualizarTab(2, acState.p2.done, formatHz(acState.p2.hz));
    actualizarTab(3, acState.p3.done, formatHz(acState.p3.hz));
    actualizarTab(4, acState.p4.done, formatHz(acState.p4.hz));

    const agudosVals = [];
    if (acState.p2.done) agudosVals.push(acState.p2.hz);
    if (acState.p3.done) agudosVals.push(acState.p3.hz);
    if (acState.p4.done) agudosVals.push(acState.p4.hz);

    const badgeCons = document.getElementById("summaryConsistencyBadge");
    const noteEl = document.getElementById("summaryNote");

    if (agudosVals.length === 3) {
      const promedio = Math.round(agudosVals.reduce((a, b) => a + b, 0) / 3);
      const dispersion = Math.max(...agudosVals) - Math.min(...agudosVals);
      const edadProm = estimarEdadAuditiva(promedio);

      let consistencia = "Alta";
      let badgeClass = "alta";
      let nota = `Consistencia alta entre las pruebas agudas (diferencia de ${formatHz(dispersion)}).`;
      if (dispersion > 3000) {
        consistencia = "Baja";
        badgeClass = "baja";
        nota = `Diferencia amplia (${formatHz(dispersion)}). Puedes repetir cualquiera de las pruebas 2, 3 o 4 si deseas mayor precisión.`;
      } else if (dispersion > 1500) {
        consistencia = "Moderada";
        badgeClass = "moderada";
        nota = `Consistencia moderada (diferencia de ${formatHz(dispersion)}).`;
      }

      acState.summary = { promedioAgudosHz: promedio, edadAuditivaPromedio: edadProm, dispersionHz: dispersion, consistencia };

      document.getElementById("summaryAvgHz").textContent = formatHz(promedio);
      document.getElementById("summaryAvgAge").textContent = edadProm;
      document.getElementById("summaryRange").textContent = acState.p1.done
        ? `${formatHz(acState.p1.hz)} a ${formatHz(promedio)}`
        : `Hasta ${formatHz(promedio)}`;

      badgeCons.className = `consistency-badge ${badgeClass}`;
      badgeCons.textContent = `Consistencia ${consistencia}`;
      noteEl.textContent = nota;
    } else {
      const faltan = [1, 2, 3, 4].filter(n => !acState[`p${n}`].done).length;
      badgeCons.className = "consistency-badge pending";
      badgeCons.textContent = `Faltan ${faltan} prueba(s)`;
      if (agudosVals.length > 0) {
        const parcial = Math.round(agudosVals.reduce((a, b) => a + b, 0) / agudosVals.length);
        document.getElementById("summaryAvgHz").textContent = `${formatHz(parcial)} (parcial)`;
        document.getElementById("summaryAvgAge").textContent = estimarEdadAuditiva(parcial);
      } else {
        document.getElementById("summaryAvgHz").textContent = "Pendiente";
        document.getElementById("summaryAvgAge").textContent = "Pendiente";
      }
      document.getElementById("summaryRange").textContent = acState.p1.done ? `Desde ${formatHz(acState.p1.hz)}` : "Pendiente";
      noteEl.textContent = "Completa las 4 pruebas para calcular automáticamente el promedio.";
    }
  }

  function setupAcusticaModule() {
    buildAgeLadder();
    renderSubtestView(1);
    recalcularTamizajeAcustico();

    document.getElementById("btnCalibrar1000Hz").addEventListener("click", () => {
      stopOscillator();
      playSingleSmoothPulse(1000, 1400, AC_CFG.GANANCIA_SEGURA);
      acState.calibracionRealizada = true;
      const lbl = document.getElementById("calibStatusText");
      lbl.textContent = "✓ Sonando 1,000 Hz...";
      lbl.style.color = "#86efac";
      calibTimeoutId = setTimeout(() => {
        lbl.textContent = "✓ Calibración lista";
      }, 1500);
    });

    document.getElementById("acusticaStepper").addEventListener("click", (e) => {
      const tab = e.target.closest(".acustica-step-tab");
      if (!tab) return;
      renderSubtestView(Number(tab.dataset.subtest));
    });

    document.getElementById("btnSweepStart").addEventListener("click", () => {
      showAlert("alert-acustica", "");
      if (sweepRunning) {
        stopOscillator();
        document.getElementById("btnSweepStart").textContent = "▶ Reiniciar prueba";
        document.getElementById("btnSweepMark").disabled = true;
      } else {
        startCurrentSweep();
      }
    });

    document.getElementById("btnSweepMark").addEventListener("click", () => {
      if (!sweepRunning) return;
      const sub = acState.activeSubtest;
      const hz = calcularFrecuenciaSubtest(sub, sweepElapsedSec);
      registrarResultadoBarrido(sub, hz, sweepElapsedSec);
    });

    document.getElementById("btnSweepReset").addEventListener("click", () => {
      const sub = acState.activeSubtest;
      stopOscillator();
      if (sub === 1) acState.p1 = { done: false, hz: null, seg: null };
      if (sub === 2) acState.p2 = { done: false, hz: null, seg: null, edad: null };
      if (sub === 3) acState.p3 = { done: false, hz: null, seg: null, edad: null };
      recalcularTamizajeAcustico();
      renderSubtestView(sub);
    });

    document.getElementById("btnDiscreteStart").addEventListener("click", () => {
      showAlert("alert-acustica", "");
      acState.p4 = { done: false, hz: null, edad: null, stepIdx: 0, running: true, highestConfirmedHz: null, stepResults: {} };
      recalcularTamizajeAcustico();
      document.getElementById("btnDiscreteStart").classList.add("hidden");
      document.getElementById("btnDiscreteYes").classList.remove("hidden");
      document.getElementById("btnDiscreteNo").classList.remove("hidden");
      lanzarEscalonActual();
    });

    document.getElementById("btnDiscreteYes").addEventListener("click", () => {
      if (!acState.p4.running) return;
      const step = AC_CFG.ESCALONES_P4[acState.p4.stepIdx];
      acState.p4.stepResults[step.hz] = true;
      acState.p4.highestConfirmedHz = step.hz;
      acState.p4.stepIdx++;
      lanzarEscalonActual();
    });

    document.getElementById("btnDiscreteNo").addEventListener("click", () => {
      if (!acState.p4.running) return;
      const step = AC_CFG.ESCALONES_P4[acState.p4.stepIdx];
      acState.p4.stepResults[step.hz] = false;
      finalizarPrueba4();
    });

    document.getElementById("btnDiscreteReset").addEventListener("click", () => {
      stopOscillator();
      acState.p4 = { done: false, hz: null, edad: null, stepIdx: 0, running: false, highestConfirmedHz: null, stepResults: {} };
      recalcularTamizajeAcustico();
      renderSubtestView(4);
    });

    // Paso 4 -> Paso 5 (Conocimiento previo)
    document.getElementById("btnNextAcustica").addEventListener("click", () => {
      const tipoSalida = document.getElementById("inputTipoSalida").value;
      const claridad = document.getElementById("inputClaridad").value;
      const molestia = document.getElementById("inputMolestia").value;

      if (!tipoSalida) {
        return showAlert("alert-acustica", "Indica con qué tipo de audífonos o bocinas estás escuchando.");
      }
      if (!acState.p1.done || !acState.p2.done || !acState.p3.done || !acState.p4.done) {
        const primeraFaltante = [1, 2, 3, 4].find(n => !acState[`p${n}`].done);
        renderSubtestView(primeraFaltante);
        return showAlert("alert-acustica", `Completa las 4 pruebas auditivas antes de continuar (te falta la Prueba ${primeraFaltante}).`);
      }
      if (!claridad || !molestia) {
        return showAlert("alert-acustica", "Responde si escuchaste con claridad y si sentiste alguna molestia.");
      }

      stopAllAudiosAndSpeech();
      showAlert("alert-acustica", "");

      state.datosIniciales.pruebaAcustica = {
        tipoSalida,
        calibracionRealizada: acState.calibracionRealizada,
        p1GravesHz: acState.p1.hz,
        p1GravesSeg: acState.p1.seg,
        p2AscendenteHz: acState.p2.hz,
        p2AscendenteSeg: acState.p2.seg,
        p3DescendenteHz: acState.p3.hz,
        p3DescendenteSeg: acState.p3.seg,
        p4EscalonesHz: acState.p4.hz,
        promedioAgudosHz: acState.summary.promedioAgudosHz,
        edadAuditivaPromedio: acState.summary.edadAuditivaPromedio,
        dispersionHz: acState.summary.dispersionHz,
        consistencia: acState.summary.consistencia,
        claridad,
        molestia
      };

      goToScreen("screen-prior-knowledge");
    });

    const btnDevSkipAc = document.getElementById("btnDevSkipAcustica");
    if (btnDevSkipAc) {
      btnDevSkipAc.addEventListener("click", () => {
        if (!esModoDevSinBloqueos()) return;
        stopAllAudiosAndSpeech();
        state.datosIniciales.pruebaAcustica = {
          tipoSalida: document.getElementById("inputTipoSalida").value || "Audífonos alámbricos",
          calibracionRealizada: true,
          p1GravesHz: acState.p1.done ? acState.p1.hz : 45,
          p1GravesSeg: acState.p1.done ? acState.p1.seg : 2.5,
          p2AscendenteHz: acState.p2.done ? acState.p2.hz : 16500,
          p2AscendenteSeg: acState.p2.done ? acState.p2.seg : 17.0,
          p3DescendenteHz: acState.p3.done ? acState.p3.hz : 16200,
          p3DescendenteSeg: acState.p3.done ? acState.p3.seg : 7.6,
          p4EscalonesHz: acState.p4.done ? acState.p4.hz : 16000,
          promedioAgudosHz: acState.summary.promedioAgudosHz || 16233,
          edadAuditivaPromedio: acState.summary.edadAuditivaPromedio || "20 - 24 años",
          dispersionHz: acState.summary.dispersionHz !== null ? acState.summary.dispersionHz : 500,
          consistencia: acState.summary.consistencia || "Alta",
          claridad: document.getElementById("inputClaridad").value || "Sí",
          molestia: document.getElementById("inputMolestia").value || "No"
        };
        goToScreen("screen-prior-knowledge");
      });
    }
  }

  // ==========================================================================
  // 8. PANTALLA 5 (NUEVA): CONOCIMIENTO PREVIO + INICIO DE SESIÓN EN BACKEND
  // ==========================================================================
  function buildPriorKnowledgeForm() {
    const container = document.getElementById("priorKnowledgeList");
    container.innerHTML = "";

    APP_CONFIG.CONOCIMIENTO_PREVIO_PREGUNTAS.forEach(item => {
      const card = document.createElement("div");
      card.className = "prior-card";
      card.innerHTML = `
        <div class="prior-q-title">${item.num}. ${item.pregunta}</div>
        <div class="prior-options">
          ${item.opciones.map(opt => `
            <label class="prior-opt-label">
              <input type="radio" name="prior_q_${item.num}" value="${opt.letra}">
              <span><strong>${opt.letra})</strong> ${opt.texto}</span>
            </label>
          `).join("")}
        </div>
      `;
      container.appendChild(card);
    });
  }

  function setupPriorKnowledgeModule() {
    document.getElementById("btnInitSession").addEventListener("click", async () => {
      const respuestasPrevias = [];
      for (const item of APP_CONFIG.CONOCIMIENTO_PREVIO_PREGUNTAS) {
        const checked = document.querySelector(`input[name="prior_q_${item.num}"]:checked`);
        if (!checked) {
          return showAlert("alert-prior", `Responde la pregunta ${item.num} de conocimiento previo antes de continuar.`);
        }
        respuestasPrevias.push({
          num: item.num,
          pregunta: item.pregunta,
          respuesta: checked.value,
          claveCorrecta: item.claveCorrecta
        });
      }

      showAlert("alert-prior", "");
      state.datosIniciales.conocimientoPrevio = respuestasPrevias;

      setLoader(true, "Preparando tu sesión...", "Creando tu registro individual seguro en el servidor.");

      try {
        const res = await postToBackend({
          action: "init_session",
          clave: state.clave,
          grupo: state.grupo,
          dispositivo: state.dispositivo,
          datosIniciales: state.datosIniciales
        });

        state.folderId = res.folderId;
        state.folderUrl = res.folderUrl;
        state.sheetId = res.sheetId;
        state.sheetUrl = res.sheetUrl;

        updateSyncBadge("ok", "Sesión activa");
        setDemoSessionLinks(res.folderUrl, res.sheetUrl);
        appendDemoLog(`Sesión iniciada (${state.clave} / ${state.grupo}) + Conocimiento previo guardado`, "ok");

        setLoader(false);
        state.currentBlockIndex = 0;
        prepareStimulusBlock(0);
        goToScreen("screen-stimulus");
      } catch (err) {
        setLoader(false);
        showAlert("alert-prior", `No se pudo conectar con el servidor (${err.message}). Verifica tu conexión e intenta de nuevo.`);
      }
    });

    const btnDevSkipPrior = document.getElementById("btnDevSkipPrior");
    if (btnDevSkipPrior) {
      btnDevSkipPrior.addEventListener("click", () => {
        if (!esModoDevSinBloqueos()) return;
        APP_CONFIG.CONOCIMIENTO_PREVIO_PREGUNTAS.forEach(item => {
          const targetRadio = document.querySelector(`input[name="prior_q_${item.num}"][value="${item.claveCorrecta}"]`)
            || document.querySelector(`input[name="prior_q_${item.num}"]`);
          if (targetRadio) targetRadio.checked = true;
        });
        document.getElementById("btnInitSession").click();
      });
    }
  }

  // ==========================================================================
  // 9. PANTALLA 6: ESTÍMULO POR BLOQUES (AUDIO MP3 O VIDEO MP4 SEGÚN GRUPO)
  // ==========================================================================
  function obtenerSegmentoBloque(grupoCfg, blockIdx) {
    if (!grupoCfg || grupoCfg.divididoEnBloques) return null;
    if (Array.isArray(grupoCfg.segmentos) && grupoCfg.segmentos[blockIdx]) {
      return grupoCfg.segmentos[blockIdx];
    }
    return null;
  }

  function setBaseMediaBtnUI(iconChar, labelText, disabled = false) {
    const iconEl = document.getElementById("btnPlayBaseIcon");
    const lblEl = document.getElementById("btnPlayBaseLabel");
    const btnEl = document.getElementById("btnPlayBaseMedia");
    if (iconEl) iconEl.textContent = iconChar;
    if (lblEl) lblEl.textContent = labelText;
    if (btnEl) btnEl.disabled = disabled;
  }

  function prepareStimulusBlock(blockIdx) {
    stopAllAudiosAndSpeech();
    state.currentBlockIndex = blockIdx;
    state.baseMediaFinished = false;

    const bloqueCfg = APP_CONFIG.BLOQUES_ESTRUCTURA[blockIdx];
    const grupoCfg = APP_CONFIG.GRUPOS[state.grupo];
    const esVideo = grupoCfg && grupoCfg.tipoMedia === "video";
    const seg = obtenerSegmentoBloque(grupoCfg, blockIdx);

    document.getElementById("stimulusKicker").textContent = `Paso 6 de 8 · Material (${esVideo ? "Audiovisual" : "Audio"})`;
    document.getElementById("stimulusBlockBadge").textContent = bloqueCfg.etiqueta;
    document.getElementById("stimulusBlockTitle").textContent = `Atiende el ${bloqueCfg.etiqueta}`;
    document.getElementById("stimulusBlockDesc").textContent =
      `Al terminar este bloque responderás ${bloqueCfg.preguntas.length} preguntas sobre lo que acabas de escuchar.`;

    setBaseMediaBtnUI("▶", `Reproducir ${bloqueCfg.etiqueta}`, false);
    document.getElementById("baseMediaProgress").style.width = "0%";

    let durTexto = "00:00";
    if (seg && seg.finSeg !== null && seg.finSeg !== undefined && Number.isFinite(Number(seg.finSeg))) {
      durTexto = formatMMSS(Math.max(0, Number(seg.finSeg) - (Number(seg.inicioSeg) || 0)));
    }
    document.getElementById("baseMediaStatus").textContent = `Listo para iniciar · 00:00 / ${durTexto}`;

    const btnStartQ = document.getElementById("btnStartBlockQuestions");
    // En Modo Dev se libera inmediatamente el botón para no esperar los 5 minutos completos
    btnStartQ.disabled = esModoDevSinBloqueos() ? false : APP_CONFIG.BLOQUEAR_AVANCE_HASTA_FIN_BASE;
    btnStartQ.textContent = `Responder preguntas del ${bloqueCfg.etiqueta}`;

    const videoBox = document.getElementById("stimulusVideoBox");
    const videoEl = document.getElementById("baseVideoElement");
    const videoDemo = document.getElementById("stimulusVideoDemoCard");

    if (esVideo) {
      videoBox.classList.remove("hidden");
      videoEl.classList.toggle("clickable-pause", permitirPausaMedia());
      if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS && APP_CONFIG.FORZAR_VOZ_SIMULADA_DEMO) {
        videoEl.classList.add("hidden");
        videoDemo.classList.remove("hidden");
        document.getElementById("videoDemoTitle").textContent = `${bloqueCfg.etiqueta} (${grupoCfg.codigo} · Video MP4)`;
      } else {
        videoEl.classList.remove("hidden");
        videoDemo.classList.add("hidden");
      }
    } else {
      videoBox.classList.add("hidden");
    }

    if (esModoDevSinBloqueos()) {
      showAlert("alert-stimulus", `Modo Dev activo: puedes pausar/reanudar el ${bloqueCfg.etiqueta} o saltar directo a sus preguntas sin esperar a que termine.`);
    } else if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS) {
      showAlert("alert-stimulus", `Modo Prueba activo: al reproducir sonará tu archivo real del ${bloqueCfg.etiqueta} (o voz simulada si falta).`);
    } else {
      showAlert("alert-stimulus", "");
    }
  }

  function setupStimulusModule() {
    const btnPlay = document.getElementById("btnPlayBaseMedia");
    const audioEl = document.getElementById("baseAudioElement");
    const videoEl = document.getElementById("baseVideoElement");
    const progressEl = document.getElementById("baseMediaProgress");
    const statusEl = document.getElementById("baseMediaStatus");
    const btnStartQ = document.getElementById("btnStartBlockQuestions");

    // Permitir hacer clic directamente sobre el video para pausar / reanudar
    videoEl.addEventListener("click", () => {
      if (permitirPausaMedia() && !btnPlay.disabled) {
        btnPlay.click();
      }
    });

    btnPlay.addEventListener("click", () => {
      // Si este bloque ya está reproduciéndose o pausado, alterna Pausa / Reanudar
      if (togglePauseForKey("base")) return;

      const bloqueCfg = APP_CONFIG.BLOQUES_ESTRUCTURA[state.currentBlockIndex];
      const grupoCfg = APP_CONFIG.GRUPOS[state.grupo];
      const esVideo = grupoCfg.tipoMedia === "video";
      const mediaEl = esVideo ? videoEl : audioEl;
      const mediaSrc = grupoCfg.bloquesMedia[state.currentBlockIndex] || "";

      if (!state.experimentoInicioMs) {
        state.experimentoInicioMs = performance.now();
      }

      // Si no se permite pausar ni repetir, deshabilita de inmediato; si se permite pausar, se queda habilitado como Pausar/Reanudar
      if (!permitirPausaMedia() && !APP_CONFIG.PERMITIR_REPETIR_AUDIO_BASE && !esModoDevSinBloqueos()) {
        btnPlay.disabled = true;
      }

      const demoText = `Material simulado del ${bloqueCfg.etiqueta} para el ${grupoCfg.etiquetaSelector}. Al terminar podrás contestar las preguntas de este bloque.`;

      const seg = obtenerSegmentoBloque(grupoCfg, state.currentBlockIndex);
      if (seg) {
        const iniFmt = formatMMSS(seg.inicioSeg || 0);
        const finFmt = seg.finSeg !== null && seg.finSeg !== undefined ? formatMMSS(seg.finSeg) : "fin";
        appendDemoLog(`Reproduciendo ${bloqueCfg.etiqueta} (${grupoCfg.codigo}) · corte ${iniFmt} a ${finFmt}`, "pending");
      }

      reproducirMediaConRespaldo(mediaEl, mediaSrc, demoText, {
        key: "base",
        segmento: seg,
        onStart: (isDemo) => {
          if (permitirPausaMedia()) {
            setBaseMediaBtnUI("⏸", "Pausar", false);
          } else {
            setBaseMediaBtnUI("▶", `Reproduciendo ${bloqueCfg.etiqueta}`, !esModoDevSinBloqueos() && !APP_CONFIG.PERMITIR_REPETIR_AUDIO_BASE);
          }
          statusEl.textContent = isDemo ? `Reproduciendo ${bloqueCfg.etiqueta} (simulado)...` : `Reproduciendo ${bloqueCfg.etiqueta}...`;
          if (isDemo && esVideo) {
            videoEl.classList.add("hidden");
            document.getElementById("stimulusVideoDemoCard").classList.remove("hidden");
          }
        },
        onPause: (cur, dur) => {
          setBaseMediaBtnUI("▶", "Reanudar", false);
          statusEl.textContent = dur > 0
            ? `Pausado · ${formatMMSS(cur)} / ${formatMMSS(dur)}`
            : `Pausado (${bloqueCfg.etiqueta})`;
        },
        onResume: (cur, dur) => {
          setBaseMediaBtnUI("⏸", "Pausar", false);
          statusEl.textContent = dur > 0
            ? `Reproduciendo · ${formatMMSS(cur)} / ${formatMMSS(dur)}`
            : `Reproduciendo ${bloqueCfg.etiqueta}...`;
        },
        onStop: () => {
          setBaseMediaBtnUI("▶", `Reproducir ${bloqueCfg.etiqueta}`, false);
        },
        onProgress: (pct, cur, dur) => {
          progressEl.style.width = `${pct}%`;
          if (dur > 0) {
            statusEl.textContent = `Reproduciendo · ${formatMMSS(cur)} / ${formatMMSS(dur)}`;
          }
        },
        onEnd: () => {
          state.baseMediaFinished = true;
          statusEl.textContent = `${bloqueCfg.etiqueta} finalizado. Puedes responder las preguntas.`;
          btnStartQ.disabled = false;
          if (APP_CONFIG.PERMITIR_REPETIR_AUDIO_BASE || esModoDevSinBloqueos()) {
            setBaseMediaBtnUI("▶", `Repetir ${bloqueCfg.etiqueta}`, false);
          } else {
            setBaseMediaBtnUI("✓", `${bloqueCfg.etiqueta} completado`, true);
          }
        },
        onMissingAll: (ruta) => {
          setBaseMediaBtnUI("▶", `Reproducir ${bloqueCfg.etiqueta}`, false);
          showAlert("alert-stimulus", `No se encontró el archivo multimedia de este bloque (${ruta}). Verifica tus carpetas en GitHub.`);
        }
      });
    });

    btnStartQ.addEventListener("click", () => {
      if (!state.experimentoInicioMs) state.experimentoInicioMs = performance.now();
      state.currentBlockQuestionPos = 0;
      const bloqueCfg = APP_CONFIG.BLOQUES_ESTRUCTURA[state.currentBlockIndex];
      state.currentItemNum = bloqueCfg.preguntas[0];
      renderCurrentQuestion();
      goToScreen("screen-questions");
    });
  }

  // ==========================================================================
  // 10. PANTALLA 7: PREGUNTAS DEL BLOQUE (BLOQUEO ELEGIR 16-25 + FLECHA)
  // ==========================================================================
  function getQuestionByNum(num) {
    return APP_CONFIG.PREGUNTAS.find(q => q.num === num);
  }

  function renderCurrentQuestion() {
    stopAllAudiosAndSpeech();
    resetRecorderState();

    const bloqueCfg = APP_CONFIG.BLOQUES_ESTRUCTURA[state.currentBlockIndex];
    const q = getQuestionByNum(state.currentItemNum);
    const totalGlobal = APP_CONFIG.PREGUNTAS.length;
    const esUltimaDelBloque = state.currentBlockQuestionPos === bloqueCfg.preguntas.length - 1;
    const esUltimoBloque = state.currentBlockIndex === APP_CONFIG.BLOQUES_ESTRUCTURA.length - 1;

    state.currentModality = null;
    state.selectedMcqOption = null;
    state.questionPlayed = false;
    state.itemInicioMs = performance.now();

    showAlert("alert-question", "");
    document.getElementById("questionBlockKicker").textContent = `${bloqueCfg.etiqueta} · Evaluación`;
    document.getElementById("itemCounterBadge").textContent = `Pregunta ${q.num} de ${totalGlobal}`;
    document.getElementById("questionAudioProgress").style.width = "0%";
    document.getElementById("questionAudioStatus").textContent = "Presiona para escuchar";
    document.getElementById("btnPlayQuestionIcon").textContent = "▶";
    document.getElementById("btnPlayQuestionLabel").textContent = "Escuchar pregunta";
    document.getElementById("btnPlayQuestionAudio").disabled = false;

    const demoBox = document.getElementById("questionDemoBox");
    const demoCaption = document.getElementById("questionDemoCaption");
    if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS) {
      demoCaption.textContent = q.textoDemo;
      demoBox.classList.remove("hidden");
    } else {
      demoBox.classList.add("hidden");
    }

    // Restricción de ítems 16 al 25: bloquear modalidad "Elegir"
    const btnElegir = document.getElementById("btnModalityElegir");
    const iconOpen = document.getElementById("iconElegirOpen");
    const iconLock = document.getElementById("iconElegirLock");
    const lockedHint = document.getElementById("elegirLockedHint");
    const restrictedNote = document.getElementById("elegirRestrictedNote");

    if (q.permitirElegir) {
      btnElegir.disabled = false;
      btnElegir.classList.remove("locked");
      iconOpen.classList.remove("hidden");
      iconLock.classList.add("hidden");
      lockedHint.classList.add("hidden");
      restrictedNote.classList.add("hidden");
    } else {
      btnElegir.disabled = true;
      btnElegir.classList.add("locked");
      iconOpen.classList.add("hidden");
      iconLock.classList.remove("hidden");
      lockedHint.classList.remove("hidden");
      restrictedNote.classList.remove("hidden");
    }

    document.getElementById("textareaRespuesta").value = "";
    document.getElementById("charCounter").textContent = "0 caracteres";
    document.querySelectorAll(".modality-btn").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".modality-panel").forEach(p => p.classList.remove("active"));

    // Renderizar opciones minimalistas con ícono de flecha (solo ítems 1 a 15)
    const mcqContainer = document.getElementById("mcqContainer");
    mcqContainer.innerHTML = "";
    if (q.permitirElegir) {
      q.opciones.forEach(opt => {
        const card = document.createElement("div");
        card.className = "mcq-card minimal-row";
        card.dataset.letra = opt.letra;
        card.innerHTML = `
          <div class="mcq-card-main">
            <div class="mcq-card-head-inline">
              <span class="mcq-letter">Opción ${opt.letra}</span>
              <button type="button" class="btn btn-secondary btn-sm btn-play-opt" data-letra="${opt.letra}">
                ▶ Escuchar
              </button>
            </div>
            ${APP_CONFIG.MODO_DEMO_SIN_AUDIOS ? `<div class="mcq-demo-text">${opt.textoDemo}</div>` : ""}
          </div>
          <button type="button" class="btn-arrow-select" data-letra="${opt.letra}" aria-label="Elegir opción ${opt.letra}" title="Elegir opción ${opt.letra}">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="5" y1="12" x2="19" y2="12"></line>
              <polyline points="12 5 19 12 12 19"></polyline>
            </svg>
          </button>
        `;
        mcqContainer.appendChild(card);
      });
    }

    const btnSubmit = document.getElementById("btnSubmitItem");
    if (esUltimaDelBloque && esUltimoBloque) {
      btnSubmit.textContent = "Guardar e ir a la sección final";
    } else if (esUltimaDelBloque) {
      const nextBlock = APP_CONFIG.BLOQUES_ESTRUCTURA[state.currentBlockIndex + 1];
      btnSubmit.textContent = `Guardar e ir al ${nextBlock.etiqueta}`;
    } else {
      btnSubmit.textContent = "Guardar y continuar";
    }
  }

  function detectarMimeGrabacion() {
    const candidatos = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus"
    ];
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return "";
    return candidatos.find(t => MediaRecorder.isTypeSupported(t)) || "";
  }

  function resetRecorderState() {
    if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
      try { state.mediaRecorder.stop(); } catch (e) {}
    }
    if (state.audioStream) {
      state.audioStream.getTracks().forEach(t => t.stop());
      state.audioStream = null;
    }
    if (state.recordedBlobUrl) {
      URL.revokeObjectURL(state.recordedBlobUrl);
      state.recordedBlobUrl = null;
    }
    clearInterval(state.recTimerInterval);
    state.mediaRecorder = null;
    state.audioChunks = [];
    state.recordedBlob = null;
    state.recordedBase64 = null;
    state.recordedMime = "";
    state.recSeconds = 0;

    const indicator = document.getElementById("recIndicator");
    indicator.classList.remove("recording");
    document.getElementById("recStatusText").textContent = "Listo para grabar tu respuesta";
    document.getElementById("btnToggleRecord").textContent = "Iniciar grabación";
    document.getElementById("btnToggleRecord").classList.remove("hidden");
    document.getElementById("btnReRecord").classList.add("hidden");

    const preview = document.getElementById("audioRecordPreview");
    preview.pause();
    preview.src = "";
    preview.classList.add("hidden");
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("No se pudo codificar el audio."));
      reader.readAsDataURL(blob);
    });
  }

  function setupQuestionsModule() {
    const qAudioEl = document.getElementById("questionAudioElement");
    const optAudioEl = document.getElementById("optionAudioElement");
    const btnPlayQ = document.getElementById("btnPlayQuestionAudio");

    const setQuestionBtnUI = (iconChar, labelText, disabled = false) => {
      document.getElementById("btnPlayQuestionIcon").textContent = iconChar;
      document.getElementById("btnPlayQuestionLabel").textContent = labelText;
      btnPlayQ.disabled = disabled;
    };

    btnPlayQ.addEventListener("click", () => {
      if (togglePauseForKey("question")) return;

      const q = getQuestionByNum(state.currentItemNum);
      if (!permitirPausaMedia() && !APP_CONFIG.PERMITIR_REPETIR_PREGUNTA && !esModoDevSinBloqueos()) {
        btnPlayQ.disabled = true;
      }

      reproducirMediaConRespaldo(qAudioEl, q.audioPregunta, q.textoDemo, {
        key: "question",
        onStart: () => {
          if (permitirPausaMedia()) setQuestionBtnUI("⏸", "Pausar pregunta", false);
          document.getElementById("questionAudioStatus").textContent = "Reproduciendo pregunta...";
        },
        onPause: (cur, dur) => {
          setQuestionBtnUI("▶", "Reanudar pregunta", false);
          document.getElementById("questionAudioStatus").textContent = dur > 0
            ? `Pausado · ${formatMMSS(cur)} / ${formatMMSS(dur)}`
            : "Pregunta pausada";
        },
        onResume: (cur, dur) => {
          setQuestionBtnUI("⏸", "Pausar pregunta", false);
          document.getElementById("questionAudioStatus").textContent = dur > 0
            ? `${formatMMSS(cur)} / ${formatMMSS(dur)}`
            : "Reproduciendo pregunta...";
        },
        onStop: () => {
          setQuestionBtnUI("▶", "Escuchar pregunta", false);
        },
        onProgress: (pct, cur, dur) => {
          document.getElementById("questionAudioProgress").style.width = `${pct}%`;
          if (dur > 0) {
            document.getElementById("questionAudioStatus").textContent = `${formatMMSS(cur)} / ${formatMMSS(dur)}`;
          }
        },
        onEnd: () => {
          state.questionPlayed = true;
          const puedeRepetir = APP_CONFIG.PERMITIR_REPETIR_PREGUNTA || esModoDevSinBloqueos();
          setQuestionBtnUI("▶", puedeRepetir ? "Escuchar de nuevo" : "Pregunta escuchada", !puedeRepetir);
          document.getElementById("questionAudioStatus").textContent = "Pregunta reproducida";
        }
      });
    });

    document.getElementById("modalityTabs").addEventListener("click", (e) => {
      const btn = e.target.closest(".modality-btn");
      if (!btn || btn.disabled) return;

      const q = getQuestionByNum(state.currentItemNum);
      const mod = btn.dataset.modality;

      if (mod === "Elegir" && !q.permitirElegir) return;
      if (!esModoDevSinBloqueos() && APP_CONFIG.BLOQUEAR_RESPUESTA_HASTA_FIN_PREGUNTA && !state.questionPlayed) {
        return showAlert("alert-question", "Primero escucha la pregunta completa antes de elegir cómo responder.");
      }

      state.currentModality = mod;
      showAlert("alert-question", "");

      document.querySelectorAll(".modality-btn").forEach(b => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".modality-panel").forEach(p => p.classList.toggle("active", p.id === `panel-${mod}`));
    });

    document.getElementById("textareaRespuesta").addEventListener("input", (e) => {
      document.getElementById("charCounter").textContent = `${e.target.value.trim().length} caracteres`;
    });

    const btnToggleRec = document.getElementById("btnToggleRecord");
    const btnReRec = document.getElementById("btnReRecord");

    async function iniciarODetenerGrabacion() {
      if (!state.mediaRecorder || state.mediaRecorder.state === "inactive") {
        stopAllAudiosAndSpeech();
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          state.audioStream = stream;
          const mime = detectarMimeGrabacion();
          const options = mime
            ? { mimeType: mime, audioBitsPerSecond: 48000 }
            : { audioBitsPerSecond: 48000 };

          const recorder = new MediaRecorder(stream, options);
          state.mediaRecorder = recorder;
          state.audioChunks = [];
          state.recordedBlob = null;
          state.recordedBase64 = null;

          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) state.audioChunks.push(ev.data);
          };

          recorder.onstop = async () => {
            clearInterval(state.recTimerInterval);
            const finalMime = recorder.mimeType || mime || "audio/webm";
            const blob = new Blob(state.audioChunks, { type: finalMime });
            state.recordedBlob = blob;
            state.recordedMime = finalMime;
            state.recordedBase64 = await blobToDataUrl(blob);

            if (state.audioStream) {
              state.audioStream.getTracks().forEach(t => t.stop());
              state.audioStream = null;
            }

            if (state.recordedBlobUrl) URL.revokeObjectURL(state.recordedBlobUrl);
            state.recordedBlobUrl = URL.createObjectURL(blob);

            const preview = document.getElementById("audioRecordPreview");
            preview.src = state.recordedBlobUrl;
            preview.classList.remove("hidden");

            document.getElementById("recIndicator").classList.remove("recording");
            const kb = (blob.size / 1024).toFixed(1);
            document.getElementById("recStatusText").textContent = `Audio grabado (${state.recSeconds} s · ${kb} KB).`;
            btnToggleRec.classList.add("hidden");
            btnReRec.classList.remove("hidden");
          };

          recorder.start();
          state.recSeconds = 0;
          document.getElementById("recIndicator").classList.add("recording");
          document.getElementById("recStatusText").textContent = "Grabando... 00:00";
          btnToggleRec.textContent = "Detener grabación";

          state.recTimerInterval = setInterval(() => {
            state.recSeconds++;
            document.getElementById("recStatusText").textContent = `Grabando... ${formatMMSS(state.recSeconds)}`;
          }, 1000);
        } catch (err) {
          showAlert("alert-question", "No se pudo acceder al micrófono. Revisa los permisos de tu navegador o elige escribir.");
        }
      } else {
        state.mediaRecorder.stop();
      }
    }

    btnToggleRec.addEventListener("click", iniciarODetenerGrabacion);
    btnReRec.addEventListener("click", () => {
      resetRecorderState();
      iniciarODetenerGrabacion();
    });

    // Interacción en opciones minimalistas (reproducir + flecha)
    document.getElementById("mcqContainer").addEventListener("click", (e) => {
      const playBtn = e.target.closest(".btn-play-opt");
      const arrowBtn = e.target.closest(".btn-arrow-select");
      const q = getQuestionByNum(state.currentItemNum);

      if (playBtn) {
        const letra = playBtn.dataset.letra;
        const optKey = `opt:${letra}`;
        if (togglePauseForKey(optKey)) return;

        const opt = q.opciones.find(o => o.letra === letra);
        if (!opt) return;
        document.querySelectorAll(".btn-play-opt").forEach(b => (b.textContent = "▶ Escuchar"));
        reproducirMediaConRespaldo(optAudioEl, opt.audio, opt.textoDemo, {
          key: optKey,
          onStart: () => { playBtn.textContent = permitirPausaMedia() ? "⏸ Pausar" : "⏸ Sonando..."; },
          onPause: () => { playBtn.textContent = "▶ Reanudar"; },
          onResume: () => { playBtn.textContent = "⏸ Pausar"; },
          onStop: () => { playBtn.textContent = "▶ Escuchar"; },
          onEnd: () => { playBtn.textContent = "▶ Escuchar"; }
        });
      }

      if (arrowBtn) {
        const letra = arrowBtn.dataset.letra;
        state.selectedMcqOption = letra;
        document.querySelectorAll(".mcq-card").forEach(card => {
          card.classList.toggle("selected", card.dataset.letra === letra);
        });
      }
    });

    // Guardar ítem y avanzar dentro del bloque, al siguiente bloque o al cierre
    document.getElementById("btnSubmitItem").addEventListener("click", async () => {
      if (state.mediaRecorder && state.mediaRecorder.state === "recording") {
        return showAlert("alert-question", "Detén primero tu grabación de voz antes de continuar.");
      }

      const q = getQuestionByNum(state.currentItemNum);
      if (!state.currentModality) {
        return showAlert("alert-question", q.permitirElegir
          ? "Selecciona una modalidad de respuesta (Escribir, Hablar o Elegir)."
          : "Selecciona una modalidad de respuesta (Escribir o Hablar).");
      }

      if (state.currentModality === "Elegir" && !q.permitirElegir) {
        return showAlert("alert-question", "En esta pregunta debes responder escribiendo o hablando.");
      }

      const bloqueCfg = APP_CONFIG.BLOQUES_ESTRUCTURA[state.currentBlockIndex];
      const tiempoSeg = truncarDecimales((performance.now() - state.itemInicioMs) / 1000, 2);

      const payload = {
        action: "save_item",
        folderId: state.folderId,
        sheetId: state.sheetId,
        clave: state.clave,
        itemNum: q.num,
        bloque: `Bloque ${bloqueCfg.id}`,
        nivelComplejidad: q.nivelComplejidad,
        modalidad: state.currentModality,
        tiempoSeg,
        evaluarConGemini: APP_CONFIG.EVALUAR_CON_GEMINI
      };

      let descExtra = "";

      if (state.currentModality === "Escribir") {
        const txt = document.getElementById("textareaRespuesta").value.trim();
        if (!txt) return showAlert("alert-question", "Escribe tu respuesta antes de continuar.");
        payload.respuestaTexto = txt;
        descExtra = `"${txt.substring(0, 28)}${txt.length > 28 ? "..." : ""}"`;
      } else if (state.currentModality === "Hablar") {
        if (!state.recordedBase64) return showAlert("alert-question", "Graba tu respuesta de voz antes de continuar.");
        payload.audioBase64 = state.recordedBase64;
        payload.audioMimeType = state.recordedMime;
        descExtra = `${state.recSeconds}s (${state.recordedMime})`;
      } else if (state.currentModality === "Elegir") {
        if (!state.selectedMcqOption) return showAlert("alert-question", "Pulsa la flecha de la opción que deseas elegir.");
        payload.opcionElegida = state.selectedMcqOption;
        descExtra = `Opción ${state.selectedMcqOption}`;
      }

      state.modalityStats[state.currentModality]++;
      updateDemoStatsUI();

      await enqueueItemUpload(payload, `B${bloqueCfg.id} · P${q.num}/25 [${state.currentModality}: ${descExtra}]`);

      avanzarSiguientePreguntaOBloque();
    });

    function avanzarSiguientePreguntaOBloque() {
      const bloqueCfg = APP_CONFIG.BLOQUES_ESTRUCTURA[state.currentBlockIndex];
      if (state.currentBlockQuestionPos < bloqueCfg.preguntas.length - 1) {
        state.currentBlockQuestionPos++;
        state.currentItemNum = bloqueCfg.preguntas[state.currentBlockQuestionPos];
        renderCurrentQuestion();
      } else if (state.currentBlockIndex < APP_CONFIG.BLOQUES_ESTRUCTURA.length - 1) {
        state.currentBlockIndex++;
        prepareStimulusBlock(state.currentBlockIndex);
        goToScreen("screen-stimulus");
      } else {
        renderClosingGrid();
        goToScreen("screen-closing");
      }
    }

    const btnDevSkipQ = document.getElementById("btnDevSkipQuestion");
    if (btnDevSkipQ) {
      btnDevSkipQ.addEventListener("click", () => {
        if (!esModoDevSinBloqueos()) return;
        appendDemoLog(`Pregunta ${state.currentItemNum}/25 omitida en Modo Dev (sin guardar)`, "pending");
        avanzarSiguientePreguntaOBloque();
      });
    }
  }

  // ==========================================================================
  // 11. PANTALLA 8: CIERRE HIPOTÉTICO (15 PREGUNTAS, 10 SELECCIONES EXACTAS)
  // ==========================================================================
  function renderClosingGrid() {
    const grid = document.getElementById("closingGrid");
    grid.innerHTML = "";

    const meta = APP_CONFIG.CIERRE_SELECCIONES_EXACTAS;
    const devSinBloqueos = esModoDevSinBloqueos();
    const requiereEscuchar = !devSinBloqueos && Boolean(APP_CONFIG.BLOQUEAR_SELECCION_CIERRE_HASTA_ESCUCHAR);

    document.getElementById("closingRuleHint").textContent = devSinBloqueos
      ? "Modo Dev activo: puedes seleccionar sin escuchar todo y enviar cuando gustes"
      : (requiereEscuchar
          ? `Escucha cada audio para habilitarlo y elige exactamente ${meta}`
          : `Elige exactamente ${meta} preguntas de tu preferencia`);

    state.closingState.forEach((item, idx) => {
      const bloqueado = requiereEscuchar && !item.reproducido;
      const textoBtnSel = item.seleccionado
        ? "✓ Elegida"
        : (bloqueado ? "Escucha primero" : "Seleccionar");

      const card = document.createElement("div");
      card.className = `closing-card ${item.seleccionado ? "selected-green" : ""}`;
      card.dataset.idx = idx;
      card.innerHTML = `
        <div class="closing-card-head">
          <span class="closing-card-title">${item.titulo}</span>
          <span class="closing-status-pill">${item.seleccionado ? "✓ Verde" : (item.reproducido ? "Escuchada" : "Sin escuchar")}</span>
        </div>
        <div class="closing-card-actions">
          <button type="button" class="btn btn-secondary btn-sm btn-closing-play" data-idx="${idx}">▶ Escuchar</button>
          <button type="button" class="btn btn-secondary btn-sm btn-select-toggle" data-idx="${idx}" ${bloqueado ? "disabled" : ""}>
            ${textoBtnSel}
          </button>
        </div>
      `;
      grid.appendChild(card);
    });

    updateClosingCounter();
  }

  function updateClosingCounter() {
    const count = state.closingState.filter(i => i.seleccionado).length;
    const meta = APP_CONFIG.CIERRE_SELECCIONES_EXACTAS;
    const devSinBloqueos = esModoDevSinBloqueos();

    document.getElementById("closingSelectionCounter").innerHTML =
      `Seleccionadas: <strong>${count} / ${meta} exactas</strong>`;

    const btnFinish = document.getElementById("btnFinishEvaluation");
    btnFinish.disabled = devSinBloqueos ? false : (count !== meta);
    if (count === meta) {
      btnFinish.textContent = `Finalizar y enviar evaluación (${count}/${meta})`;
    } else if (devSinBloqueos) {
      btnFinish.textContent = `Finalizar evaluación (${count}/${meta} · Dev)`;
    } else {
      btnFinish.textContent = `Selecciona exactamente ${meta} preguntas (${count}/${meta})`;
    }
  }

  function resetUnfinishedClosingVisuals() {
    document.querySelectorAll(".closing-card").forEach(card => {
      const idx = Number(card.dataset.idx);
      const item = state.closingState[idx];
      if (!item) return;
      const playBtn = card.querySelector(".btn-closing-play");
      const pill = card.querySelector(".closing-status-pill");
      if (playBtn) playBtn.textContent = "▶ Escuchar";
      if (pill) {
        pill.textContent = item.seleccionado
          ? "✓ Verde"
          : (item.reproducido ? "Escuchada" : "Sin escuchar");
      }
    });
  }

  function setupClosingModule() {
    const closingAudioEl = document.getElementById("closingAudioElement");

    const btnDevAuto10 = document.getElementById("btnDevAutoSelect10");
    if (btnDevAuto10) {
      btnDevAuto10.addEventListener("click", () => {
        if (!esModoDevSinBloqueos()) return;
        const meta = APP_CONFIG.CIERRE_SELECCIONES_EXACTAS;
        state.closingState.forEach((item, i) => {
          item.reproducido = true;
          item.seleccionado = i < meta;
        });
        renderClosingGrid();
      });
    }

    document.getElementById("closingGrid").addEventListener("click", (e) => {
      const playBtn = e.target.closest(".btn-closing-play");
      const selBtn = e.target.closest(".btn-select-toggle");

      if (playBtn) {
        const idx = Number(playBtn.dataset.idx);
        const closeKey = `closing:${idx}`;
        if (togglePauseForKey(closeKey)) return;

        const item = state.closingState[idx];
        const card = playBtn.closest(".closing-card");
        const selectBtnCard = card.querySelector(".btn-select-toggle");
        const pillEl = card.querySelector(".closing-status-pill");

        resetUnfinishedClosingVisuals();
        showAlert("alert-closing", "");

        reproducirMediaConRespaldo(closingAudioEl, item.audio, item.textoDemo, {
          key: closeKey,
          onStart: () => {
            playBtn.textContent = permitirPausaMedia() ? "⏸ Pausar" : "⏸ Sonando...";
            if (!item.seleccionado && !item.reproducido) {
              pillEl.textContent = "Escuchando...";
            }
          },
          onPause: () => {
            playBtn.textContent = "▶ Reanudar";
            if (!item.seleccionado && !item.reproducido) {
              pillEl.textContent = "Pausado";
            }
          },
          onResume: () => {
            playBtn.textContent = "⏸ Pausar";
            if (!item.seleccionado && !item.reproducido) {
              pillEl.textContent = "Escuchando...";
            }
          },
          onStop: () => {
            playBtn.textContent = "▶ Escuchar";
            pillEl.textContent = item.seleccionado
              ? "✓ Verde"
              : (item.reproducido ? "Escuchada" : "Sin escuchar");
          },
          onEnd: () => {
            item.reproducido = true;
            playBtn.textContent = "▶ Escuchar";
            if (selectBtnCard) {
              selectBtnCard.disabled = false;
              if (!item.seleccionado) selectBtnCard.textContent = "Seleccionar";
            }
            if (!item.seleccionado) {
              pillEl.textContent = "Escuchada";
            }
          }
        });
      }

      if (selBtn) {
        const idx = Number(selBtn.dataset.idx);
        const item = state.closingState[idx];
        const meta = APP_CONFIG.CIERRE_SELECCIONES_EXACTAS;

        if (!esModoDevSinBloqueos() && APP_CONFIG.BLOQUEAR_SELECCION_CIERRE_HASTA_ESCUCHAR && !item.reproducido) {
          return showAlert("alert-closing", "Escucha completa esta pregunta antes de seleccionarla.");
        }

        const currentSelected = state.closingState.filter(i => i.seleccionado).length;
        if (!item.seleccionado && currentSelected >= meta) {
          return showAlert("alert-closing", `Ya elegiste las ${meta} preguntas requeridas. Desmarca alguna si deseas cambiar tu selección.`);
        }

        showAlert("alert-closing", "");
        item.seleccionado = !item.seleccionado;

        const card = selBtn.closest(".closing-card");
        card.classList.toggle("selected-green", item.seleccionado);
        card.querySelector(".closing-status-pill").textContent = item.seleccionado
          ? "✓ Verde"
          : (item.reproducido ? "Escuchada" : "Sin escuchar");
        selBtn.textContent = item.seleccionado ? "✓ Elegida" : "Seleccionar";
        updateClosingCounter();
      }
    });

    document.getElementById("btnFinishEvaluation").addEventListener("click", async () => {
      const meta = APP_CONFIG.CIERRE_SELECCIONES_EXACTAS;
      const seleccionados = state.closingState.filter(i => i.seleccionado).length;
      if (!esModoDevSinBloqueos() && seleccionados !== meta) {
        return showAlert("alert-closing", `Debes seleccionar exactamente ${meta} preguntas (llevas ${seleccionados}).`);
      }

      stopAllAudiosAndSpeech();
      showAlert("alert-closing", "");
      setLoader(true, "Finalizando evaluación...", "Sincronizando todas tus respuestas y audios con el servidor. No cierres esta ventana.");

      const remainingBeforeClosing = await waitForQueueDrain();
      const tiempoTotalSeg = state.experimentoInicioMs
        ? truncarDecimales((performance.now() - state.experimentoInicioMs) / 1000, 2)
        : 0;

      const closingPayload = {
        action: "save_closing",
        sheetId: state.sheetId,
        tiempoTotalSeg,
        itemsCierre: state.closingState.map(i => ({
          id: i.id,
          nivelComplejidad: i.nivelComplejidad,
          reproducido: i.reproducido,
          seleccionado: i.seleccionado
        }))
      };

      let closingOk = false;
      try {
        await postToBackend(closingPayload);
        closingOk = true;
        appendDemoLog(`Cierre hipotético guardado (${seleccionados}/${meta} seleccionadas · ${tiempoTotalSeg}s)`, "ok");
      } catch (err) {
        await enqueueItemUpload(closingPayload, "Cierre hipotético");
      }

      setLoader(false);
      document.getElementById("doneClave").textContent = state.clave;
      document.getElementById("doneGrupo").textContent = state.grupo;

      const stillPending = await dbGetAllTasks();
      if (closingOk && stillPending.length === 0 && remainingBeforeClosing.length === 0) {
        document.getElementById("doneSyncStatus").textContent = "Sincronizado completamente";
        document.getElementById("doneSyncStatus").style.color = "#86efac";
        document.getElementById("doneFallbackActions").classList.add("hidden");
      } else {
        document.getElementById("doneSyncStatus").textContent = `${stillPending.length} registro(s) pendiente(s) de red`;
        document.getElementById("doneSyncStatus").style.color = "#fbbf24";
        document.getElementById("doneFallbackActions").classList.remove("hidden");
      }

      goToScreen("screen-done");
    });

    document.getElementById("btnRetryPending").addEventListener("click", async () => {
      setLoader(true, "Reintentando envío...", "Subiendo registros pendientes.");
      const remaining = await waitForQueueDrain();
      setLoader(false);
      if (remaining.length === 0) {
        document.getElementById("doneSyncStatus").textContent = "Sincronizado completamente";
        document.getElementById("doneSyncStatus").style.color = "#86efac";
        document.getElementById("doneFallbackActions").classList.add("hidden");
      }
    });

    document.getElementById("btnDownloadBackup").addEventListener("click", async () => {
      const pending = await dbGetAllTasks();
      const backup = {
        clave: state.clave,
        grupo: state.grupo,
        fecha: new Date().toISOString(),
        datosIniciales: state.datosIniciales,
        closingState: state.closingState,
        pendingTasks: pending
      };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Respaldo_${state.clave}_${Date.now()}.json`;
      a.click();
    });
  }

  document.addEventListener("DOMContentLoaded", initApp);
})();
