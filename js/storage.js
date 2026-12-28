/**
 * ديوان التركس — التخزين المحلي، الأرشيف بالتاريخ، والإحصائيات التراكمية
 */
window.TrixStorage = (function () {
  const KEYS = {
    history: 'diwan_trix_history_v1',
    current: 'diwan_trix_current_match_v1',
    prefs: 'diwan_trix_prefs_v1',
    room: 'diwan_trix_room_code_v1',
    deviceId: 'diwan_trix_device_id_v1',
    deviceName: 'diwan_trix_device_name_v1',
    firebaseCfg: 'diwan_trix_firebase_cfg_v1',
    notifFeed: 'diwan_trix_notif_feed_v1'
  };

  function safeParse(raw, fallback) {
    try {
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function getPrefs() {
    return Object.assign(
      {
        theme: 'light',
        sound: true,
        selfDoubleRule: 'standard',
        ntfyTopic: ''
      },
      safeParse(localStorage.getItem(KEYS.prefs), {})
    );
  }

  function savePrefs(prefs) {
    localStorage.setItem(KEYS.prefs, JSON.stringify(prefs));
  }

  function getDeviceId() {
    let id = localStorage.getItem(KEYS.deviceId);
    if (!id) {
      id = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      localStorage.setItem(KEYS.deviceId, id);
    }
    return id;
  }

  function getDeviceName() {
    return localStorage.getItem(KEYS.deviceName) || '';
  }

  function saveDeviceName(name) {
    localStorage.setItem(KEYS.deviceName, String(name || '').trim().slice(0, 24));
  }

  function getRoomCode() {
    return localStorage.getItem(KEYS.room) || '';
  }

  function saveRoomCode(code) {
    localStorage.setItem(KEYS.room, String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12));
  }

  function getSavedFirebaseConfig() {
    const saved = safeParse(localStorage.getItem(KEYS.firebaseCfg), null);
    if (saved && saved.databaseURL) return saved;
    if (window.TRIX_FIREBASE_CONFIG && window.TRIX_FIREBASE_CONFIG.databaseURL) {
      return window.TRIX_FIREBASE_CONFIG;
    }
    return null;
  }

  function saveFirebaseConfig(cfg) {
    if (!cfg) {
      localStorage.removeItem(KEYS.firebaseCfg);
    } else {
      localStorage.setItem(KEYS.firebaseCfg, JSON.stringify(cfg));
    }
  }

  function getCurrentMatch() {
    return safeParse(localStorage.getItem(KEYS.current), null);
  }

  function saveCurrentMatch(match) {
    if (match) {
      localStorage.setItem(KEYS.current, JSON.stringify(match));
    }
  }

  function getHistory() {
    const arr = safeParse(localStorage.getItem(KEYS.history), []);
    return Array.isArray(arr) ? arr : [];
  }

  function saveHistory(arr) {
    localStorage.setItem(KEYS.history, JSON.stringify(arr.slice(0, 300)));
  }

  function upsertHistoryEntry(match) {
    const normalized = window.TrixScoring.normalizeMatch(match);
    const totals = window.TrixScoring.getMatchTotals(normalized);
    const entry = {
      ...normalized,
      archived: true,
      archivedAt: Date.now(),
      summary: {
        playerTotals: totals.playerTotals,
        teamTotals: totals.teamTotals,
        completedCount: totals.completedCount,
        totalExpected: totals.totalExpected,
        isComplete: totals.isComplete,
        winnerName: totals.winnerName,
        winnerScore: totals.winnerScore
      }
    };
    const list = getHistory().filter((item) => item.id !== entry.id);
    list.unshift(entry);
    list.sort((a, b) => (b.archivedAt || b.updatedAt || 0) - (a.archivedAt || a.updatedAt || 0));
    saveHistory(list);
    return entry;
  }

  function deleteHistoryEntry(matchId) {
    const list = getHistory().filter((item) => item.id !== matchId);
    saveHistory(list);
    return list;
  }

  function getNotifFeed() {
    const arr = safeParse(localStorage.getItem(KEYS.notifFeed), []);
    return Array.isArray(arr) ? arr : [];
  }

  function saveNotifFeed(arr) {
    localStorage.setItem(KEYS.notifFeed, JSON.stringify(arr.slice(0, 60)));
  }

  function computePlayerStats(history) {
    const map = {};
    (history || []).forEach((m) => {
      const totals = window.TrixScoring.getMatchTotals(m);
      const isTeams = m.playStyle === 'partnership';
      const maxPlayer = Math.max(...totals.playerTotals);
      const maxTeam = Math.max(...totals.teamTotals);

      m.players.forEach((rawName, idx) => {
        const name = String(rawName || '').trim();
        if (!name) return;
        if (!map[name]) {
          map[name] = { name, games: 0, wins: 0, totalScore: 0, bestScore: -Infinity, worstScore: Infinity };
        }
        const s = map[name];
        const pts = totals.playerTotals[idx];
        s.games++;
        s.totalScore += pts;
        if (pts > s.bestScore) s.bestScore = pts;
        if (pts < s.worstScore) s.worstScore = pts;
        if (isTeams) {
          const teamIdx = idx % 2;
          if (totals.teamTotals[teamIdx] === maxTeam && totals.completedCount > 0) s.wins++;
        } else {
          if (pts === maxPlayer && totals.completedCount > 0) s.wins++;
        }
      });
    });

    return Object.values(map).sort((a, b) => b.wins - a.wins || b.totalScore - a.totalScore);
  }

  function exportHistoryCSV(history) {
    const header = ['التاريخ', 'النظام', 'نوع اللعب', 'لاعب 1', 'نقاط 1', 'لاعب 2', 'نقاط 2', 'لاعب 3', 'نقاط 3', 'لاعب 4', 'نقاط 4', 'الفائز', 'الجولات'];
    const rows = (history || []).map((m) => {
      const t = window.TrixScoring.getMatchTotals(m);
      return [
        m.dateKey,
        window.TrixScoring.getModeLabel(m.mode),
        window.TrixScoring.getPlayStyleLabel(m.playStyle),
        m.players[0], t.playerTotals[0],
        m.players[1], t.playerTotals[1],
        m.players[2], t.playerTotals[2],
        m.players[3], t.playerTotals[3],
        t.winnerName,
        `${t.completedCount}/${t.totalExpected}`
      ].map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',');
    });
    return '\uFEFF' + [header.join(','), ...rows].join('\n');
  }

  return {
    getPrefs,
    savePrefs,
    getDeviceId,
    getDeviceName,
    saveDeviceName,
    getRoomCode,
    saveRoomCode,
    getSavedFirebaseConfig,
    saveFirebaseConfig,
    getCurrentMatch,
    saveCurrentMatch,
    getHistory,
    saveHistory,
    upsertHistoryEntry,
    deleteHistoryEntry,
    getNotifFeed,
    saveNotifFeed,
    computePlayerStats,
    exportHistoryCSV
  };
})();
