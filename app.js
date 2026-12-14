/**
 * MOTOR LÓGICO (v3) - Plataforma de Evaluación Auditiva (UNRC)
 * - 25 preguntas simuladas en Modo Prueba ("Esta es la pregunta X de 25")
 * - 3 modalidades simultáneas por ítem: Escribir, Hablar (audio -> Drive) y Elegir (A-D)
 * - Cola continua de envíos en segundo plano con reintentos y respaldo en IndexedDB
 * - Bloqueo opcional de selección en Cierre Hipotético hasta escuchar completa la tarjeta
 * - Panel de verificación en vivo (visible únicamente en Modo Prueba)
 * - Cero retroalimentación al participante en modo producción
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

    // Prueba acústica
    segPausaInicio: null,
    segPausaFin: null,

    // Cronómetros
    experimentoInicioMs: null,
    itemInicioMs: null,

    // Flujo de preguntas
    currentItemIndex: 0,
    currentModality: null,
    selectedMcqOption: null,
    questionPlayed: false,
    baseAudioFinished: false,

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

    // Cierre hipotético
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
  // 4. UTILIDADES GENERALES Y REPRODUCCIÓN DE AUDIO
  // ==========================================================================
  function detectarDispositivo() {
    const ua = navigator.userAgent || "";
    if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return "Tableta";
    if (/Mobi|Android|iPhone|iPod/i.test(ua)) return "Celular";
    return "Computadora";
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
  let activeSpeechToken = 0;

  function stopAllAudiosAndSpeech() {
    activeSpeechToken++;
    if (activeSpeechTimer) {
      clearInterval(activeSpeechTimer);
      activeSpeechTimer = null;
    }
    ["baseAudioElement", "questionAudioElement", "optionAudioElement", "closingAudioElement"].forEach(id => {
      const a = document.getElementById(id);
      if (a) {
        a.onplay = null;
        a.ontimeupdate = null;
        a.onended = null;
        a.onerror = null;
        if (!a.paused) a.pause();
      }
    });
    const vid = document.getElementById("videoHertz");
    if (vid && !vid.paused) vid.pause();
    stopOscillator();
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  function reproducirAudioConRespaldo(audioEl, src, textoDemo, callbacks = {}) {
    stopAllAudiosAndSpeech();
    const tokenActual = activeSpeechToken;
    const onStart = callbacks.onStart || (() => {});
    const onProgress = callbacks.onProgress || (() => {});
    const onEnd = callbacks.onEnd || (() => {});

    let fallbackUsed = false;

    const lanzarDemoSpeech = () => {
      if (fallbackUsed || tokenActual !== activeSpeechToken) return;
      fallbackUsed = true;
      onStart(true);

      if ("speechSynthesis" in window && textoDemo) {
        const utter = new SpeechSynthesisUtterance(textoDemo);
        utter.lang = "es-MX";
        utter.rate = 1.04;
        let fakePct = 15;
        onProgress(fakePct, 0, 0);
        activeSpeechTimer = setInterval(() => {
          if (tokenActual !== activeSpeechToken) return;
          fakePct = Math.min(95, fakePct + 15);
          onProgress(fakePct, 0, 0);
        }, 280);
        utter.onend = () => {
          if (tokenActual !== activeSpeechToken) return;
          clearInterval(activeSpeechTimer);
          activeSpeechTimer = null;
          onProgress(100, 0, 0);
          onEnd(true);
        };
        utter.onerror = () => {
          if (tokenActual !== activeSpeechToken) return;
          clearInterval(activeSpeechTimer);
          activeSpeechTimer = null;
          onProgress(100, 0, 0);
          onEnd(true);
        };
        window.speechSynthesis.speak(utter);
      } else {
        onProgress(100, 0, 0);
        setTimeout(() => {
          if (tokenActual === activeSpeechToken) onEnd(true);
        }, 800);
      }
    };

    if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS && APP_CONFIG.FORZAR_VOZ_SIMULADA_DEMO) {
      lanzarDemoSpeech();
      return;
    }

    audioEl.onplay = () => { if (tokenActual === activeSpeechToken) onStart(false); };
    audioEl.ontimeupdate = () => {
      if (tokenActual === activeSpeechToken && audioEl.duration > 0) {
        onProgress((audioEl.currentTime / audioEl.duration) * 100, audioEl.currentTime, audioEl.duration);
      }
    };
    audioEl.onended = () => {
      if (tokenActual !== activeSpeechToken) return;
      onProgress(100, audioEl.duration || 0, audioEl.duration || 0);
      onEnd(false);
    };
    audioEl.onerror = () => {
      if (tokenActual !== activeSpeechToken) return;
      if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS) {
        lanzarDemoSpeech();
      } else {
        onEnd(false);
      }
    };

    audioEl.src = src;
    audioEl.currentTime = 0;
    const playPromise = audioEl.play();
    if (playPromise !== undefined) {
      playPromise.catch(() => {
        if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS) lanzarDemoSpeech();
      });
    }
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
      document.getElementById("demoBadge").classList.remove("hidden");
      document.getElementById("demoQuickStartBox").classList.remove("hidden");
      document.getElementById("demoDebugDrawer").classList.remove("hidden");
    }

    const logoImg = document.getElementById("brandLogoImg");
    const logoFallback = document.getElementById("brandLogoFallback");
    if (APP_CONFIG.LOGO_URL) {
      logoImg.onload = () => {
        logoImg.classList.remove("hidden");
        logoFallback.classList.add("hidden");
      };
      logoImg.src = APP_CONFIG.LOGO_URL;
    }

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

    document.getElementById("btnDemoQuickStart").addEventListener("click", async () => {
      const claveInput = document.getElementById("inputClave").value.trim() || `P-PRUEBA_${String(Math.floor(Math.random() * 900 + 100))}`;
      const grupoInput = document.getElementById("selectGrupo").value || "G1";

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
          estadoFisico: ["Ninguna"],
          estadoEmocional: ["Tranquilo/a"],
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
          hzInicioManual: "20 Hz",
          segPausaInicio: 0.5,
          claridad: "Sí",
          hzFinManual: "16500 Hz",
          edadAuditivaManual: "20 - 24 años",
          segPausaFin: 24.5,
          molestia: "No"
        }
      };

      showAlert("alert-welcome", "");
      setLoader(true, "Creando sesión de prueba...", "Generando subcarpeta y Google Sheet individual en tu Drive.");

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
        state.currentItemIndex = 0;
        renderCurrentQuestion();
        goToScreen("screen-questions");
      } catch (err) {
        setLoader(false);
        showAlert("alert-welcome", `No se pudo iniciar la sesión de prueba: ${err.message}`);
      }
    });

    buildLikertPrecurrentes();
    setupNavigationAndForms();
    setupAcusticaModule();
    setupStimulusModule();
    setupQuestionsModule();
    setupClosingModule();
  }

  // ==========================================================================
  // 6. FORMULARIOS INICIALES (PANTALLAS 1 A 3)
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

    const checksFisico = document.querySelectorAll('input[name="estadoFisico"]');
    checksFisico.forEach(chk => {
      chk.addEventListener("change", () => {
        if (chk.value === "Ninguna" && chk.checked) {
          checksFisico.forEach(other => { if (other !== chk) other.checked = false; });
        } else if (chk.value !== "Ninguna" && chk.checked) {
          checksFisico.forEach(other => { if (other.value === "Ninguna") other.checked = false; });
        }
      });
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
      const estadoFisico = Array.from(document.querySelectorAll('input[name="estadoFisico"]:checked')).map(i => i.value);
      const estadoEmocional = Array.from(document.querySelectorAll('input[name="estadoEmocional"]:checked')).map(i => i.value);
      const lugar = document.getElementById("inputLugar").value;
      const actividadPrevia = document.getElementById("inputActividadPrevia").value;
      const actividadPreviaOtro = document.getElementById("inputActividadOtro").value.trim();

      if (estadoFisico.length === 0) return showAlert("alert-disposicionales", "Selecciona al menos una opción en condición física (o marca Ninguna).");
      if (estadoEmocional.length === 0) return showAlert("alert-disposicionales", "Selecciona al menos una opción en situación emocional.");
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
        estadoFisico,
        estadoEmocional,
        lugar,
        actividadPrevia,
        actividadPreviaOtro
      };
      state.datosIniciales.precurrentes = precurrentes;
      goToScreen("screen-acustica");
    });
  }

  // ==========================================================================
  // 7. PANTALLA 4: PRUEBA ACÚSTICA (VIDEO MP4 O OSCILADOR WEB AUDIO API)
  // ==========================================================================
  let audioCtx = null;
  let oscNode = null;
  let gainNode = null;
  let oscRunning = false;
  let oscElapsedSec = 0;
  let oscLastTickMs = 0;
  let oscRafId = null;

  function calcularFrecuenciaEnTiempo(seg) {
    const dur = APP_CONFIG.OSCILADOR_DURACION_SEG;
    const ratio = Math.min(1, Math.max(0, seg / dur));
    return Math.round(20 * Math.pow(1000, ratio));
  }

  function estimarEdadAuditiva(hz) {
    if (hz >= 17500) return "< 20 años";
    if (hz >= 16000) return "20 - 24 años";
    if (hz >= 15000) return "25 - 30 años";
    if (hz >= 14000) return "31 - 39 años";
    if (hz >= 12000) return "40 - 49 años";
    if (hz >= 10000) return "50 - 59 años";
    return "60+ años";
  }

  function updateOscillatorUI() {
    const hz = calcularFrecuenciaEnTiempo(oscElapsedSec);
    const pct = Math.min(100, (oscElapsedSec / APP_CONFIG.OSCILADOR_DURACION_SEG) * 100);
    document.getElementById("oscHzDisplay").textContent = `${hz} Hz`;
    document.getElementById("oscEdadDisplay").textContent = estimarEdadAuditiva(hz);
    document.getElementById("oscTiempoDisplay").textContent = `${truncarDecimales(oscElapsedSec, 2).toFixed(2)} s`;
    document.getElementById("oscProgressFill").style.width = `${pct}%`;
    if (oscNode && audioCtx) {
      oscNode.frequency.setTargetAtTime(hz, audioCtx.currentTime, 0.02);
    }
  }

  function startOscillator() {
    if (oscRunning) return;
    if (oscElapsedSec >= APP_CONFIG.OSCILADOR_DURACION_SEG) oscElapsedSec = 0;

    const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx) audioCtx = new AudioCtxClass();
    if (audioCtx.state === "suspended") audioCtx.resume();

    oscNode = audioCtx.createOscillator();
    gainNode = audioCtx.createGain();
    oscNode.type = "sine";
    oscNode.frequency.value = calcularFrecuenciaEnTiempo(oscElapsedSec);
    gainNode.gain.value = 0.14;

    oscNode.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    oscNode.start();

    oscRunning = true;
    oscLastTickMs = performance.now();
    document.getElementById("btnAcusticaPlayPause").textContent = "Pausar sonido";

    const tick = (now) => {
      if (!oscRunning) return;
      oscElapsedSec += (now - oscLastTickMs) / 1000;
      oscLastTickMs = now;
      if (oscElapsedSec >= APP_CONFIG.OSCILADOR_DURACION_SEG) {
        oscElapsedSec = APP_CONFIG.OSCILADOR_DURACION_SEG;
        updateOscillatorUI();
        stopOscillator();
        return;
      }
      updateOscillatorUI();
      oscRafId = requestAnimationFrame(tick);
    };
    oscRafId = requestAnimationFrame(tick);
  }

  function stopOscillator() {
    oscRunning = false;
    if (oscRafId) cancelAnimationFrame(oscRafId);
    if (oscNode) {
      try { oscNode.stop(); oscNode.disconnect(); } catch (e) {}
      oscNode = null;
    }
    const btn = document.getElementById("btnAcusticaPlayPause");
    if (btn && APP_CONFIG.MODO_PRUEBA_ACUSTICA === "oscilador") {
      btn.textContent = oscElapsedSec > 0 && oscElapsedSec < APP_CONFIG.OSCILADOR_DURACION_SEG
        ? "Reanudar sonido"
        : "Iniciar prueba de sonido";
    }
  }

  function setupAcusticaModule() {
    const modoVideo = APP_CONFIG.MODO_PRUEBA_ACUSTICA === "video";
    const videoEl = document.getElementById("videoHertz");
    const videoWrap = document.getElementById("acusticaVideoWrap");
    const oscWrap = document.getElementById("acusticaOscWrap");

    if (modoVideo) {
      videoWrap.classList.remove("hidden");
      oscWrap.classList.add("hidden");
      videoEl.src = APP_CONFIG.VIDEO_HERTZ_URL;
      document.getElementById("btnAcusticaPlayPause").textContent = "Reproducir / Pausar video";
    }

    document.getElementById("btnAcusticaPlayPause").addEventListener("click", () => {
      if (modoVideo) {
        if (videoEl.paused) videoEl.play(); else videoEl.pause();
      } else {
        if (oscRunning) stopOscillator(); else startOscillator();
      }
    });

    document.getElementById("btnAcusticaReset").addEventListener("click", () => {
      if (modoVideo) {
        videoEl.pause();
        videoEl.currentTime = 0;
      } else {
        stopOscillator();
        oscElapsedSec = 0;
        updateOscillatorUI();
      }
    });

    document.getElementById("btnMarcarInicioHz").addEventListener("click", () => {
      if (modoVideo) {
        videoEl.pause();
        state.segPausaInicio = truncarDecimales(videoEl.currentTime, 2);
      } else {
        stopOscillator();
        state.segPausaInicio = truncarDecimales(oscElapsedSec, 2);
        const hz = calcularFrecuenciaEnTiempo(oscElapsedSec);
        if (!document.getElementById("inputHzInicio").value.trim()) {
          document.getElementById("inputHzInicio").value = `${hz} Hz`;
        }
      }
      document.getElementById("tagPausaInicio").textContent = `Tiempo capturado: ${state.segPausaInicio} s`;
    });

    document.getElementById("btnMarcarFinHz").addEventListener("click", () => {
      if (modoVideo) {
        videoEl.pause();
        state.segPausaFin = truncarDecimales(videoEl.currentTime, 2);
      } else {
        stopOscillator();
        state.segPausaFin = truncarDecimales(oscElapsedSec, 2);
        const hz = calcularFrecuenciaEnTiempo(oscElapsedSec);
        if (!document.getElementById("inputHzFin").value.trim()) {
          document.getElementById("inputHzFin").value = `${hz} Hz`;
        }
        if (!document.getElementById("inputEdadAuditiva").value.trim()) {
          document.getElementById("inputEdadAuditiva").value = estimarEdadAuditiva(hz);
        }
      }
      document.getElementById("tagPausaFin").textContent = `Tiempo capturado: ${state.segPausaFin} s`;
    });

    document.getElementById("btnInitSession").addEventListener("click", async () => {
      const hzInicio = document.getElementById("inputHzInicio").value.trim();
      const claridad = document.getElementById("inputClaridad").value;
      const hzFin = document.getElementById("inputHzFin").value.trim();
      const edadAuditiva = document.getElementById("inputEdadAuditiva").value.trim();
      const molestia = document.getElementById("inputMolestia").value;

      if (!hzInicio || !claridad || !hzFin || !molestia) {
        return showAlert("alert-acustica", "Completa los campos obligatorios de la prueba acústica antes de iniciar.");
      }

      stopAllAudiosAndSpeech();
      showAlert("alert-acustica", "");

      state.datosIniciales.pruebaAcustica = {
        hzInicioManual: hzInicio,
        segPausaInicio: state.segPausaInicio ?? 0,
        claridad,
        hzFinManual: hzFin,
        edadAuditivaManual: edadAuditiva,
        segPausaFin: state.segPausaFin ?? 0,
        molestia
      };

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
        appendDemoLog(`Sesión iniciada (${state.clave} / ${state.grupo})`, "ok");

        setLoader(false);
        prepareStimulusScreen();
        goToScreen("screen-stimulus");
      } catch (err) {
        setLoader(false);
        showAlert("alert-acustica", `No se pudo conectar con el servidor (${err.message}). Verifica tu conexión e intenta de nuevo.`);
      }
    });
  }

  // ==========================================================================
  // 8. PANTALLA 5: ESTÍMULO PRINCIPAL + VISUALES SINCRONIZADOS
  // ==========================================================================
  let demoBaseInterval = null;

  function prepareStimulusScreen() {
    const grupoCfg = APP_CONFIG.GRUPOS[state.grupo];
    const visualBox = document.getElementById("stimulusVisualBox");
    const btnStartQ = document.getElementById("btnStartQuestions");

    state.baseAudioFinished = false;
    btnStartQ.disabled = APP_CONFIG.BLOQUEAR_AVANCE_HASTA_FIN_BASE;

    if (grupoCfg && grupoCfg.tieneVisuales) {
      visualBox.classList.remove("hidden");
      renderSlideAtTime(grupoCfg, 0);
    } else {
      visualBox.classList.add("hidden");
    }

    if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS) {
      showAlert("alert-stimulus", "Modo Prueba activo: se reproducirá un audio simulado breve para habilitar el bloque de 25 preguntas.");
    } else {
      showAlert("alert-stimulus", "");
    }
  }

  function renderSlideAtTime(grupoCfg, currentSec) {
    if (!grupoCfg || !grupoCfg.tieneVisuales || !grupoCfg.diapositivas.length) return;
    let activeSlide = grupoCfg.diapositivas[0];
    for (const slide of grupoCfg.diapositivas) {
      if (currentSec >= slide.tiempoSeg) activeSlide = slide;
    }

    const imgEl = document.getElementById("stimulusSlideImg");
    const demoCard = document.getElementById("stimulusSlideDemo");

    if (imgEl.dataset.currentSrc === activeSlide.imagen) return;
    imgEl.dataset.currentSrc = activeSlide.imagen;

    imgEl.onload = () => {
      imgEl.classList.remove("hidden");
      demoCard.classList.add("hidden");
    };
    imgEl.onerror = () => {
      imgEl.classList.add("hidden");
      demoCard.classList.remove("hidden");
      document.getElementById("slideDemoTitle").textContent = activeSlide.tituloDemo || "Apoyo visual";
      document.getElementById("slideDemoText").textContent = activeSlide.textoDemo || "";
    };
    imgEl.src = activeSlide.imagen;
  }

  function setupStimulusModule() {
    const btnPlay = document.getElementById("btnPlayBaseAudio");
    const audioEl = document.getElementById("baseAudioElement");
    const progressEl = document.getElementById("baseAudioProgress");
    const statusEl = document.getElementById("baseAudioStatus");
    const btnStartQ = document.getElementById("btnStartQuestions");

    btnPlay.addEventListener("click", () => {
      const grupoCfg = APP_CONFIG.GRUPOS[state.grupo];
      if (!state.experimentoInicioMs) {
        state.experimentoInicioMs = performance.now();
      }

      if (!APP_CONFIG.PERMITIR_REPETIR_AUDIO_BASE) {
        btnPlay.disabled = true;
      }

      const demoText = `Audio principal simulado para el ${grupoCfg.etiquetaSelector}. Al terminar podrás iniciar las 25 preguntas de prueba.`;

      reproducirAudioConRespaldo(audioEl, grupoCfg.audioBase, demoText, {
        onStart: (isDemo) => {
          statusEl.textContent = isDemo ? "Reproduciendo audio simulado..." : "Reproduciendo material principal...";
          if (isDemo && grupoCfg.tieneVisuales && grupoCfg.diapositivas.length > 1) {
            let demoSlideIdx = 0;
            clearInterval(demoBaseInterval);
            demoBaseInterval = setInterval(() => {
              demoSlideIdx = (demoSlideIdx + 1) % grupoCfg.diapositivas.length;
              renderSlideAtTime(grupoCfg, grupoCfg.diapositivas[demoSlideIdx].tiempoSeg);
            }, 2500);
          }
        },
        onProgress: (pct, cur, dur) => {
          progressEl.style.width = `${pct}%`;
          if (dur > 0) {
            statusEl.textContent = `Reproduciendo · ${formatMMSS(cur)} / ${formatMMSS(dur)}`;
            renderSlideAtTime(grupoCfg, cur);
          }
        },
        onEnd: () => {
          clearInterval(demoBaseInterval);
          state.baseAudioFinished = true;
          statusEl.textContent = "Material finalizado. Puedes continuar a las preguntas.";
          btnStartQ.disabled = false;
          if (APP_CONFIG.PERMITIR_REPETIR_AUDIO_BASE) {
            btnPlay.disabled = false;
          }
        }
      });
    });

    btnStartQ.addEventListener("click", () => {
      clearInterval(demoBaseInterval);
      if (!state.experimentoInicioMs) state.experimentoInicioMs = performance.now();
      state.currentItemIndex = 0;
      renderCurrentQuestion();
      goToScreen("screen-questions");
    });
  }

  // ==========================================================================
  // 9. PANTALLA 6: BLOQUE DE 25 PREGUNTAS (ESCRIBIR / HABLAR / ELEGIR)
  // ==========================================================================
  function renderCurrentQuestion() {
    stopAllAudiosAndSpeech();
    resetRecorderState();

    const q = APP_CONFIG.PREGUNTAS[state.currentItemIndex];
    const total = APP_CONFIG.PREGUNTAS.length;

    state.currentModality = null;
    state.selectedMcqOption = null;
    state.questionPlayed = false;
    state.itemInicioMs = performance.now();

    showAlert("alert-question", "");
    document.getElementById("itemCounterBadge").textContent = `Pregunta ${q.num} de ${total}`;
    document.getElementById("questionAudioProgress").style.width = "0%";
    document.getElementById("questionAudioStatus").textContent = "Presiona para escuchar la pregunta";
    document.getElementById("btnPlayQuestionAudio").disabled = false;

    const demoBox = document.getElementById("questionDemoBox");
    const demoCaption = document.getElementById("questionDemoCaption");
    if (APP_CONFIG.MODO_DEMO_SIN_AUDIOS) {
      demoCaption.textContent = q.textoDemo;
      demoBox.classList.remove("hidden");
    } else {
      demoBox.classList.add("hidden");
    }

    document.getElementById("textareaRespuesta").value = "";
    document.getElementById("charCounter").textContent = "0 caracteres";
    document.querySelectorAll(".modality-btn").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".modality-panel").forEach(p => p.classList.remove("active"));

    const mcqContainer = document.getElementById("mcqContainer");
    mcqContainer.innerHTML = "";
    q.opciones.forEach(opt => {
      const card = document.createElement("div");
      card.className = "mcq-card";
      card.dataset.letra = opt.letra;
      card.innerHTML = `
        <div class="mcq-top">
          <span class="mcq-letter">Opción ${opt.letra}</span>
          <button type="button" class="btn btn-secondary btn-sm btn-play-opt" data-letra="${opt.letra}">
            ▶ Escuchar
          </button>
        </div>
        ${APP_CONFIG.MODO_DEMO_SIN_AUDIOS ? `<div class="mcq-demo-text">${opt.textoDemo}</div>` : ""}
        <button type="button" class="btn btn-secondary btn-sm btn-choose-opt" data-letra="${opt.letra}">
          Seleccionar opción ${opt.letra}
        </button>
      `;
      mcqContainer.appendChild(card);
    });

    document.getElementById("btnSubmitItem").textContent =
      (state.currentItemIndex === total - 1) ? "Guardar e ir a la sección final" : "Guardar y continuar";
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
    document.getElementById("recStatusText").textContent = "Listo para grabar tu respuesta de voz";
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

    btnPlayQ.addEventListener("click", () => {
      const q = APP_CONFIG.PREGUNTAS[state.currentItemIndex];
      if (!APP_CONFIG.PERMITIR_REPETIR_PREGUNTA) btnPlayQ.disabled = true;

      reproducirAudioConRespaldo(qAudioEl, q.audioPregunta, q.textoDemo, {
        onStart: () => {
          document.getElementById("questionAudioStatus").textContent = "Reproduciendo pregunta...";
        },
        onProgress: (pct, cur, dur) => {
          document.getElementById("questionAudioProgress").style.width = `${pct}%`;
          if (dur > 0) {
            document.getElementById("questionAudioStatus").textContent = `${formatMMSS(cur)} / ${formatMMSS(dur)}`;
          }
        },
        onEnd: () => {
          state.questionPlayed = true;
          document.getElementById("questionAudioStatus").textContent = "Pregunta reproducida";
        }
      });
    });

    document.getElementById("modalityTabs").addEventListener("click", (e) => {
      const btn = e.target.closest(".modality-btn");
      if (!btn) return;
      if (APP_CONFIG.BLOQUEAR_RESPUESTA_HASTA_FIN_PREGUNTA && !state.questionPlayed) {
        return showAlert("alert-question", "Primero escucha la pregunta completa antes de elegir cómo responder.");
      }

      const mod = btn.dataset.modality;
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
            document.getElementById("recStatusText").textContent = `Audio grabado (${state.recSeconds} s · ${kb} KB). Puedes escucharlo o regrabarlo.`;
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
          showAlert("alert-question", "No se pudo acceder al micrófono. Revisa los permisos de tu navegador o elige otra modalidad.");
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

    document.getElementById("mcqContainer").addEventListener("click", (e) => {
      const playBtn = e.target.closest(".btn-play-opt");
      const chooseBtn = e.target.closest(".btn-choose-opt");
      const q = APP_CONFIG.PREGUNTAS[state.currentItemIndex];

      if (playBtn) {
        const letra = playBtn.dataset.letra;
        const opt = q.opciones.find(o => o.letra === letra);
        if (!opt) return;
        document.querySelectorAll(".btn-play-opt").forEach(b => (b.textContent = "▶ Escuchar"));
        reproducirAudioConRespaldo(optAudioEl, opt.audio, opt.textoDemo, {
          onStart: () => { playBtn.textContent = "⏸ Reproduciendo..."; },
          onEnd: () => { playBtn.textContent = "▶ Escuchar"; }
        });
      }

      if (chooseBtn) {
        const letra = chooseBtn.dataset.letra;
        state.selectedMcqOption = letra;
        document.querySelectorAll(".mcq-card").forEach(card => {
          const isSel = card.dataset.letra === letra;
          card.classList.toggle("selected", isSel);
          const btn = card.querySelector(".btn-choose-opt");
          btn.textContent = isSel ? `✓ Opción ${card.dataset.letra} seleccionada` : `Seleccionar opción ${card.dataset.letra}`;
          btn.classList.toggle("btn-primary", isSel);
          btn.classList.toggle("btn-secondary", !isSel);
        });
      }
    });

    document.getElementById("btnSubmitItem").addEventListener("click", async () => {
      if (state.mediaRecorder && state.mediaRecorder.state === "recording") {
        return showAlert("alert-question", "Detén primero tu grabación de voz antes de continuar.");
      }

      if (!state.currentModality) {
        return showAlert("alert-question", "Selecciona una modalidad de respuesta (Escribir, Hablar o Elegir).");
      }

      const q = APP_CONFIG.PREGUNTAS[state.currentItemIndex];
      const tiempoSeg = truncarDecimales((performance.now() - state.itemInicioMs) / 1000, 2);

      const payload = {
        action: "save_item",
        folderId: state.folderId,
        sheetId: state.sheetId,
        clave: state.clave,
        itemNum: q.num,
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
        if (!state.selectedMcqOption) return showAlert("alert-question", "Selecciona una de las cuatro opciones antes de continuar.");
        payload.opcionElegida = state.selectedMcqOption;
        descExtra = `Opción ${state.selectedMcqOption}`;
      }

      state.modalityStats[state.currentModality]++;
      updateDemoStatsUI();

      await enqueueItemUpload(payload, `Pregunta ${q.num}/25 [${state.currentModality}: ${descExtra}]`);

      if (state.currentItemIndex < APP_CONFIG.PREGUNTAS.length - 1) {
        state.currentItemIndex++;
        renderCurrentQuestion();
      } else {
        renderClosingGrid();
        goToScreen("screen-closing");
      }
    });
  }

  // ==========================================================================
  // 10. PANTALLA 7: CIERRE HIPOTÉTICO (EXIGE ESCUCHAR ANTES DE MARCAR EN VERDE)
  // ==========================================================================
  function renderClosingGrid() {
    const grid = document.getElementById("closingGrid");
    grid.innerHTML = "";

    const maxSel = APP_CONFIG.CIERRE_MAX_SELECCIONES;
    const requiereEscuchar = Boolean(APP_CONFIG.BLOQUEAR_SELECCION_CIERRE_HASTA_ESCUCHAR);

    if (requiereEscuchar) {
      document.getElementById("closingRuleHint").textContent = maxSel
        ? `Escucha cada pregunta para habilitarla y selecciona hasta ${maxSel}`
        : "Escucha cada pregunta completa para habilitar su botón de selección";
    } else {
      document.getElementById("closingRuleHint").textContent = maxSel
        ? `Selecciona hasta ${maxSel} preguntas de tu preferencia`
        : "Haz clic en Seleccionar en las preguntas que preferirías responder";
    }

    state.closingState.forEach((item, idx) => {
      const bloqueado = requiereEscuchar && !item.reproducido;
      const textoBtnSel = item.seleccionado
        ? "✓ Seleccionada"
        : (bloqueado ? "Escucha primero" : "Seleccionar");

      const card = document.createElement("div");
      card.className = `closing-card ${item.seleccionado ? "selected-green" : ""}`;
      card.dataset.idx = idx;
      card.innerHTML = `
        <div class="closing-card-head">
          <span class="closing-card-title">${item.titulo}</span>
          <span class="closing-status-pill">${item.seleccionado ? "✓ Seleccionada" : (item.reproducido ? "Escuchada" : "Sin escuchar")}</span>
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
    const maxSel = APP_CONFIG.CIERRE_MAX_SELECCIONES;
    document.getElementById("closingSelectionCounter").innerHTML = maxSel
      ? `Seleccionadas: <strong>${count} / ${maxSel}</strong>`
      : `Seleccionadas: <strong>${count}</strong>`;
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
          ? "✓ Seleccionada"
          : (item.reproducido ? "Escuchada" : "Sin escuchar");
      }
    });
  }

  function setupClosingModule() {
    const closingAudioEl = document.getElementById("closingAudioElement");

    document.getElementById("closingGrid").addEventListener("click", (e) => {
      const playBtn = e.target.closest(".btn-closing-play");
      const selBtn = e.target.closest(".btn-select-toggle");

      if (playBtn) {
        const idx = Number(playBtn.dataset.idx);
        const item = state.closingState[idx];
        const card = playBtn.closest(".closing-card");
        const selectBtnCard = card.querySelector(".btn-select-toggle");

        resetUnfinishedClosingVisuals();
        showAlert("alert-closing", "");

        reproducirAudioConRespaldo(closingAudioEl, item.audio, item.textoDemo, {
          onStart: () => {
            playBtn.textContent = "⏸ Sonando...";
            if (!item.seleccionado && !item.reproducido) {
              card.querySelector(".closing-status-pill").textContent = "Escuchando...";
            }
          },
          onEnd: () => {
            item.reproducido = true;
            playBtn.textContent = "▶ Escuchar";
            if (selectBtnCard) {
              selectBtnCard.disabled = false;
              if (!item.seleccionado) {
                selectBtnCard.textContent = "Seleccionar";
              }
            }
            if (!item.seleccionado) {
              card.querySelector(".closing-status-pill").textContent = "Escuchada";
            }
          }
        });
      }

      if (selBtn) {
        const idx = Number(selBtn.dataset.idx);
        const item = state.closingState[idx];

        if (APP_CONFIG.BLOQUEAR_SELECCION_CIERRE_HASTA_ESCUCHAR && !item.reproducido) {
          return showAlert("alert-closing", "Escucha completa esta pregunta antes de poder seleccionarla.");
        }

        const currentSelected = state.closingState.filter(i => i.seleccionado).length;
        if (!item.seleccionado && APP_CONFIG.CIERRE_MAX_SELECCIONES && currentSelected >= APP_CONFIG.CIERRE_MAX_SELECCIONES) {
          return showAlert("alert-closing", `Solo puedes seleccionar un máximo de ${APP_CONFIG.CIERRE_MAX_SELECCIONES} preguntas.`);
        }

        showAlert("alert-closing", "");
        item.seleccionado = !item.seleccionado;

        const card = selBtn.closest(".closing-card");
        card.classList.toggle("selected-green", item.seleccionado);
        card.querySelector(".closing-status-pill").textContent = item.seleccionado
          ? "✓ Seleccionada"
          : (item.reproducido ? "Escuchada" : "Sin escuchar");
        selBtn.textContent = item.seleccionado ? "✓ Seleccionada" : "Seleccionar";
        updateClosingCounter();
      }
    });

    document.getElementById("btnFinishEvaluation").addEventListener("click", async () => {
      const seleccionados = state.closingState.filter(i => i.seleccionado).length;
      if (seleccionados < APP_CONFIG.CIERRE_MIN_SELECCIONES) {
        return showAlert("alert-closing", `Selecciona al menos ${APP_CONFIG.CIERRE_MIN_SELECCIONES} pregunta(s) antes de finalizar.`);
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
        appendDemoLog(`Cierre hipotético guardado (${seleccionados} seleccionadas · ${tiempoTotalSeg}s)`, "ok");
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
