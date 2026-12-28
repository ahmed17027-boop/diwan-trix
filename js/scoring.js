/**
 * ديوان التركس — محرك الحسابات والقوانين (تركس كمبلكس + تركس بالطلبة)
 * يدعم: فردي (4 لاعبين) | شراكة (فريقين) | تدبيل شيخ الكبة والبنات
 */
window.TrixScoring = (function () {
  const QUEENS = [
    { id: 'H', label: 'بنت الكبة', short: 'Q♥', suit: '♥', color: 'red' },
    { id: 'D', label: 'بنت الديناري', short: 'Q♦', suit: '♦', color: 'red' },
    { id: 'S', label: 'بنت البستوني', short: 'Q♠', suit: '♠', color: 'dark' },
    { id: 'C', label: 'بنت السباتي', short: 'Q♣', suit: '♣', color: 'dark' }
  ];

  const TRIX_POINTS = [200, 150, 100, 50];
  const TRIX_RANK_LABELS = ['الأول', 'الثاني', 'الثالث', 'الرابع'];

  const CONTRACTS = {
    complex: {
      id: 'complex',
      name: 'كمبلكس',
      subtitle: 'شيخ -75 • بنات -100 • ديناري -130 • لطوش -195',
      expectedSum: -500,
      emblem: '♣',
      emblemClass: 'green'
    },
    trix: {
      id: 'trix',
      name: 'تركس',
      subtitle: '+200 • +150 • +100 • +50',
      expectedSum: 500,
      emblem: '👑',
      emblemClass: 'gold'
    },
    king: {
      id: 'king',
      name: 'شيخ الكبة',
      subtitle: '-75 (مع خيار التدبيل)',
      expectedSum: -75,
      emblem: 'K♥',
      emblemClass: 'red'
    },
    queens: {
      id: 'queens',
      name: 'بنات',
      subtitle: '4 بنات × -25 (مع خيار التدبيل)',
      expectedSum: -100,
      emblem: 'Q',
      emblemClass: 'red'
    },
    diamonds: {
      id: 'diamonds',
      name: 'ديناري',
      subtitle: '13 ورقة × -10 = -130',
      expectedSum: -130,
      emblem: '♦',
      emblemClass: 'red'
    },
    slaps: {
      id: 'slaps',
      name: 'لطوش / أكلات',
      subtitle: '13 أكلة × -15 = -195',
      expectedSum: -195,
      emblem: '♠',
      emblemClass: 'dark'
    }
  };

  function getContractsForMode(mode) {
    return mode === 'classic'
      ? ['king', 'queens', 'diamonds', 'slaps', 'trix']
      : ['complex', 'trix'];
  }

  function getModeLabel(mode) {
    return mode === 'classic' ? 'تركس بالطلبة' : 'تركس كمبلكس';
  }

  function getPlayStyleLabel(playStyle) {
    return playStyle === 'partnership' ? 'شراكة (فريقين)' : 'فردي (4 لاعبين)';
  }

  function getTodayDateKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatArabicDate(dateKey) {
    if (!dateKey) return '';
    try {
      const [y, m, d] = dateKey.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      return dt.toLocaleDateString('ar-LY', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      });
    } catch {
      return dateKey;
    }
  }

  function formatTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleTimeString('ar-LY', {
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return '';
    }
  }

  function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  function createEmptyPayload(contractType) {
    if (contractType === 'king') {
      return { kingTakenBy: 0, kingDoubledBy: null };
    }
    if (contractType === 'queens') {
      return {
        queens: QUEENS.map((q) => ({ suit: q.id, takenBy: null, doubledBy: null }))
      };
    }
    if (contractType === 'diamonds') {
      return { diamonds: [0, 0, 0, 0] };
    }
    if (contractType === 'slaps') {
      return { slaps: [0, 0, 0, 0] };
    }
    if (contractType === 'trix') {
      return { trixOrder: [null, null, null, null] };
    }
    // complex
    return {
      kingTakenBy: null,
      kingDoubledBy: null,
      queens: QUEENS.map((q) => ({ suit: q.id, takenBy: null, doubledBy: null })),
      diamonds: [0, 0, 0, 0],
      slaps: [0, 0, 0, 0]
    };
  }

  function applyCardPenalty(scores, basePenalty, takenBy, doubledBy, selfDoubleRule) {
    if (takenBy === null || takenBy === undefined) return;
    if (doubledBy !== null && doubledBy !== undefined) {
      if (doubledBy === takenBy && selfDoubleRule === 'harsh') {
        scores[takenBy] += basePenalty * 2;
      } else {
        scores[takenBy] += basePenalty * 2;
        scores[doubledBy] += Math.abs(basePenalty);
      }
    } else {
      scores[takenBy] += basePenalty;
    }
  }

  function calculateRoundScores(contractType, payload, selfDoubleRule = 'standard') {
    const scores = [0, 0, 0, 0];
    if (!payload) return scores;

    if (contractType === 'king' || contractType === 'complex') {
      applyCardPenalty(scores, -75, payload.kingTakenBy, payload.kingDoubledBy, selfDoubleRule);
    }

    if (contractType === 'queens' || contractType === 'complex') {
      const qList = Array.isArray(payload.queens) ? payload.queens : [];
      qList.forEach((q) => {
        applyCardPenalty(scores, -25, q.takenBy, q.doubledBy, selfDoubleRule);
      });
    }

    if (contractType === 'diamonds' || contractType === 'complex') {
      const dims = Array.isArray(payload.diamonds) ? payload.diamonds : [0, 0, 0, 0];
      dims.forEach((count, i) => {
        scores[i] += (Number(count) || 0) * -10;
      });
    }

    if (contractType === 'slaps' || contractType === 'complex') {
      const slps = Array.isArray(payload.slaps) ? payload.slaps : [0, 0, 0, 0];
      slps.forEach((count, i) => {
        scores[i] += (Number(count) || 0) * -15;
      });
    }

    if (contractType === 'trix') {
      const order = Array.isArray(payload.trixOrder) ? payload.trixOrder : [];
      order.forEach((playerIdx, rankIdx) => {
        if (playerIdx !== null && playerIdx !== undefined && playerIdx >= 0 && playerIdx <= 3) {
          scores[playerIdx] += TRIX_POINTS[rankIdx] || 0;
        }
      });
    }

    return scores;
  }

  function validateRound(contractType, payload) {
    const errors = [];
    if (!payload) return { valid: false, errors: ['بيانات الجولة غير مكتملة'] };

    if (contractType === 'king' || contractType === 'complex') {
      if (payload.kingTakenBy === null || payload.kingTakenBy === undefined) {
        errors.push('اختر اللاعب الذي أكل شيخ الكبة (K♥).');
      }
    }

    if (contractType === 'queens' || contractType === 'complex') {
      const qList = Array.isArray(payload.queens) ? payload.queens : [];
      const missingQ = qList.filter((q) => q.takenBy === null || q.takenBy === undefined).length;
      if (missingQ > 0) {
        errors.push(`حدد من أكل البنات الأربع (متبقي ${missingQ}).`);
      }
    }

    if (contractType === 'diamonds' || contractType === 'complex') {
      const dims = Array.isArray(payload.diamonds) ? payload.diamonds : [0, 0, 0, 0];
      const totalD = dims.reduce((a, b) => a + (Number(b) || 0), 0);
      if (totalD !== 13) {
        errors.push(`مجموع أوراق الديناري يجب أن يكون 13 (الحالي: ${totalD}).`);
      }
    }

    if (contractType === 'slaps' || contractType === 'complex') {
      const slps = Array.isArray(payload.slaps) ? payload.slaps : [0, 0, 0, 0];
      const totalS = slps.reduce((a, b) => a + (Number(b) || 0), 0);
      if (totalS !== 13) {
        errors.push(`مجموع اللطوش / الأكلات يجب أن يكون 13 (الحالي: ${totalS}).`);
      }
    }

    if (contractType === 'trix') {
      const order = Array.isArray(payload.trixOrder) ? payload.trixOrder : [];
      if (order.length !== 4 || order.some((x) => x === null || x === undefined)) {
        errors.push('حدد ترتيب اللاعبين الأربعة في طلبة التركس.');
      } else if (new Set(order).size !== 4) {
        errors.push('لا يمكن تكرار نفس اللاعب في أكثر من مركز في التركس.');
      }
    }

    return { valid: errors.length === 0, errors };
  }

  function createNewMatch(options = {}) {
    const mode = options.mode === 'classic' ? 'classic' : 'complex';
    const playStyle = options.playStyle === 'partnership' ? 'partnership' : 'individual';
    const players = (options.players || ['أحمد', 'محمد', 'علي', 'سالم']).map((n, i) =>
      String(n || '').trim() || `لاعب ${i + 1}`
    );
    const teamNames = [
      String(options.teamNames?.[0] || '').trim() || 'الفريق أ',
      String(options.teamNames?.[1] || '').trim() || 'الفريق ب'
    ];
    const dateKey = options.dateKey || getTodayDateKey();
    const now = Date.now();

    return {
      id: `M-${now}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      mode,
      playStyle,
      players,
      teamNames,
      dateKey,
      createdAt: now,
      updatedAt: now,
      activeKingdom: 0,
      rounds: {}, // key: `${kingdomIdx}_${contractType}` => { kingdomIdx, contractType, payload, scores, ts, recordedBy }
      lastRoundKey: null,
      archived: false
    };
  }

  function normalizeMatch(match) {
    if (!match || typeof match !== 'object') return createNewMatch();
    const m = {
      ...match,
      mode: match.mode === 'classic' ? 'classic' : 'complex',
      playStyle: match.playStyle === 'partnership' ? 'partnership' : 'individual',
      players: Array.isArray(match.players) && match.players.length === 4
        ? match.players
        : ['أحمد', 'محمد', 'علي', 'سالم'],
      teamNames: Array.isArray(match.teamNames) && match.teamNames.length === 2
        ? match.teamNames
        : ['الفريق أ', 'الفريق ب'],
      dateKey: match.dateKey || getTodayDateKey(),
      activeKingdom: Number.isInteger(match.activeKingdom) ? Math.min(3, Math.max(0, match.activeKingdom)) : 0,
      rounds: match.rounds && typeof match.rounds === 'object' ? match.rounds : {},
      lastRoundKey: match.lastRoundKey || null
    };
    return m;
  }

  function getMatchTotals(match) {
    const playerTotals = [0, 0, 0, 0];
    const kingdomTotals = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0]
    ];
    const lastDelta = [0, 0, 0, 0];
    const roundsObj = match?.rounds || {};
    const validContracts = getContractsForMode(match.mode);

    let completedCount = 0;
    const totalExpected = validContracts.length * 4;

    Object.entries(roundsObj).forEach(([key, round]) => {
      if (!round || !Array.isArray(round.scores)) return;
      if (!validContracts.includes(round.contractType)) return;
      completedCount++;
      const kIdx = Number(round.kingdomIdx) || 0;
      round.scores.forEach((val, pIdx) => {
        const num = Number(val) || 0;
        playerTotals[pIdx] += num;
        if (kingdomTotals[kIdx]) kingdomTotals[kIdx][pIdx] += num;
      });
      if (key === match.lastRoundKey) {
        round.scores.forEach((val, pIdx) => {
          lastDelta[pIdx] = Number(val) || 0;
        });
      }
    });

    const teamTotals = [
      playerTotals[0] + playerTotals[2],
      playerTotals[1] + playerTotals[3]
    ];
    const teamLastDelta = [
      lastDelta[0] + lastDelta[2],
      lastDelta[1] + lastDelta[3]
    ];

    const isComplete = completedCount >= totalExpected;

    // Ranking (highest score wins!)
    const playerRanks = [0, 1, 2, 3].sort((a, b) => playerTotals[b] - playerTotals[a]);
    const teamRanks = [0, 1].sort((a, b) => teamTotals[b] - teamTotals[a]);

    const winnerName = match.playStyle === 'partnership'
      ? (teamTotals[0] === teamTotals[1]
          ? 'تعادل!'
          : `${match.teamNames[teamRanks[0]]} (${match.players[teamRanks[0]]} + ${match.players[teamRanks[0] + 2]})`)
      : (playerTotals[playerRanks[0]] === playerTotals[playerRanks[1]]
          ? `تعادل بين المتصدرين`
          : match.players[playerRanks[0]]);

    const winnerScore = match.playStyle === 'partnership'
      ? teamTotals[teamRanks[0]]
      : playerTotals[playerRanks[0]];

    return {
      playerTotals,
      kingdomTotals,
      teamTotals,
      lastDelta,
      teamLastDelta,
      completedCount,
      totalExpected,
      isComplete,
      playerRanks,
      teamRanks,
      winnerName,
      winnerScore
    };
  }

  function formatSigned(val) {
    const n = Number(val) || 0;
    if (n > 0) return `+${n}`;
    return String(n);
  }

  function buildShareText(match) {
    const totals = getMatchTotals(match);
    const lines = [
      `🃏 *ديوان التركس — ${getModeLabel(match.mode)} (${getPlayStyleLabel(match.playStyle)})*`,
      `📅 التاريخ: ${formatArabicDate(match.dateKey)} (${match.dateKey})`,
      `📊 التقدم: ${totals.completedCount} / ${totals.totalExpected} جولة`,
      ``
    ];

    if (match.playStyle === 'partnership') {
      lines.push(`🏆 *ترتيب الفرق:*`);
      totals.teamRanks.forEach((tIdx, pos) => {
        const medal = pos === 0 ? '🥇' : '🥈';
        const members = `${match.players[tIdx]} + ${match.players[tIdx + 2]}`;
        lines.push(`${medal} ${match.teamNames[tIdx]} (${members}): ${formatSigned(totals.teamTotals[tIdx])}`);
      });
      lines.push(``);
      lines.push(`👤 *نقاط اللاعبين:*`);
      totals.playerRanks.forEach((pIdx) => {
        lines.push(`• ${match.players[pIdx]}: ${formatSigned(totals.playerTotals[pIdx])}`);
      });
    } else {
      lines.push(`🏆 *ترتيب اللاعبين:*`);
      totals.playerRanks.forEach((pIdx, pos) => {
        const medals = ['🥇', '🥈', '🥉', '4️⃣'];
        lines.push(`${medals[pos]} ${match.players[pIdx]}: ${formatSigned(totals.playerTotals[pIdx])}`);
      });
    }

    if (totals.isComplete) {
      lines.push(``);
      lines.push(`🎉 *الفائز:* ${totals.winnerName} (${formatSigned(totals.winnerScore)})`);
    }

    return lines.join('\n');
  }

  return {
    QUEENS,
    TRIX_POINTS,
    TRIX_RANK_LABELS,
    CONTRACTS,
    getContractsForMode,
    getModeLabel,
    getPlayStyleLabel,
    getTodayDateKey,
    formatArabicDate,
    formatTime,
    generateRoomCode,
    createEmptyPayload,
    calculateRoundScores,
    validateRound,
    createNewMatch,
    normalizeMatch,
    getMatchTotals,
    formatSigned,
    buildShareText
  };
})();
