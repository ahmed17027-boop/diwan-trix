/**
 * ديوان التركس — محرك المزامنة الفورية المجانية والإشعارات
 * يدعم:
 * 1) Firebase Realtime Database (خطة Spark المجانية 100% بدون بطاقة ائتمان)
 * 2) مزامنة محلية فورية بين التبويبات (BroadcastChannel) تلقائياً قبل ربط Firebase
 * 3) إشعارات المتصفح/الهاتف + نغمة تنبيه + قناة ntfy.sh الاختيارية المجانية لشاشة القفل
 */
window.TrixSync = (function () {
  let firebaseApp = null;
  let db = null;
  let currentRoom = null;
  let isFirebaseConnected = false;
  let mode = 'local'; // 'firebase' | 'local'
  let roomRefs = [];
  let presenceRef = null;
  let bc = null;
  let audioCtx = null;
  let seenEventIds = new Set();

  let callbacks = {
    onState: () => {},
    onEvent: () => {},
    onPresence: () => {},
    onStatus: () => {}
  };

  function getDeviceId() {
    return window.TrixStorage.getDeviceId();
  }

  function getDeviceLabel() {
    const name = window.TrixStorage.getDeviceName();
    return name || `جهاز ${getDeviceId().slice(-4).toUpperCase()}`;
  }

  function encodeConfig(cfg) {
    try {
      const json = JSON.stringify(cfg);
      return btoa(unescape(encodeURIComponent(json)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    } catch {
      return '';
    }
  }

  function decodeConfig(b64) {
    try {
      const padded = b64.replace(/-/g, '+').replace(/_/g, '/');
      const json = decodeURIComponent(escape(atob(padded)));
      const parsed = JSON.parse(json);
      return parsed && parsed.databaseURL ? parsed : null;
    } catch {
      return null;
    }
  }

  function playChime(type = 'round') {
    try {
      const prefs = window.TrixStorage.getPrefs();
      if (!prefs.sound) return;
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      if (!audioCtx) audioCtx = new AudioContextClass();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});

      const now = audioCtx.currentTime;
      const notes = type === 'finish' ? [523.25, 659.25, 783.99, 1046.5] : [587.33, 880];
      notes.forEach((freq, i) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.09);
        gain.gain.setValueAtTime(0.001, now + i * 0.09);
        gain.gain.exponentialRampToValueAtTime(0.11, now + i * 0.09 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.09 + 0.28);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + i * 0.09);
        osc.stop(now + i * 0.09 + 0.3);
      });
    } catch {
      // ignore autoplay restriction
    }
  }

  async function showBrowserNotification(title, body) {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      const options = {
        body,
        icon: 'assets/icon-192.png',
        badge: 'assets/icon-192.png',
        dir: 'rtl',
        lang: 'ar',
        tag: `trix-${Date.now()}`,
        renotify: true
      };
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        const reg = await navigator.serviceWorker.ready;
        if (reg && reg.showNotification) {
          await reg.showNotification(title, options);
          return;
        }
      }
      new Notification(title, options);
    } catch {
      // fallback silently
    }
  }

  function sendNtfyPush(title, body) {
    try {
      const prefs = window.TrixStorage.getPrefs();
      const topic = String(prefs.ntfyTopic || '').trim();
      if (!topic || !/^[a-zA-Z0-9_-]{4,64}$/.test(topic)) return;
      fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
        method: 'POST',
        headers: {
          'Title': title,
          'Priority': 'high',
          'Tags': 'playing_cards,bell'
        },
        body
      }).catch(() => {});
    } catch {
      // non-fatal
    }
  }

  function cleanupRoomListeners() {
    roomRefs.forEach((ref) => {
      try { ref.off(); } catch {}
    });
    roomRefs = [];
    if (presenceRef) {
      try { presenceRef.remove(); } catch {}
      presenceRef = null;
    }
    if (bc) {
      try { bc.close(); } catch {}
      bc = null;
    }
  }

  function initLocalChannel(roomCode) {
    mode = 'local';
    isFirebaseConnected = false;
    callbacks.onStatus({
      mode: 'local',
      connected: true,
      label: 'مزامنة محلية (نفس الجهاز)'
    });
    callbacks.onPresence([{ id: getDeviceId(), name: getDeviceLabel(), self: true }]);

    if ('BroadcastChannel' in window) {
      bc = new BroadcastChannel(`diwan_trix_room_${roomCode}`);
      bc.onmessage = (e) => {
        const msg = e.data;
        if (!msg || msg.sender === getDeviceId()) return;
        if (msg.type === 'state' && msg.payload) {
          callbacks.onState(msg.payload, { remote: true });
        } else if (msg.type === 'event' && msg.payload) {
          handleIncomingEvent(msg.payload, true);
        }
      };
    }
  }

  function handleIncomingEvent(ev, isRemote) {
    if (!ev || !ev.id) return;
    if (seenEventIds.has(ev.id)) return;
    seenEventIds.add(ev.id);
    if (seenEventIds.size > 200) {
      const first = seenEventIds.values().next().value;
      seenEventIds.delete(first);
    }
    callbacks.onEvent(ev, { remote: isRemote });
  }

  function connect(roomCode, firebaseConfig, cbs) {
    if (cbs) callbacks = { ...callbacks, ...cbs };
    currentRoom = String(roomCode || window.TrixScoring.generateRoomCode()).toUpperCase();
    cleanupRoomListeners();

    const hasFirebase =
      firebaseConfig &&
      firebaseConfig.databaseURL &&
      typeof window.firebase !== 'undefined' &&
      window.firebase.database;

    if (!hasFirebase) {
      initLocalChannel(currentRoom);
      return { mode: 'local', roomCode: currentRoom };
    }

    try {
      const existingApps = window.firebase.apps || [];
      if (existingApps.length > 0) {
        const currentDbUrl = existingApps[0].options?.databaseURL;
        if (currentDbUrl === firebaseConfig.databaseURL) {
          firebaseApp = existingApps[0];
        } else {
          firebaseApp = window.firebase.initializeApp(firebaseConfig, `trix_${Date.now()}`);
        }
      } else {
        firebaseApp = window.firebase.initializeApp(firebaseConfig);
      }

      db = firebaseApp.database();
      mode = 'firebase';

      callbacks.onStatus({
        mode: 'firebase',
        connected: false,
        label: 'جارٍ الاتصال بـ Firebase...'
      });

      // Connection state listener
      const connectedRef = db.ref('.info/connected');
      connectedRef.on('value', (snap) => {
        isFirebaseConnected = !!snap.val();
        callbacks.onStatus({
          mode: 'firebase',
          connected: isFirebaseConnected,
          label: isFirebaseConnected
            ? 'متصل بالإنترنت (Firebase مجاني)'
            : 'انقطع الاتصال — يعيد المحاولة'
        });
        if (isFirebaseConnected) {
          registerPresence();
        }
      });
      roomRefs.push(connectedRef);

      // Room state listener
      const stateRef = db.ref(`rooms/${currentRoom}/state`);
      stateRef.on('value', (snap) => {
        const val = snap.val();
        if (val) {
          callbacks.onState(val, { remote: val.lastUpdatedBy !== getDeviceId() });
        }
      });
      roomRefs.push(stateRef);

      // Events listener (only react to new events after initial snapshot timestamp)
      const joinedAt = Date.now() - 2000;
      const eventsRef = db.ref(`rooms/${currentRoom}/events`).limitToLast(25);
      eventsRef.on('child_added', (snap) => {
        const ev = snap.val();
        if (!ev) return;
        const isRemote = ev.sender !== getDeviceId();
        const isFresh = (ev.ts || 0) >= joinedAt;
        if (!isFresh) {
          seenEventIds.add(ev.id || snap.key);
          callbacks.onEvent({ ...ev, id: ev.id || snap.key, historical: true }, { remote: isRemote });
          return;
        }
        handleIncomingEvent({ ...ev, id: ev.id || snap.key }, isRemote);
      });
      roomRefs.push(eventsRef);

      // Presence listener
      const presListRef = db.ref(`rooms/${currentRoom}/presence`);
      presListRef.on('value', (snap) => {
        const data = snap.val() || {};
        const devices = Object.entries(data).map(([id, info]) => ({
          id,
          name: info?.name || `جهاز ${id.slice(-4)}`,
          lastSeen: info?.lastSeen || 0,
          self: id === getDeviceId()
        }));
        callbacks.onPresence(devices.length ? devices : [{ id: getDeviceId(), name: getDeviceLabel(), self: true }]);
      });
      roomRefs.push(presListRef);

      return { mode: 'firebase', roomCode: currentRoom };
    } catch (err) {
      console.warn('Firebase init failed, falling back to local mode:', err);
      initLocalChannel(currentRoom);
      callbacks.onStatus({
        mode: 'local',
        connected: true,
        label: 'تعذر اتصال Firebase — يعمل محلياً',
        error: err.message
      });
      return { mode: 'local', roomCode: currentRoom, error: err.message };
    }
  }

  function registerPresence() {
    if (mode !== 'firebase' || !db || !currentRoom) return;
    try {
      presenceRef = db.ref(`rooms/${currentRoom}/presence/${getDeviceId()}`);
      presenceRef.onDisconnect().remove();
      presenceRef.set({
        name: getDeviceLabel(),
        lastSeen: Date.now()
      });
    } catch {}
  }

  function pushState(matchState) {
    const payload = {
      ...matchState,
      updatedAt: Date.now(),
      lastUpdatedBy: getDeviceId()
    };
    window.TrixStorage.saveCurrentMatch(payload);

    if (mode === 'firebase' && db && currentRoom) {
      db.ref(`rooms/${currentRoom}/state`).set(payload).catch((err) => {
        console.warn('Firebase pushState error:', err);
      });
    } else if (bc) {
      try {
        bc.postMessage({ type: 'state', sender: getDeviceId(), payload });
      } catch {}
    }
  }

  function pushEvent(title, body, type = 'round') {
    const ev = {
      id: `ev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      body,
      type,
      sender: getDeviceId(),
      senderName: getDeviceLabel(),
      ts: Date.now()
    };

    // Show immediately locally
    handleIncomingEvent(ev, false);

    if (mode === 'firebase' && db && currentRoom) {
      db.ref(`rooms/${currentRoom}/events/${ev.id}`).set(ev).catch(() => {});
    } else if (bc) {
      try {
        bc.postMessage({ type: 'event', sender: getDeviceId(), payload: ev });
      } catch {}
    }

    // Optional free lockscreen push via ntfy.sh
    sendNtfyPush(title, body);
  }

  function getInviteUrl(roomCode, includeConfig = false) {
    const base = window.location.origin + window.location.pathname;
    const params = new URLSearchParams();
    params.set('room', roomCode || currentRoom);
    if (includeConfig) {
      const cfg = window.TrixStorage.getSavedFirebaseConfig();
      if (cfg) params.set('cfg', encodeConfig(cfg));
    }
    return `${base}?${params.toString()}`;
  }

  return {
    connect,
    pushState,
    pushEvent,
    registerPresence,
    playChime,
    showBrowserNotification,
    sendNtfyPush,
    getInviteUrl,
    encodeConfig,
    decodeConfig,
    getDeviceId,
    getDeviceLabel,
    getMode: () => mode,
    isConnected: () => isFirebaseConnected || mode === 'local'
  };
})();
