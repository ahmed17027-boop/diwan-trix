/**
 * ديوان التركس — وحدة التحكم الرئيسية بالواجهة والتفاعل
 */
(function () {
  const S = window.TrixScoring;
  const Store = window.TrixStorage;
  const Sync = window.TrixSync;

  let match = null;
  let history = [];
  let notifFeed = [];
  let unreadNotifs = 0;
  let roomCode = '';
  let presenceList = [];
  let activeView = 'live';

  // Modal editing state
  let setupIsEditPlayersOnly = false;
  let setupMode = 'complex';
  let setupPlayStyle = 'individual';
  let editingRound = null; // { kingdomIdx, contractType, payload, isExisting }
  let activeHistoryDetailMatch = null;
  let lastScoreSignature = '';

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function $(id) {
    return document.getElementById(id);
  }

  /* =========================================================
     Bootstrap & URL Parameters (1-tap invite link + config)
     ========================================================= */
  function init() {
    applyTheme(Store.getPrefs().theme);

    const params = new URLSearchParams(window.location.search);
    const urlCfg = params.get('cfg');
    if (urlCfg) {
      const decoded = Sync.decodeConfig(urlCfg);
      if (decoded && decoded.databaseURL) {
        Store.saveFirebaseConfig(decoded);
        // Clean cfg param from URL bar for neatness while keeping room
        params.delete('cfg');
        const nextUrl = `${window.location.pathname}${params.toString() ? '?' + params.toString() : ''}`;
        window.history.replaceState({}, '', nextUrl);
      }
    }

    const DEFAULT_ROOM_CODE = 'FQYYM6';
    const urlRoom = params.get('room');
    roomCode = (urlRoom || Store.getRoomCode() || DEFAULT_ROOM_CODE)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 12);
    if (!roomCode || roomCode.length < 4) roomCode = DEFAULT_ROOM_CODE;
    Store.saveRoomCode(roomCode);

    const savedMatch = Store.getCurrentMatch();
    match = savedMatch ? S.normalizeMatch(savedMatch) : S.createNewMatch();
    Store.saveCurrentMatch(match);

    history = Store.getHistory();
    notifFeed = Store.getNotifFeed();

    bindEvents();
    registerServiceWorker();
    syncPrefsToUI();
    connectRoom();
    renderAll();

    // Update notification permission status text
    updateNotifPermissionUI();
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  function connectRoom() {
    const cfg = Store.getSavedFirebaseConfig();
    Sync.connect(roomCode, cfg, {
      onState: handleRemoteState,
      onRoundPatch: handleRemoteRoundPatch,
      onEvent: handleSyncEvent,
      onPresence: handlePresenceUpdate,
      onStatus: handleSyncStatus,
      getCurrentState: () => match
    });
    updateRoomCodeUI();
  }

  function handleRemoteState(remoteMatch, { remote }) {
    if (!remoteMatch) return;
    const normalized = S.normalizeMatch(remoteMatch);
    if (remote && (normalized.updatedAt || 0) >= (match.updatedAt || 0)) {
      match = normalized;
      Store.saveCurrentMatch(match);
      renderLive();
      renderSheet();
    } else if (!remote && !match) {
      match = normalized;
      renderAll();
    }
  }

  function handleRemoteRoundPatch(patch, { remote }) {
    if (!remote || !patch) return;
    const meta = patch.meta || patch;
    if (meta.id && match.id !== meta.id) {
      // New match started on another device
      match = S.createNewMatch({
        mode: meta.mode,
        playStyle: meta.playStyle,
        players: meta.players,
        teamNames: meta.teamNames,
        dateKey: meta.dateKey
      });
      match.id = meta.id;
    } else {
      if (meta.players) match.players = meta.players;
      if (meta.teamNames) match.teamNames = meta.teamNames;
      if (meta.mode) match.mode = meta.mode;
      if (meta.playStyle) match.playStyle = meta.playStyle;
      if (meta.dateKey) match.dateKey = meta.dateKey;
    }

    if (Number.isInteger(meta.activeKingdom)) {
      match.activeKingdom = meta.activeKingdom;
    }

    if (patch.deleteKey) {
      delete match.rounds[patch.deleteKey];
      if (match.lastRoundKey === patch.deleteKey) match.lastRoundKey = null;
    }
    if (patch.roundKey && patch.roundData) {
      match.rounds[patch.roundKey] = patch.roundData;
      match.lastRoundKey = patch.lastRoundKey || patch.roundKey;
    }
    match.updatedAt = meta.updatedAt || Date.now();
    Store.saveCurrentMatch(match);

    const totals = S.getMatchTotals(match);
    if (totals.isComplete) {
      Store.upsertHistoryEntry(match);
      history = Store.getHistory();
    }

    renderLive();
    renderSheet();
    if (activeView === 'history') renderHistory();
  }

  function handleSyncEvent(ev, { remote }) {
    if (!ev) return;
    const exists = notifFeed.some((n) => n.id === ev.id);
    if (!exists) {
      notifFeed.unshift({
        id: ev.id,
        title: ev.title,
        body: ev.body,
        type: ev.type || 'info',
        senderName: ev.senderName || '',
        ts: ev.ts || Date.now()
      });
      notifFeed = notifFeed.slice(0, 60);
      Store.saveNotifFeed(notifFeed);
    }

    if (ev.historical) {
      renderNotifFeed();
      return;
    }

    showToast(ev.title, ev.body, ev.type === 'finish' ? '🏆' : ev.type === 'info' ? 'ℹ️' : '🃏');
    Sync.playChime(ev.type === 'finish' ? 'finish' : 'round');

    if (remote) {
      unreadNotifs++;
      updateNotifBadge();
      Sync.showBrowserNotification(ev.title, ev.body);
    } else if (document.hidden) {
      Sync.showBrowserNotification(ev.title, ev.body);
    }

    renderNotifFeed();
  }

  function handlePresenceUpdate(list) {
    presenceList = Array.isArray(list) ? list : [];
    const count = presenceList.length || 1;
    $('hero-devices-badge').textContent = count === 1 ? '1 جهاز متصل' : `${count} أجهزة متصلة`;
    $('presence-count').textContent = String(count);
    $('presence-list').innerHTML = presenceList
      .map((d) => `<span class="presence-pill">● ${escapeHtml(d.name)}${d.self ? ' (أنت)' : ''}</span>`)
      .join('');
  }

  function handleSyncStatus(status) {
    const dot = $('header-sync-dot');
    const txt = $('header-sync-text');
    const badge = $('firebase-status-badge');
    const banner = $('firebase-status-banner');
    const bannerText = $('firebase-status-text');

    if (status.mode === 'firebase') {
      dot.className = 'sync-dot ' + (status.connected ? 'online' : 'offline');
    } else if (status.mode === 'free') {
      dot.className = 'sync-dot ' + (status.connected ? 'online' : 'local');
    } else {
      dot.className = 'sync-dot local';
    }
    txt.textContent = status.label;

    if (status.mode === 'firebase' && status.connected) {
      badge.className = 'remain-badge ok';
      badge.textContent = 'متصل عبر Firebase ✓';
      banner.className = 'status-banner success';
      bannerText.textContent = 'التطبيق مربوط بـ Firebase Spark المجاني! كل نتيجة تُحفظ سحابياً وتصل لحظياً لكل الهواتف في الغرفة.';
    } else if (status.mode === 'free' && status.connected) {
      badge.className = 'remain-badge ok';
      badge.textContent = 'مزامنة مجانية نشطة ✓';
      banner.className = 'status-banner success';
      bannerText.textContent = 'جاهز بدون أي إعداد! شارك رابط الغرفة أو الكود مع أصدقائك وستصل كل نتيجة وإشعار فورياً لهواتفهم مجاناً 100%. (ربط Firebase بالأسفل اختياري فقط للتخزين السحابي الدائم).';
    } else if (status.connected === false) {
      badge.className = 'remain-badge';
      badge.textContent = 'يعيد الاتصال...';
      banner.className = 'status-banner warning';
      bannerText.textContent = 'جارٍ الاتصال بخادم المزامنة المجاني... تأكد من اتصالك بالإنترنت.';
    } else {
      badge.className = 'remain-badge';
      badge.textContent = 'وضع محلي';
      banner.className = 'status-banner info';
      bannerText.textContent = 'يعمل التطبيق حالياً بوضع المزامنة المحلية بين النوافذ.';
    }
  }

  /* =========================================================
     Theme & Notifications UI
     ========================================================= */
  function applyTheme(theme) {
    const t = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', t);
    $('theme-icon-moon').classList.toggle('hidden', t === 'dark');
    $('theme-icon-sun').classList.toggle('hidden', t !== 'dark');
    const darkToggle = $('toggle-dark-mode');
    if (darkToggle) darkToggle.checked = t === 'dark';
  }

  function updateNotifBadge() {
    const badge = $('notif-badge');
    if (unreadNotifs > 0) {
      badge.textContent = unreadNotifs > 9 ? '9+' : String(unreadNotifs);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  function updateNotifPermissionUI() {
    const statusEl = $('notif-permission-status');
    const btn = $('btn-request-notif');
    if (!('Notification' in window)) {
      statusEl.textContent = 'المتصفح الحالي لا يدعم إشعارات الشاشة — ستظهر الإشعارات داخل التطبيق';
      btn.disabled = true;
      btn.textContent = 'غير مدعوم';
      return;
    }
    if (Notification.permission === 'granted') {
      statusEl.textContent = 'مفعّلة ✓ ستصلك إشعارات فورية بكل نتيجة';
      btn.textContent = 'مفعّل ✓';
      btn.disabled = true;
    } else if (Notification.permission === 'denied') {
      statusEl.textContent = 'محظورة من إعدادات المتصفح — يمكنك السماح بها من أيقونة القفل بالأعلى';
      btn.textContent = 'محظور';
      btn.disabled = true;
    } else {
      statusEl.textContent = 'اضغط لتفعيل إشعارات الشاشة المجانية';
      btn.textContent = 'تفعيل';
      btn.disabled = false;
    }
  }

  function showToast(title, body, icon = '🔔') {
    const container = $('toast-container');
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = `
      <div class="toast-icon">${escapeHtml(icon)}</div>
      <div class="toast-content">
        <div class="toast-title">${escapeHtml(title)}</div>
        <div class="toast-body">${escapeHtml(body)}</div>
      </div>
      <button type="button" style="color:var(--ink-muted); font-size:1rem; padding:2px 4px;" aria-label="إغلاق">✕</button>
    `;
    const closeBtn = el.querySelector('button');
    const remove = () => {
      if (el.classList.contains('leaving')) return;
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 260);
    };
    closeBtn.addEventListener('click', remove);
    container.prepend(el);
    // Keep max 3 toasts
    while (container.children.length > 3) {
      container.lastChild.remove();
    }
    setTimeout(remove, 5200);
  }

  /* =========================================================
     Rendering
     ========================================================= */
  function renderAll() {
    renderLive();
    renderSheet();
    renderHistory();
    renderNotifFeed();
    updateRoomCodeUI();
  }

  function updateRoomCodeUI() {
    $('header-room-code').textContent = roomCode;
    $('settings-room-code').textContent = roomCode;
    renderQRCode();
  }

  function renderQRCode() {
    const wrap = $('qr-container');
    if (!wrap) return;
    const hasCfg = !!Store.getSavedFirebaseConfig();
    const url = Sync.getInviteUrl(roomCode, hasCfg);
    if (typeof window.qrcode === 'function') {
      try {
        const qr = window.qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        wrap.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2 });
        return;
      } catch {}
    }
    wrap.innerHTML = `<div style="padding:14px; text-align:center; font-size:0.8rem; color:#333;">كود الغرفة: <strong>${escapeHtml(roomCode)}</strong></div>`;
  }

  function renderLive() {
    const totals = S.getMatchTotals(match);
    const contracts = S.getContractsForMode(match.mode);
    const activeK = match.activeKingdom;
    const kingName = match.players[activeK] || `لاعب ${activeK + 1}`;
    const pct = totals.totalExpected > 0 ? Math.round((totals.completedCount / totals.totalExpected) * 100) : 0;

    $('hero-mode-badge').textContent = S.getModeLabel(match.mode);
    $('hero-playstyle-badge').textContent = S.getPlayStyleLabel(match.playStyle);
    $('hero-date-badge').textContent = S.formatArabicDate(match.dateKey) || match.dateKey;
    $('hero-title').textContent = totals.isComplete ? `اكتملت الممالك الأربع!` : `مملكة ${kingName}`;
    $('hero-subtitle').textContent = totals.isComplete
      ? `الفائز: ${totals.winnerName} بمجموع ${S.formatSigned(totals.winnerScore)} نقطة`
      : `اختر طلبة من مملكة ${kingName} لتسجيل نتيجتها وإرسال إشعار فوري لجميع اللاعبين`;
    $('hero-progress-fill').style.width = `${pct}%`;
    $('hero-progress-label').textContent = `${totals.completedCount} / ${totals.totalExpected}`;

    // Finished banner
    const finishedBanner = $('match-finished-banner');
    if (totals.isComplete) {
      finishedBanner.classList.remove('hidden');
      $('finished-winner-text').textContent = `الفائز: ${totals.winnerName} — المجموع: ${S.formatSigned(totals.winnerScore)} نقطة`;
    } else {
      finishedBanner.classList.add('hidden');
    }

    // Scorecards
    const sig = totals.playerTotals.join(',');
    const changed = lastScoreSignature && lastScoreSignature !== sig;
    lastScoreSignature = sig;

    const scContainer = $('scorecards-container');
    if (match.playStyle === 'partnership') {
      scContainer.classList.add('teams-mode');
      const maxT = Math.max(...totals.teamTotals);
      scContainer.innerHTML = [0, 1].map((tIdx) => {
        const total = totals.teamTotals[tIdx];
        const delta = totals.teamLastDelta[tIdx];
        const isLeader = totals.completedCount > 0 && total === maxT;
        const pA = tIdx;
        const pB = tIdx + 2;
        const rankPos = totals.teamRanks.indexOf(tIdx) + 1;
        const valClass = total > 0 ? 'positive' : total < 0 ? 'negative' : '';
        return `
          <div class="score-card ${isLeader ? 'leader' : ''} ${changed ? 'score-pop' : ''}">
            <div class="score-card-top">
              <div class="player-identity">
                <div class="player-avatar">${isLeader ? '👑' : (tIdx === 0 ? 'أ' : 'ب')}</div>
                <div style="min-width:0;">
                  <div class="player-name">${escapeHtml(match.teamNames[tIdx])}</div>
                  <div class="player-role">${escapeHtml(match.players[pA])} + ${escapeHtml(match.players[pB])}</div>
                </div>
              </div>
              <span class="rank-chip">${rankPos === 1 && totals.completedCount > 0 ? 'المتصدر' : `#${rankPos}`}</span>
            </div>
            <div class="score-card-value num ${valClass}">${S.formatSigned(total)}</div>
            <div class="score-card-foot">
              <span>${delta !== 0 ? `<span class="delta-pill ${delta > 0 ? 'pos' : 'neg'}">${S.formatSigned(delta)}</span>` : '—'}</span>
              <span>مجموع الفريق</span>
            </div>
            <div class="team-subscores">
              <span>${escapeHtml(match.players[pA])}: <strong class="num">${S.formatSigned(totals.playerTotals[pA])}</strong></span>
              <span>${escapeHtml(match.players[pB])}: <strong class="num">${S.formatSigned(totals.playerTotals[pB])}</strong></span>
            </div>
          </div>
        `;
      }).join('');
    } else {
      scContainer.classList.remove('teams-mode');
      const maxP = Math.max(...totals.playerTotals);
      scContainer.innerHTML = [0, 1, 2, 3].map((pIdx) => {
        const total = totals.playerTotals[pIdx];
        const delta = totals.lastDelta[pIdx];
        const isLeader = totals.completedCount > 0 && total === maxP;
        const isKing = pIdx === activeK && !totals.isComplete;
        const rankPos = totals.playerRanks.indexOf(pIdx) + 1;
        const valClass = total > 0 ? 'positive' : total < 0 ? 'negative' : '';
        const initial = escapeHtml((match.players[pIdx] || 'ل').charAt(0));
        return `
          <div class="score-card ${isLeader ? 'leader' : ''} ${isKing ? 'active-king' : ''} ${changed ? 'score-pop' : ''}">
            <div class="score-card-top">
              <div class="player-identity">
                <div class="player-avatar">${isLeader ? '👑' : initial}</div>
                <div style="min-width:0;">
                  <div class="player-name">${escapeHtml(match.players[pIdx])}</div>
                  <div class="player-role">${isKing ? 'صاحب المملكة' : `اللاعب ${pIdx + 1}`}</div>
                </div>
              </div>
              <span class="rank-chip">#${rankPos}</span>
            </div>
            <div class="score-card-value num ${valClass}">${S.formatSigned(total)}</div>
            <div class="score-card-foot">
              <span>${delta !== 0 ? `<span class="delta-pill ${delta > 0 ? 'pos' : 'neg'}">${S.formatSigned(delta)}</span>` : 'بانتظار الجولة'}</span>
              <span>مملكة: <strong class="num">${S.formatSigned(totals.kingdomTotals[pIdx][pIdx])}</strong></span>
            </div>
          </div>
        `;
      }).join('');
    }

    // Kingdom Tabs
    $('kingdom-tabs').innerHTML = [0, 1, 2, 3].map((kIdx) => {
      const doneCount = contracts.filter((c) => !!match.rounds[`${kIdx}_${c}`]).length;
      const isDone = doneCount === contracts.length;
      return `
        <button type="button" class="kingdom-tab ${kIdx === activeK ? 'active' : ''} ${isDone ? 'done' : ''}" data-kingdom="${kIdx}">
          <span class="kingdom-tab-label">مملكة ${kIdx + 1}</span>
          <span class="kingdom-tab-king">${escapeHtml(match.players[kIdx])}</span>
          <span class="kingdom-tab-status num">${doneCount}/${contracts.length}${isDone ? ' ✓' : ''}</span>
        </button>
      `;
    }).join('');

    // Contracts Grid for Active Kingdom
    const cg = $('contracts-grid');
    cg.classList.toggle('complex-grid', match.mode === 'complex');
    cg.innerHTML = contracts.map((cId) => {
      const info = S.CONTRACTS[cId];
      const existing = match.rounds[`${activeK}_${cId}`];
      return `
        <button type="button" class="contract-btn ${existing ? 'completed' : ''}" data-contract="${cId}">
          <div class="contract-info">
            <span class="suit-emblem ${info.emblemClass}">${info.emblem}</span>
            <div style="min-width:0;">
              <div class="contract-name">${info.name}</div>
              <div class="contract-pts">${info.subtitle}</div>
            </div>
          </div>
          <span class="contract-state ${existing ? 'done' : 'pending'}">${existing ? 'تعديل ✓' : 'تسجيل'}</span>
        </button>
      `;
    }).join('');

    // Recent rounds feed
    const roundsArr = Object.entries(match.rounds || {})
      .map(([key, r]) => ({ key, ...r }))
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
      .slice(0, 6);

    const recentContainer = $('recent-rounds-list');
    if (roundsArr.length === 0) {
      recentContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🃏</div>
          <h3>لم تُسجّل أي جولة بعد</h3>
          <p>اضغط على زر "تسجيل جولة" أو اختر إحدى الطلبات بالأعلى لتبدأ التسجيل ومشاركة النتائج مع باقي الأجهزة.</p>
        </div>
      `;
    } else {
      recentContainer.innerHTML = roundsArr.map((r) => {
        const info = S.CONTRACTS[r.contractType] || { name: r.contractType, emblem: '🃏', emblemClass: 'green' };
        const king = match.players[r.kingdomIdx] || `لاعب ${r.kingdomIdx + 1}`;
        return `
          <div class="round-item">
            <div class="round-item-head">
              <span class="suit-emblem ${info.emblemClass}" style="width:34px;height:34px;font-size:1rem;">${info.emblem}</span>
              <div>
                <div class="round-item-title">${info.name} — مملكة ${escapeHtml(king)}</div>
                <div class="round-item-meta">${S.formatTime(r.ts)}${r.recordedBy ? ` • بواسطة ${escapeHtml(r.recordedBy)}` : ''}</div>
              </div>
            </div>
            <div class="round-scores-strip">
              ${r.scores.map((val, pIdx) => `
                <span class="mini-score">
                  <span>${escapeHtml(match.players[pIdx])}</span>
                  <span class="val num ${val > 0 ? 'pos' : val < 0 ? 'neg' : ''}">${S.formatSigned(val)}</span>
                </span>
              `).join('')}
              <button type="button" class="btn btn-secondary btn-sm" data-edit-round-k="${r.kingdomIdx}" data-edit-round-c="${r.contractType}">تعديل</button>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  function renderSheet() {
    const table = $('full-sheet-table');
    const thead = table.querySelector('thead');
    const tbody = table.querySelector('tbody');
    const tfoot = table.querySelector('tfoot');
    const contracts = S.getContractsForMode(match.mode);
    const totals = S.getMatchTotals(match);

    thead.innerHTML = `
      <tr>
        <th class="label-col">الطلبة / المملكة</th>
        ${match.players.map((p, i) => `<th>${escapeHtml(p)}${match.playStyle === 'partnership' ? `<br><small style="color:var(--ink-muted);font-weight:600;">${i % 2 === 0 ? escapeHtml(match.teamNames[0]) : escapeHtml(match.teamNames[1])}</small>` : ''}</th>`).join('')}
      </tr>
    `;

    const rows = [];
    for (let k = 0; k < 4; k++) {
      rows.push(`<tr class="kingdom-divider"><td colspan="5">👑 المملكة ${k + 1}: ${escapeHtml(match.players[k])}</td></tr>`);
      contracts.forEach((cId) => {
        const info = S.CONTRACTS[cId];
        const r = match.rounds[`${k}_${cId}`];
        rows.push(`
          <tr class="clickable-row" data-edit-round-k="${k}" data-edit-round-c="${cId}">
            <td class="label-col">${info.emblem} ${info.name}</td>
            ${[0, 1, 2, 3].map((pIdx) => {
              if (!r) return `<td class="zero">—</td>`;
              const v = Number(r.scores[pIdx]) || 0;
              return `<td class="num ${v > 0 ? 'pos' : v < 0 ? 'neg' : 'zero'}">${S.formatSigned(v)}</td>`;
            }).join('')}
          </tr>
        `);
      });
    }
    tbody.innerHTML = rows.join('');

    let footHtml = `
      <tr class="total-row">
        <td class="label-col">المجموع الكلي</td>
        ${totals.playerTotals.map((v) => `<td class="num ${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${S.formatSigned(v)}</td>`).join('')}
      </tr>
    `;
    if (match.playStyle === 'partnership') {
      footHtml += `
        <tr class="total-row" style="background:var(--accent-brass-soft);">
          <td class="label-col">مجموع الفرق</td>
          <td colspan="2" class="num">${escapeHtml(match.teamNames[0])}: <strong>${S.formatSigned(totals.teamTotals[0])}</strong></td>
          <td colspan="2" class="num">${escapeHtml(match.teamNames[1])}: <strong>${S.formatSigned(totals.teamTotals[1])}</strong></td>
        </tr>
      `;
    }
    tfoot.innerHTML = footHtml;
  }

  function renderHistory() {
    history = Store.getHistory();
    const search = ($('history-search').value || '').trim().toLowerCase();
    const dateFilter = $('history-date-filter').value || '';

    // All-time stats
    const stats = Store.computePlayerStats(history);
    const statsEl = $('all-time-stats');
    if (stats.length === 0) {
      statsEl.innerHTML = `<div class="empty-state" style="grid-column:1/-1; padding:18px;">
        <p style="margin:0;">ستظهر إحصائيات اللاعبين تلقائياً بمجرد حفظ أول مباراة في الأرشيف.</p>
      </div>`;
    } else {
      statsEl.innerHTML = stats.map((s) => `
        <div class="stat-card">
          <div class="stat-card-name">
            <span>${escapeHtml(s.name)}</span>
            <span class="rank-chip">🏆 ${s.wins}</span>
          </div>
          <div class="stat-row"><span>عدد المباريات</span><strong class="num">${s.games}</strong></div>
          <div class="stat-row"><span>المجموع التراكمي</span><strong class="num" style="color:${s.totalScore >= 0 ? 'var(--accent-success)' : 'var(--accent-crimson)'};">${S.formatSigned(s.totalScore)}</strong></div>
          <div class="stat-row"><span>أعلى نتيجة</span><strong class="num">${S.formatSigned(s.bestScore === -Infinity ? 0 : s.bestScore)}</strong></div>
        </div>
      `).join('');
    }

    // Filter list
    const filtered = history.filter((m) => {
      if (dateFilter && m.dateKey !== dateFilter) return false;
      if (search) {
        const hay = [
          m.players.join(' '),
          (m.teamNames || []).join(' '),
          S.getModeLabel(m.mode),
          S.getPlayStyleLabel(m.playStyle),
          m.dateKey
        ].join(' ').toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const listEl = $('history-list');
    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">📅</div>
          <h3>لا توجد مباريات محفوظة مطابقة</h3>
          <p>اضغط على "حفظ اليوم" من صفحة الطاولة لتسجيل المباراة الحالية بتاريخ اليوم (${S.getTodayDateKey()}).</p>
        </div>
      `;
      return;
    }

    // Group by dateKey
    const groups = {};
    filtered.forEach((m) => {
      const k = m.dateKey || 'غير محدد';
      if (!groups[k]) groups[k] = [];
      groups[k].push(m);
    });

    const today = S.getTodayDateKey();
    listEl.innerHTML = Object.entries(groups)
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([dk, items]) => {
        const label = dk === today ? `اليوم — ${S.formatArabicDate(dk)} (${dk})` : `${S.formatArabicDate(dk)} (${dk})`;
        return `
          <div class="history-date-group">📅 ${escapeHtml(label)}</div>
          ${items.map((m) => {
            const t = S.getMatchTotals(m);
            const maxP = Math.max(...t.playerTotals);
            return `
              <div class="history-card">
                <div class="history-card-head">
                  <div>
                    <div style="font-weight:800; font-size:0.98rem;">
                      ${S.getModeLabel(m.mode)} • ${S.getPlayStyleLabel(m.playStyle)}
                    </div>
                    <div class="section-subtitle">
                      ${S.formatTime(m.archivedAt || m.updatedAt)} • ${t.completedCount}/${t.totalExpected} جولة • الفائز: <strong>${escapeHtml(t.winnerName)}</strong>
                    </div>
                  </div>
                  <span class="remain-badge ${t.isComplete ? 'ok' : ''}">${t.isComplete ? 'مكتملة ✓' : 'قيد اللعب'}</span>
                </div>
                <div class="history-scores-grid">
                  ${m.players.map((p, i) => `
                    <div class="history-score-pill ${t.playerTotals[i] === maxP && t.completedCount > 0 ? 'winner' : ''}">
                      <span>${escapeHtml(p)}</span>
                      <span class="num" style="color:${t.playerTotals[i] >= 0 ? 'var(--accent-success)' : 'var(--accent-crimson)'};">${S.formatSigned(t.playerTotals[i])}</span>
                    </div>
                  `).join('')}
                </div>
                <div class="history-actions">
                  <button type="button" class="btn btn-secondary btn-sm" data-view-history="${escapeHtml(m.id)}">التفاصيل</button>
                  <button type="button" class="btn btn-secondary btn-sm" data-share-history="${escapeHtml(m.id)}">مشاركة</button>
                  <button type="button" class="btn btn-secondary btn-sm" data-load-history="${escapeHtml(m.id)}">استكمال على الطاولة</button>
                  <button type="button" class="btn btn-danger btn-sm" data-delete-history="${escapeHtml(m.id)}">حذف</button>
                </div>
              </div>
            `;
          }).join('')}
        `;
      }).join('');
  }

  function renderNotifFeed() {
    const body = $('notifications-feed-body');
    if (!notifFeed.length) {
      body.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🔔</div>
          <h3>لا توجد إشعارات بعد</h3>
          <p>عند تسجيل أي جولة أو تعديل نتيجة ستظهر هنا لحظياً على جميع الأجهزة المتصلة.</p>
        </div>
      `;
      return;
    }
    body.innerHTML = notifFeed.map((n) => `
      <div class="event-feed-item">
        <div class="event-feed-title">${escapeHtml(n.title)}</div>
        <div class="event-feed-body">${escapeHtml(n.body)}</div>
        <div class="event-feed-time">${S.formatTime(n.ts)}${n.senderName ? ` • ${escapeHtml(n.senderName)}` : ''}</div>
      </div>
    `).join('');
  }

  function syncPrefsToUI() {
    const prefs = Store.getPrefs();
    $('toggle-sound').checked = prefs.sound !== false;
    $('select-self-double').value = prefs.selfDoubleRule || 'standard';
    $('ntfy-topic-input').value = prefs.ntfyTopic || '';
    $('device-name-input').value = Store.getDeviceName();

    const cfg = Store.getSavedFirebaseConfig();
    if (cfg && cfg.databaseURL) {
      $('firebase-config-json').value = JSON.stringify(cfg, null, 2);
    }
  }

  /* =========================================================
     Modals Helpers
     ========================================================= */
  function openModal(id) {
    $(id).classList.add('open');
  }

  function closeModal(id) {
    $(id).classList.remove('open');
  }

  function openSetupModal(editPlayersOnly = false) {
    setupIsEditPlayersOnly = editPlayersOnly;
    setupMode = match.mode;
    setupPlayStyle = match.playStyle;

    $('setup-modal-title').textContent = editPlayersOnly ? 'تعديل أسماء اللاعبين والفرق' : 'إعداد مباراة جديدة';
    $('btn-confirm-setup').textContent = editPlayersOnly ? 'حفظ الأسماء' : 'بدء المباراة';
    $('setup-mode-section').classList.toggle('hidden', editPlayersOnly);
    $('setup-playstyle-section').classList.toggle('hidden', editPlayersOnly);
    $('setup-date-section').classList.toggle('hidden', editPlayersOnly);

    [0, 1, 2, 3].forEach((i) => {
      $(`player-name-${i}`).value = match.players[i] || '';
    });
    $('team-name-0').value = match.teamNames[0] || 'الفريق أ';
    $('team-name-1').value = match.teamNames[1] || 'الفريق ب';
    $('setup-match-date').value = S.getTodayDateKey();

    updateSetupSegmentedUI();
    openModal('modal-match-setup');
  }

  function updateSetupSegmentedUI() {
    document.querySelectorAll('#modal-match-setup [data-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === setupMode);
    });
    document.querySelectorAll('#modal-match-setup [data-playstyle]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.playstyle === setupPlayStyle);
    });
    $('setup-team-names').classList.toggle('hidden', setupPlayStyle !== 'partnership');
  }

  /* =========================================================
     Interactive Round Recorder Modal
     ========================================================= */
  function openRoundModal(kingdomIdx, contractType) {
    const key = `${kingdomIdx}_${contractType}`;
    const existing = match.rounds[key];
    const info = S.CONTRACTS[contractType];
    if (!info) return;

    const clonedPayload = existing && existing.payload
      ? JSON.parse(JSON.stringify(existing.payload))
      : S.createEmptyPayload(contractType);

    editingRound = {
      kingdomIdx,
      contractType,
      payload: clonedPayload,
      isExisting: !!existing
    };

    $('round-modal-title').textContent = `${info.emblem} ${info.name}`;
    $('round-modal-sub').textContent = `مملكة ${match.players[kingdomIdx]} (${kingdomIdx + 1}/4) — ${S.getModeLabel(match.mode)}`;
    $('btn-delete-round').classList.toggle('hidden', !existing);
    $('btn-save-round').textContent = existing ? 'تحديث وإشعار الجميع' : 'حفظ وإشعار الجميع';

    renderRoundModalBody();
    openModal('modal-round');
  }

  function renderRoundModalBody() {
    if (!editingRound) return;
    const { contractType, payload } = editingRound;
    const prefs = Store.getPrefs();
    const parts = [];

    // KING OF HEARTS
    if (contractType === 'king' || contractType === 'complex') {
      parts.push(`
        <div class="recorder-block">
          <div class="recorder-block-head">
            <span class="recorder-block-title"><span style="color:var(--accent-crimson);">K♥</span> شيخ الكبة (-75)</span>
            <span class="remain-badge ${payload.kingTakenBy !== null ? 'ok' : ''}">${payload.kingTakenBy !== null ? 'تم الاختيار ✓' : 'مطلوب'}</span>
          </div>
          <div class="mini-label">من أكل شيخ الكبة؟</div>
          <div class="chip-row" style="margin-bottom:10px;">
            ${match.players.map((p, i) => `
              <button type="button" class="pick-chip crimson ${payload.kingTakenBy === i ? 'active' : ''}" data-king-taken="${i}">${escapeHtml(p)}</button>
            `).join('')}
          </div>
          <div class="mini-label">التدبيل (اختياري — من كشف شيخ الكبة؟)</div>
          <div class="chip-row" style="grid-template-columns: repeat(5, 1fr);">
            <button type="button" class="pick-chip ${payload.kingDoubledBy === null ? 'active' : ''}" data-king-double="none" style="font-size:0.75rem;">بدون</button>
            ${match.players.map((p, i) => `
              <button type="button" class="pick-chip brass ${payload.kingDoubledBy === i ? 'active' : ''}" data-king-double="${i}" style="font-size:0.75rem;">${escapeHtml(p)}</button>
            `).join('')}
          </div>
        </div>
      `);
    }

    // QUEENS
    if (contractType === 'queens' || contractType === 'complex') {
      const doneQ = payload.queens.filter((q) => q.takenBy !== null).length;
      parts.push(`
        <div class="recorder-block">
          <div class="recorder-block-head">
            <span class="recorder-block-title"><span style="color:var(--accent-crimson);">Q</span> البنات الأربع (كل بنت -25)</span>
            <span class="remain-badge ${doneQ === 4 ? 'ok' : ''}">${doneQ}/4 ${doneQ === 4 ? '✓' : ''}</span>
          </div>
          ${S.QUEENS.map((qInfo, qi) => {
            const qState = payload.queens[qi];
            return `
              <div class="queen-row">
                <div class="queen-card-label ${qInfo.color}">
                  <span class="suit">${qInfo.suit}</span>
                  <small>${qInfo.short}</small>
                </div>
                <div class="queen-controls">
                  <div class="queen-select-line">
                    <div>
                      <span class="mini-label">أكلها</span>
                      <select class="select" data-queen-taken="${qi}" style="padding:7px 9px; font-size:0.84rem;">
                        <option value="">— اختر —</option>
                        ${match.players.map((p, pi) => `<option value="${pi}" ${qState.takenBy === pi ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('')}
                      </select>
                    </div>
                    <div>
                      <span class="mini-label">دبّلها (اختياري)</span>
                      <select class="select" data-queen-double="${qi}" style="padding:7px 9px; font-size:0.84rem;">
                        <option value="">بدون تدبيل</option>
                        ${match.players.map((p, pi) => `<option value="${pi}" ${qState.doubledBy === pi ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('')}
                      </select>
                    </div>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `);
    }

    // DIAMONDS
    if (contractType === 'diamonds' || contractType === 'complex') {
      const totalD = payload.diamonds.reduce((a, b) => a + (Number(b) || 0), 0);
      const remD = 13 - totalD;
      const clsD = remD === 0 ? 'ok' : remD < 0 ? 'error' : '';
      parts.push(`
        <div class="recorder-block">
          <div class="recorder-block-head">
            <span class="recorder-block-title"><span style="color:var(--accent-crimson);">♦</span> الديناري (13 ورقة × -10)</span>
            <span class="remain-badge ${clsD}">${remD === 0 ? '13/13 ✓' : remD > 0 ? `متبقي ${remD}` : `زيادة ${Math.abs(remD)}`}</span>
          </div>
          <div class="stepper-list">
            ${match.players.map((p, i) => `
              <div class="stepper-row">
                <div style="min-width:0;">
                  <span class="stepper-name">${escapeHtml(p)}</span>
                  <span class="stepper-pts num">(${payload.diamonds[i] * -10})</span>
                </div>
                <div class="stepper-controls">
                  <button type="button" class="step-btn" data-step-type="diamonds" data-step-p="${i}" data-step-d="-1">−</button>
                  <span class="step-count">${payload.diamonds[i]}</span>
                  <button type="button" class="step-btn" data-step-type="diamonds" data-step-p="${i}" data-step-d="1">+</button>
                  ${remD > 0 ? `<button type="button" class="step-btn all-btn" data-fill-type="diamonds" data-fill-p="${i}">+${remD}</button>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      `);
    }

    // SLAPS / TRICKS
    if (contractType === 'slaps' || contractType === 'complex') {
      const totalS = payload.slaps.reduce((a, b) => a + (Number(b) || 0), 0);
      const remS = 13 - totalS;
      const clsS = remS === 0 ? 'ok' : remS < 0 ? 'error' : '';
      parts.push(`
        <div class="recorder-block">
          <div class="recorder-block-head">
            <span class="recorder-block-title"><span>♠</span> اللطوش / الأكلات (13 × -15)</span>
            <span class="remain-badge ${clsS}">${remS === 0 ? '13/13 ✓' : remS > 0 ? `متبقي ${remS}` : `زيادة ${Math.abs(remS)}`}</span>
          </div>
          <div class="stepper-list">
            ${match.players.map((p, i) => `
              <div class="stepper-row">
                <div style="min-width:0;">
                  <span class="stepper-name">${escapeHtml(p)}</span>
                  <span class="stepper-pts num">(${payload.slaps[i] * -15})</span>
                </div>
                <div class="stepper-controls">
                  <button type="button" class="step-btn" data-step-type="slaps" data-step-p="${i}" data-step-d="-1">−</button>
                  <span class="step-count">${payload.slaps[i]}</span>
                  <button type="button" class="step-btn" data-step-type="slaps" data-step-p="${i}" data-step-d="1">+</button>
                  ${remS > 0 ? `<button type="button" class="step-btn all-btn" data-fill-type="slaps" data-fill-p="${i}">+${remS}</button>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      `);
    }

    // TRIX RANKING
    if (contractType === 'trix') {
      const order = payload.trixOrder;
      const filledCount = order.filter((x) => x !== null).length;
      parts.push(`
        <div class="recorder-block">
          <div class="recorder-block-head">
            <span class="recorder-block-title">👑 ترتيب الخروج في التركس (+500)</span>
            <span class="remain-badge ${filledCount === 4 ? 'ok' : ''}">${filledCount}/4 ${filledCount === 4 ? '✓' : ''}</span>
          </div>
          <div class="trix-rank-grid">
            ${S.TRIX_RANK_LABELS.map((lbl, rIdx) => `
              <div class="trix-rank-slot">
                <div class="trix-rank-head">
                  <span>${lbl}</span>
                  <span class="pts">+${S.TRIX_POINTS[rIdx]}</span>
                </div>
                <select class="select" data-trix-rank="${rIdx}" style="padding:8px 9px; font-size:0.86rem;">
                  <option value="">— اختر اللاعب —</option>
                  ${match.players.map((p, pIdx) => `<option value="${pIdx}" ${order[rIdx] === pIdx ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('')}
                </select>
              </div>
            `).join('')}
          </div>
        </div>
      `);
    }

    // Live Preview
    const scores = S.calculateRoundScores(contractType, payload, prefs.selfDoubleRule);
    const sum = scores.reduce((a, b) => a + b, 0);
    const valRes = S.validateRound(contractType, payload);

    parts.push(`
      <div class="preview-strip">
        <div class="preview-strip-title">
          <span>معاينة نقاط الجولة</span>
          <span class="num">المجموع: ${S.formatSigned(sum)}</span>
        </div>
        <div class="preview-scores">
          ${match.players.map((p, i) => `
            <div class="preview-cell">
              <div class="preview-cell-name">${escapeHtml(p)}</div>
              <div class="preview-cell-val ${scores[i] > 0 ? 'pos' : scores[i] < 0 ? 'neg' : ''}">${S.formatSigned(scores[i])}</div>
            </div>
          `).join('')}
        </div>
      </div>
      <div id="round-validation-box" class="validation-msg ${valRes.valid ? 'hidden' : ''}">
        ${valRes.errors.map((e) => `• ${escapeHtml(e)}`).join('<br>')}
      </div>
    `);

    $('round-modal-body').innerHTML = parts.join('');
    bindRoundModalDynamicEvents();
  }

  function bindRoundModalDynamicEvents() {
    const body = $('round-modal-body');

    body.querySelectorAll('[data-king-taken]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingRound.payload.kingTakenBy = Number(btn.dataset.kingTaken);
        renderRoundModalBody();
      });
    });

    body.querySelectorAll('[data-king-double]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingRound.payload.kingDoubledBy = btn.dataset.kingDouble === 'none' ? null : Number(btn.dataset.kingDouble);
        renderRoundModalBody();
      });
    });

    body.querySelectorAll('[data-queen-taken]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const qi = Number(sel.dataset.queenTaken);
        editingRound.payload.queens[qi].takenBy = sel.value === '' ? null : Number(sel.value);
        renderRoundModalBody();
      });
    });

    body.querySelectorAll('[data-queen-double]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const qi = Number(sel.dataset.queenDouble);
        editingRound.payload.queens[qi].doubledBy = sel.value === '' ? null : Number(sel.value);
        renderRoundModalBody();
      });
    });

    body.querySelectorAll('[data-step-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.dataset.stepType;
        const p = Number(btn.dataset.stepP);
        const d = Number(btn.dataset.stepD);
        const cur = Number(editingRound.payload[type][p]) || 0;
        const next = Math.max(0, Math.min(13, cur + d));
        editingRound.payload[type][p] = next;
        renderRoundModalBody();
      });
    });

    body.querySelectorAll('[data-fill-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.dataset.fillType;
        const p = Number(btn.dataset.fillP);
        const total = editingRound.payload[type].reduce((a, b) => a + (Number(b) || 0), 0);
        const rem = Math.max(0, 13 - total);
        editingRound.payload[type][p] = (Number(editingRound.payload[type][p]) || 0) + rem;
        renderRoundModalBody();
      });
    });

    body.querySelectorAll('[data-trix-rank]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const rIdx = Number(sel.dataset.trixRank);
        const val = sel.value === '' ? null : Number(sel.value);
        const order = editingRound.payload.trixOrder;
        if (val !== null) {
          // Auto-swap if chosen player already exists in another rank slot
          const prevIdx = order.indexOf(val);
          if (prevIdx !== -1 && prevIdx !== rIdx) {
            order[prevIdx] = order[rIdx];
          }
        }
        order[rIdx] = val;
        // If 3 players are filled, automatically fill the 4th remaining player!
        const filled = order.filter((x) => x !== null);
        if (filled.length === 3) {
          const emptySlot = order.indexOf(null);
          const missingPlayer = [0, 1, 2, 3].find((p) => !filled.includes(p));
          if (emptySlot !== -1 && missingPlayer !== undefined) {
            order[emptySlot] = missingPlayer;
          }
        }
        renderRoundModalBody();
      });
    });
  }

  function saveCurrentEditingRound() {
    if (!editingRound) return;
    const { kingdomIdx, contractType, payload, isExisting } = editingRound;
    const valRes = S.validateRound(contractType, payload);
    if (!valRes.valid) {
      const box = $('round-validation-box');
      if (box) {
        box.classList.remove('hidden');
        box.innerHTML = valRes.errors.map((e) => `• ${escapeHtml(e)}`).join('<br>');
      }
      showToast('تحقق من البيانات', valRes.errors[0], '⚠️');
      return;
    }

    const prefs = Store.getPrefs();
    const scores = S.calculateRoundScores(contractType, payload, prefs.selfDoubleRule);
    const key = `${kingdomIdx}_${contractType}`;
    const info = S.CONTRACTS[contractType];
    const recorder = Sync.getDeviceLabel();

    match.rounds[key] = {
      kingdomIdx,
      contractType,
      payload,
      scores,
      ts: Date.now(),
      recordedBy: recorder
    };
    match.lastRoundKey = key;

    // Auto-advance active kingdom if current kingdom is now complete
    const contracts = S.getContractsForMode(match.mode);
    const allDoneInKingdom = contracts.every((c) => !!match.rounds[`${kingdomIdx}_${c}`]);
    if (allDoneInKingdom) {
      for (let step = 1; step <= 4; step++) {
        const nextK = (kingdomIdx + step) % 4;
        const hasPending = contracts.some((c) => !match.rounds[`${nextK}_${c}`]);
        if (hasPending) {
          match.activeKingdom = nextK;
          break;
        }
      }
    }

    const totals = S.getMatchTotals(match);
    Sync.pushState(match, { roundKey: key, roundData: match.rounds[key] });

    const scoreSummary = match.players.map((p, i) => `${p}: ${S.formatSigned(scores[i])}`).join(' | ');
    const actionWord = isExisting ? 'تم تعديل' : 'تم تسجيل';
    Sync.pushEvent(
      `${actionWord} ${info.name} — مملكة ${match.players[kingdomIdx]}`,
      scoreSummary,
      'round'
    );

    if (totals.isComplete) {
      Store.upsertHistoryEntry(match);
      history = Store.getHistory();
      Sync.pushEvent(
        `🏆 انتهت المباراة! الفائز: ${totals.winnerName}`,
        `النتيجة النهائية بتاريخ ${match.dateKey} (${S.formatSigned(totals.winnerScore)} نقطة) — تم الحفظ في الأرشيف`,
        'finish'
      );
    }

    closeModal('modal-round');
    editingRound = null;
    renderAll();
  }

  function deleteCurrentEditingRound() {
    if (!editingRound) return;
    const { kingdomIdx, contractType } = editingRound;
    const key = `${kingdomIdx}_${contractType}`;
    const info = S.CONTRACTS[contractType];
    delete match.rounds[key];
    if (match.lastRoundKey === key) match.lastRoundKey = null;
    Sync.pushState(match, { deleteKey: key });
    Sync.pushEvent(`تم حذف جولة ${info.name}`, `مملكة ${match.players[kingdomIdx]}`, 'info');
    closeModal('modal-round');
    editingRound = null;
    renderAll();
  }

  /* =========================================================
     Helpers (Copy, Share, Save Archive)
     ========================================================= */
  async function copyText(text, successTitle = 'تم النسخ!') {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successTitle, 'يمكنك لصق النص الآن في واتساب أو أي تطبيق', '📋');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(successTitle, 'يمكنك لصق النص الآن', '📋');
    }
  }

  function saveMatchToArchive() {
    Store.upsertHistoryEntry(match);
    history = Store.getHistory();
    renderHistory();
    showToast('تم الحفظ في الأرشيف ✓', `محفوظة بتاريخ ${S.formatArabicDate(match.dateKey)}`, '💾');
  }

  function switchView(viewName) {
    activeView = viewName;
    document.querySelectorAll('.view-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `view-${viewName}`);
    });
    document.querySelectorAll('[data-view]').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === viewName);
    });
    if (viewName === 'sheet') renderSheet();
    if (viewName === 'history') renderHistory();
    if (viewName === 'settings') {
      renderQRCode();
      updateNotifPermissionUI();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openQuickRecord() {
    const contracts = S.getContractsForMode(match.mode);
    const k = match.activeKingdom;
    const nextC = contracts.find((c) => !match.rounds[`${k}_${c}`]) || contracts[0];
    openRoundModal(k, nextC);
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* =========================================================
     Event Binding
     ========================================================= */
  function bindEvents() {
    // Navigation buttons
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Close modal buttons & backdrop click
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) bd.classList.remove('open');
      });
    });

    // Header actions
    $('header-room-btn').addEventListener('click', () => switchView('settings'));
    $('btn-toggle-theme').addEventListener('click', () => {
      const prefs = Store.getPrefs();
      prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
      Store.savePrefs(prefs);
      applyTheme(prefs.theme);
    });
    $('btn-open-notifications').addEventListener('click', () => {
      unreadNotifs = 0;
      updateNotifBadge();
      renderNotifFeed();
      openModal('modal-notifications');
    });
    $('btn-clear-notif-feed').addEventListener('click', () => {
      notifFeed = [];
      Store.saveNotifFeed(notifFeed);
      renderNotifFeed();
    });

    // Live match controls
    $('btn-quick-record').addEventListener('click', openQuickRecord);
    $('btn-new-match').addEventListener('click', () => openSetupModal(false));
    $('btn-edit-players').addEventListener('click', () => openSetupModal(true));
    $('btn-save-archive').addEventListener('click', saveMatchToArchive);
    $('btn-save-archive-quick').addEventListener('click', saveMatchToArchive);
    $('btn-sheet-save-archive').addEventListener('click', saveMatchToArchive);
    $('btn-copy-summary').addEventListener('click', () => copyText(S.buildShareText(match), 'تم نسخ ملخص النتيجة'));
    $('btn-share-current').addEventListener('click', () => copyText(S.buildShareText(match), 'تم نسخ النتيجة للمشاركة'));
    $('btn-sheet-share').addEventListener('click', () => {
      const text = encodeURIComponent(S.buildShareText(match));
      window.open(`https://wa.me/?text=${text}`, '_blank', 'noopener');
    });

    // Delegated clicks on Kingdom tabs & Contracts & Round edit buttons
    $('kingdom-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-kingdom]');
      if (!tab) return;
      match.activeKingdom = Number(tab.dataset.kingdom);
      Sync.pushState(match);
      renderLive();
    });

    $('contracts-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-contract]');
      if (!btn) return;
      openRoundModal(match.activeKingdom, btn.dataset.contract);
    });

    document.addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-round-k]');
      if (editBtn) {
        openRoundModal(Number(editBtn.dataset.editRoundK), editBtn.dataset.editRoundC);
      }
    });

    // Match Setup Modal
    document.querySelectorAll('#modal-match-setup [data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setupMode = btn.dataset.mode;
        updateSetupSegmentedUI();
      });
    });
    document.querySelectorAll('#modal-match-setup [data-playstyle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setupPlayStyle = btn.dataset.playstyle;
        updateSetupSegmentedUI();
      });
    });

    $('btn-confirm-setup').addEventListener('click', () => {
      const players = [0, 1, 2, 3].map((i) => $(`player-name-${i}`).value.trim() || `لاعب ${i + 1}`);
      const teamNames = [
        $('team-name-0').value.trim() || 'الفريق أ',
        $('team-name-1').value.trim() || 'الفريق ب'
      ];

      if (setupIsEditPlayersOnly) {
        match.players = players;
        match.teamNames = teamNames;
        Sync.pushState(match);
        Sync.pushEvent('تم تحديث أسماء اللاعبين', players.join(' • '), 'info');
      } else {
        // Save previous match if it had any recorded rounds
        if (Object.keys(match.rounds || {}).length > 0) {
          Store.upsertHistoryEntry(match);
          history = Store.getHistory();
        }
        match = S.createNewMatch({
          mode: setupMode,
          playStyle: setupPlayStyle,
          players,
          teamNames,
          dateKey: $('setup-match-date').value || S.getTodayDateKey()
        });
        Sync.pushState(match);
        Sync.pushEvent(
          `بدأت مباراة جديدة — ${S.getModeLabel(match.mode)}`,
          `${S.getPlayStyleLabel(match.playStyle)} • ${players.join(' • ')}`,
          'info'
        );
      }

      closeModal('modal-match-setup');
      renderAll();
    });

    // Round Modal save & delete
    $('btn-save-round').addEventListener('click', saveCurrentEditingRound);
    $('btn-delete-round').addEventListener('click', deleteCurrentEditingRound);

    // History filters & actions
    $('history-search').addEventListener('input', renderHistory);
    $('history-date-filter').addEventListener('change', renderHistory);
    $('btn-filter-today').addEventListener('click', () => {
      $('history-date-filter').value = S.getTodayDateKey();
      renderHistory();
    });
    $('btn-clear-filters').addEventListener('click', () => {
      $('history-search').value = '';
      $('history-date-filter').value = '';
      renderHistory();
    });

    $('history-list').addEventListener('click', (e) => {
      const viewBtn = e.target.closest('[data-view-history]');
      const shareBtn = e.target.closest('[data-share-history]');
      const loadBtn = e.target.closest('[data-load-history]');
      const delBtn = e.target.closest('[data-delete-history]');

      if (viewBtn) {
        const m = history.find((x) => x.id === viewBtn.dataset.viewHistory);
        if (!m) return;
        activeHistoryDetailMatch = m;
        const t = S.getMatchTotals(m);
        $('history-detail-title').textContent = `${S.getModeLabel(m.mode)} — ${m.dateKey}`;
        $('history-detail-body').innerHTML = `
          <div style="margin-bottom:12px;">
            <div style="font-weight:800; font-size:0.96rem;">🏆 الفائز: ${escapeHtml(t.winnerName)} (${S.formatSigned(t.winnerScore)})</div>
            <div class="section-subtitle">${S.formatArabicDate(m.dateKey)} • ${S.getPlayStyleLabel(m.playStyle)}</div>
          </div>
          <div class="table-scroll">
            <table class="sheet-table" style="min-width:420px;">
              <thead>
                <tr>
                  <th class="label-col">المملكة / الطلبة</th>
                  ${m.players.map((p) => `<th>${escapeHtml(p)}</th>`).join('')}
                </tr>
              </thead>
              <tbody>
                ${Object.values(m.rounds || {}).sort((a, b) => a.kingdomIdx - b.kingdomIdx).map((r) => {
                  const info = S.CONTRACTS[r.contractType] || { name: r.contractType, emblem: '' };
                  return `<tr>
                    <td class="label-col">${info.emblem} ${info.name} (${escapeHtml(m.players[r.kingdomIdx] || '')})</td>
                    ${r.scores.map((v) => `<td class="num ${v > 0 ? 'pos' : v < 0 ? 'neg' : 'zero'}">${S.formatSigned(v)}</td>`).join('')}
                  </tr>`;
                }).join('')}
              </tbody>
              <tfoot>
                <tr class="total-row">
                  <td class="label-col">المجموع</td>
                  ${t.playerTotals.map((v) => `<td class="num ${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${S.formatSigned(v)}</td>`).join('')}
                </tr>
              </tfoot>
            </table>
          </div>
        `;
        openModal('modal-history-detail');
      } else if (shareBtn) {
        const m = history.find((x) => x.id === shareBtn.dataset.shareHistory);
        if (m) copyText(S.buildShareText(m), 'تم نسخ ملخص المباراة');
      } else if (loadBtn) {
        const m = history.find((x) => x.id === loadBtn.dataset.loadHistory);
        if (m) {
          match = S.normalizeMatch(m);
          Sync.pushState(match);
          renderAll();
          switchView('live');
          showToast('تم تحميل المباراة', 'يمكنك متابعة التسجيل أو التعديل الآن', '📂');
        }
      } else if (delBtn) {
        if (confirm('هل تريد حذف هذه المباراة من الأرشيف؟')) {
          Store.deleteHistoryEntry(delBtn.dataset.deleteHistory);
          renderHistory();
        }
      }
    });

    $('btn-history-detail-share').addEventListener('click', () => {
      if (activeHistoryDetailMatch) {
        copyText(S.buildShareText(activeHistoryDetailMatch), 'تم نسخ ملخص النتيجة');
      }
    });

    $('btn-export-csv').addEventListener('click', () => {
      const csv = Store.exportHistoryCSV(Store.getHistory());
      downloadFile(`diwan-trix-${S.getTodayDateKey()}.csv`, csv, 'text/csv;charset=utf-8');
    });
    $('btn-export-json').addEventListener('click', () => {
      const json = JSON.stringify(Store.getHistory(), null, 2);
      downloadFile(`diwan-trix-backup-${S.getTodayDateKey()}.json`, json, 'application/json');
    });
    $('import-json-input').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!Array.isArray(parsed)) throw new Error('تنسيق غير صحيح');
          const merged = [...parsed, ...Store.getHistory()];
          const unique = [];
          const seen = new Set();
          merged.forEach((item) => {
            if (item && item.id && !seen.has(item.id)) {
              seen.add(item.id);
              unique.push(item);
            }
          });
          Store.saveHistory(unique);
          renderHistory();
          showToast('تم الاستيراد بنجاح ✓', `إجمالي المباريات في الأرشيف: ${unique.length}`, '📥');
        } catch {
          showToast('تعذر الاستيراد', 'تأكد من اختيار ملف نسخة احتياطية JSON صحيح', '⚠️');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Settings & Room & Sync
    $('btn-copy-invite-link').addEventListener('click', () => {
      const hasCfg = !!Store.getSavedFirebaseConfig();
      copyText(Sync.getInviteUrl(roomCode, hasCfg), 'تم نسخ رابط الغرفة');
    });
    $('btn-copy-invite-with-cfg').addEventListener('click', () => {
      const cfg = Store.getSavedFirebaseConfig();
      if (!cfg) {
        showToast('أضف إعدادات Firebase أولاً', 'احفظ إعدادات Firebase بالأسفل ثم انسخ الرابط الشامل', '⚠️');
        return;
      }
      copyText(Sync.getInviteUrl(roomCode, true), 'تم نسخ الرابط الشامل لإعداد Firebase');
    });
    $('btn-create-new-room').addEventListener('click', () => {
      roomCode = S.generateRoomCode();
      Store.saveRoomCode(roomCode);
      connectRoom();
      Sync.pushState(match);
      showToast('تم إنشاء غرفة جديدة', `الكود: ${roomCode}`, '🔗');
    });
    $('btn-join-room').addEventListener('click', () => {
      const raw = $('join-room-input').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (raw.length < 4) {
        showToast('كود غير صحيح', 'أدخل كود غرفة مكون من 4 إلى 12 حرفاً أو رقماً', '⚠️');
        return;
      }
      roomCode = raw;
      Store.saveRoomCode(roomCode);
      $('join-room-input').value = '';
      connectRoom();
      showToast('تم الانضمام للغرفة', `كود الغرفة: ${roomCode}`, '✅');
    });

    $('btn-save-device-name').addEventListener('click', () => {
      Store.saveDeviceName($('device-name-input').value);
      Sync.registerPresence();
      showToast('تم حفظ الاسم', `سيظهر اسمك (${Sync.getDeviceLabel()}) في الإشعارات`, '👤');
    });

    $('btn-request-notif').addEventListener('click', async () => {
      if (!('Notification' in window)) return;
      try {
        await Notification.requestPermission();
        updateNotifPermissionUI();
        if (Notification.permission === 'granted') {
          Sync.showBrowserNotification('ديوان التركس', 'تم تفعيل الإشعارات المجانية بنجاح ✓');
        }
      } catch {}
    });

    $('btn-test-notif').addEventListener('click', () => {
      Sync.pushEvent(
        'تجربة إشعار — ديوان التركس',
        `أحمد: +200 | محمد: +150 | علي: +100 | سالم: +50`,
        'round'
      );
    });

    $('toggle-sound').addEventListener('change', (e) => {
      const prefs = Store.getPrefs();
      prefs.sound = e.target.checked;
      Store.savePrefs(prefs);
    });

    $('toggle-dark-mode').addEventListener('change', (e) => {
      const prefs = Store.getPrefs();
      prefs.theme = e.target.checked ? 'dark' : 'light';
      Store.savePrefs(prefs);
      applyTheme(prefs.theme);
    });

    $('select-self-double').addEventListener('change', (e) => {
      const prefs = Store.getPrefs();
      prefs.selfDoubleRule = e.target.value;
      Store.savePrefs(prefs);
    });

    $('btn-save-ntfy').addEventListener('click', () => {
      const topic = $('ntfy-topic-input').value.trim();
      if (topic && !/^[a-zA-Z0-9_-]{4,64}$/.test(topic)) {
        showToast('اسم القناة غير صالح', 'استخدم أحرف إنجليزية وأرقام فقط (4 أحرف على الأقل)', '⚠️');
        return;
      }
      const prefs = Store.getPrefs();
      prefs.ntfyTopic = topic;
      Store.savePrefs(prefs);
      showToast(topic ? 'تم حفظ قناة الإشعارات المجانية' : 'تم تعطيل قناة ntfy', topic ? `القناة: ${topic}` : '', '🔔');
    });

    $('btn-save-firebase').addEventListener('click', () => {
      let raw = $('firebase-config-json').value.trim();
      if (!raw) {
        showToast('الحقل فارغ', 'الصق إعدادات firebaseConfig من لوحة تحكم Firebase', '⚠️');
        return;
      }
      try {
        // Also allow pasting JS object syntax like { apiKey: "...", ... }
        let jsonStr = raw
          .replace(/^(?:const|let|var)\s+\w+\s*=\s*/, '')
          .replace(/;+\s*$/, '');
        let cfg = null;
        try {
          cfg = JSON.parse(jsonStr);
        } catch {
          const normalized = jsonStr
            .replace(/([{,]\s*)([a-zA-Z0-9_]+)\s*:/g, '$1"$2":')
            .replace(/'/g, '"')
            .replace(/,\s*}/g, '}');
          cfg = JSON.parse(normalized);
        }
        if (!cfg || !cfg.databaseURL) {
          throw new Error('يجب أن يحتوي الإعداد على databaseURL');
        }
        Store.saveFirebaseConfig(cfg);
        $('firebase-config-json').value = JSON.stringify(cfg, null, 2);
        connectRoom();
        Sync.pushState(match);
        showToast('تم حفظ إعدادات Firebase ✓', 'جارٍ المزامنة السحابية المجانية...', '☁️');
      } catch (err) {
        showToast('خطأ في قراءة الإعدادات', err.message || 'تأكد من نسخ الكائن بالكامل', '⚠️');
      }
    });

    $('btn-reset-firebase').addEventListener('click', () => {
      Store.saveFirebaseConfig(null);
      $('firebase-config-json').value = '';
      connectRoom();
      showToast('تم التحويل للمزامنة التلقائية المجانية', 'المزامنة عبر الإنترنت نشطة بدون أي إعداد', '✅');
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
