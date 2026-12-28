/**
 * ديوان التركس — محرك المزامنة الفورية المجانية والإشعارات
 * يعمل بـ 3 مستويات مجانية 100%:
 * 1) Firebase Realtime Database (خطة Spark المجانية — عند إضافة الإعدادات)
 * 2) مزامنة فورية مجانية عبر الإنترنت بدون أي إعداد أو حساب (ntfy.sh SSE)
 * 3) مزامنة محلية بين تبويبات نفس الجهاز (BroadcastChannel) تلقائياً
 */
window.TrixSync = (function () {
  let firebaseApp = null;
  let db = null;
  let currentRoom = null;
  let isFirebaseConnected = false;
  let isFreeCloudConnected = false;
  let mode = 'free'; // 'firebase' | 'free' | 'local'
  let roomRefs = [];
  let presenceRef = null;
  let bc = null;
  let sse = null;
  let sseReconnectTimer = null;
  let audioCtx = null;
  let seenEventIds = new Set();
  let seenMsgIds = new Set();
  let activePeers = {}; // deviceId -> { name, lastSeen }
  let peerPruneTimer = null;

  const FREE_TOPIC_PREFIX = 'diwan-trix-sync-v1-';

  let callbacks = {
    onState: () => {},
    onRoundPatch: () => {},
    onEvent: () => {},
    onPresence: () => {},
    onStatus: () => {},
    getCurrentState: () => null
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

  function getFreeTopic(roomCode) {
    return `${FREE_TOPIC_PREFIX}${String(roomCode || '').toLowerCase()}`;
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
    if (sse) {
      try { sse.close(); } catch {}
      sse = null;
    }
    if (sseReconnectTimer) {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }
    if (peerPruneTimer) {
      clearInterval(peerPruneTimer);
      peerPruneTimer = null;
    }
    activePeers = {};
  }

  function emitPresenceList() {
    const now = Date.now();
    const list = [{ id: getDeviceId(), name: getDeviceLabel(), lastSeen: now, self: true }];
    Object.entries(activePeers).forEach(([id, info]) => {
      if (id === getDeviceId()) return;
      if (now - (info.lastSeen || 0) < 5 * 60 * 1000) {
        list.push({ id, name: info.name || `جهاز ${id.slice(-4).toUpperCase()}`, lastSeen: info.lastSeen, self: false });
      } else {
        delete activePeers[id];
      }
    });
    callbacks.onPresence(list);
  }

  function touchPeer(id, name) {
    if (!id || id === getDeviceId()) return;
    activePeers[id] = { name: name || `جهاز ${id.slice(-4).toUpperCase()}`, lastSeen: Date.now() };
    emitPresenceList();
  }

  function publishFreeCloud(envelope) {
    if (mode !== 'free' || !currentRoom) return;
    const raw = JSON.stringify(envelope);
    const byteLen = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(raw).length : raw.length * 2;
    // Keep within ntfy.sh 4096-byte message limit safely
    if (byteLen > 3800) {
      return false;
    }
    // Using text/plain avoids CORS preflight OPTIONS request
    fetch(`https://ntfy.sh/${encodeURIComponent(getFreeTopic(currentRoom))}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: raw
    }).catch(() => {});
    return true;
  }

  function handleEnvelope(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.mid) {
      if (seenMsgIds.has(msg.mid)) return;
      seenMsgIds.add(msg.mid);
      if (seenMsgIds.size > 300) {
        seenMsgIds.delete(seenMsgIds.values().next().value);
      }
    }
    if (msg.sender === getDeviceId()) return;

    touchPeer(msg.sender, msg.senderName);

    if (msg.kind === 'hello') {
      // Reply with compact match metadata/state if we have rounds or newer state
      const current = callbacks.getCurrentState ? callbacks.getCurrentState() : null;
      if (current && Object.keys(current.rounds || {}).length > 0) {
        sendCompactState(current, true);
      } else {
        publishFreeCloud({
          kind: 'ack',
          mid: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          sender: getDeviceId(),
          senderName: getDeviceLabel(),
          ts: Date.now()
        });
      }
      return;
    }

    if (msg.kind === 'state' && msg.data) {
      callbacks.onState(msg.data, { remote: true });
    } else if (msg.kind === 'round_patch' && msg.data) {
      callbacks.onRoundPatch(msg.data, { remote: true });
    } else if (msg.kind === 'meta' && msg.data) {
      callbacks.onRoundPatch({ meta: msg.data }, { remote: true });
    } else if (msg.kind === 'event' && msg.data) {
      handleIncomingEvent(msg.data, true);
    }
  }

  function sendCompactState(matchState, skipIfTooLarge = false) {
    if (!matchState) return;
    const msg = {
      kind: 'state',
      mid: `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sender: getDeviceId(),
      senderName: getDeviceLabel(),
      ts: Date.now(),
      data: matchState
    };
    const sent = publishFreeCloud(msg);
    if (!sent && !skipIfTooLarge) {
      // Send lightweight metadata patch if full match exceeds 3.8KB
      publishFreeCloud({
        kind: 'meta',
        mid: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        sender: getDeviceId(),
        senderName: getDeviceLabel(),
        ts: Date.now(),
        data: {
          id: matchState.id,
          mode: matchState.mode,
          playStyle: matchState.playStyle,
          players: matchState.players,
          teamNames: matchState.teamNames,
          dateKey: matchState.dateKey,
          activeKingdom: matchState.activeKingdom,
          updatedAt: matchState.updatedAt || Date.now()
        }
      });
    }
  }

  function openFreeCloudSSE(roomCode) {
    if (!('EventSource' in window)) {
      callbacks.onStatus({
        mode: 'local',
        connected: true,
        label: 'مزامنة محلية'
      });
      return;
    }

    const topic = getFreeTopic(roomCode);
    // since=30m pulls recent rounds when a friend joins late!
    const url = `https://ntfy.sh/${encodeURIComponent(topic)}/sse?since=30m`;

    try {
      sse = new EventSource(url);
      sse.onopen = () => {
        isFreeCloudConnected = true;
        callbacks.onStatus({
          mode: 'free',
          connected: true,
          label: 'متصل بالإنترنت (مجاني)'
        });
        // Announce presence so existing devices in this room share their latest state
        publishFreeCloud({
          kind: 'hello',
          mid: `h_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          sender: getDeviceId(),
          senderName: getDeviceLabel(),
          ts: Date.now()
        });
      };

      sse.onmessage = (evt) => {
        try {
          const outer = JSON.parse(evt.data);
          if (!outer || outer.event !== 'message' || !outer.message) return;
          const inner = JSON.parse(outer.message);
          // Mark older buffered messages (> 15s old) as historical so they don't spam toasts on load
          const msgAgeMs = Date.now() - ((outer.time || 0) * 1000);
          if (inner && inner.kind === 'event' && inner.data && msgAgeMs > 15000) {
            inner.data.historical = true;
          }
          handleEnvelope(inner);
        } catch {
          // ignore non-JSON messages
        }
      };

      sse.onerror = () => {
        isFreeCloudConnected = false;
        callbacks.onStatus({
          mode: 'free',
          connected: false,
          label: 'جارٍ إعادة الاتصال...'
        });
      };
    } catch {
      isFreeCloudConnected = false;
      callbacks.onStatus({
        mode: 'local',
        connected: true,
        label: 'مزامنة محلية'
      });
    }
  }

  function initFreeAndLocalChannel(roomCode) {
    mode = 'free';
    isFirebaseConnected = false;
    isFreeCloudConnected = false;

    callbacks.onStatus({
      mode: 'free',
      connected: false,
      label: 'جارٍ الاتصال المجاني...'
    });
    emitPresenceList();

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

    openFreeCloudSSE(roomCode);
    peerPruneTimer = setInterval(emitPresenceList, 30000);
  }

  function handleIncomingEvent(ev, isRemote) {
    if (!ev || !ev.id) return;
    if (seenEventIds.has(ev.id)) return;
    seenEventIds.add(ev.id);
    if (seenEventIds.size > 250) {
      seenEventIds.delete(seenEventIds.values().next().value);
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
      initFreeAndLocalChannel(currentRoom);
      return { mode: 'free', roomCode: currentRoom };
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

      const connectedRef = db.ref('.info/connected');
      connectedRef.on('value', (snap) => {
        isFirebaseConnected = !!snap.val();
        callbacks.onStatus({
          mode: 'firebase',
          connected: isFirebaseConnected,
          label: isFirebaseConnected
            ? 'متصل (Firebase مجاني)'
            : 'يعيد الاتصال...'
        });
        if (isFirebaseConnected) {
          registerPresence();
        }
      });
      roomRefs.push(connectedRef);

      const stateRef = db.ref(`rooms/${currentRoom}/state`);
      stateRef.on('value', (snap) => {
        const val = snap.val();
        if (val) {
          callbacks.onState(val, { remote: val.lastUpdatedBy !== getDeviceId() });
        }
      });
      roomRefs.push(stateRef);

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
      console.warn('Firebase init failed, using free instant sync:', err);
      initFreeAndLocalChannel(currentRoom);
      return { mode: 'free', roomCode: currentRoom, error: err.message };
    }
  }

  function registerPresence() {
    if (mode === 'firebase' && db && currentRoom) {
      try {
        presenceRef = db.ref(`rooms/${currentRoom}/presence/${getDeviceId()}`);
        presenceRef.onDisconnect().remove();
        presenceRef.set({
          name: getDeviceLabel(),
          lastSeen: Date.now()
        });
      } catch {}
    } else if (mode === 'free') {
      publishFreeCloud({
        kind: 'hello',
        mid: `h_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        sender: getDeviceId(),
        senderName: getDeviceLabel(),
        ts: Date.now()
      });
      emitPresenceList();
    }
  }

  function pushState(matchState, roundPatch = null) {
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
      return;
    }

    if (bc) {
      try {
        bc.postMessage({ type: 'state', sender: getDeviceId(), payload });
      } catch {}
    }

    if (mode === 'free') {
      // If a single round was added/edited/deleted, always send a tiny patch so it works for large matches too
      if (roundPatch) {
        publishFreeCloud({
          kind: 'round_patch',
          mid: `r_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          sender: getDeviceId(),
          senderName: getDeviceLabel(),
          ts: Date.now(),
          data: {
            matchId: payload.id,
            mode: payload.mode,
            playStyle: payload.playStyle,
            players: payload.players,
            teamNames: payload.teamNames,
            dateKey: payload.dateKey,
            activeKingdom: payload.activeKingdom,
            lastRoundKey: payload.lastRoundKey,
            updatedAt: payload.updatedAt,
            ...roundPatch
          }
        });
      } else {
        sendCompactState(payload);
      }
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

    handleIncomingEvent(ev, false);

    if (mode === 'firebase' && db && currentRoom) {
      db.ref(`rooms/${currentRoom}/events/${ev.id}`).set(ev).catch(() => {});
    } else {
      if (bc) {
        try {
          bc.postMessage({ type: 'event', sender: getDeviceId(), payload: ev });
        } catch {}
      }
      if (mode === 'free') {
        publishFreeCloud({
          kind: 'event',
          mid: `e_${ev.id}`,
          sender: getDeviceId(),
          senderName: getDeviceLabel(),
          ts: ev.ts,
          data: ev
        });
      }
    }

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
    isConnected: () => isFirebaseConnected || isFreeCloudConnected
  };
})();
