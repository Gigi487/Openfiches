// Stato di esecuzione della sessione (bottone, orologio del torneo).

export function getRuntime(json) {
  return json && typeof json === 'object' ? json : {};
}

const dur = (l) => l.minutes * 60_000;

/** Calcola il livello corrente in base al tempo trascorso (senza effetti collaterali). */
export function normalizeClock(clock, levels, now) {
  if (!levels.length) return clock;
  let idx = Math.min(clock.levelIndex, levels.length - 1);
  let elapsed =
    clock.levelElapsedMs + (clock.runningSince ? now.getTime() - new Date(clock.runningSince).getTime() : 0);
  while (elapsed >= dur(levels[idx]) && idx < levels.length - 1) {
    elapsed -= dur(levels[idx]);
    idx += 1;
  }
  return {
    levelIndex: idx,
    levelElapsedMs: elapsed,
    runningSince: clock.runningSince ? now.toISOString() : null,
    finished: clock.finished,
  };
}

export function clockInfo(clock, levels, now) {
  const c = normalizeClock(clock, levels, now);
  const level = levels[c.levelIndex];
  const remainingMs = level ? Math.max(0, dur(level) - c.levelElapsedMs) : 0;
  const isLast = c.levelIndex >= levels.length - 1;
  return {
    clock: c,
    level,
    nextLevel: levels[c.levelIndex + 1] ?? null,
    remainingMs: isLast ? Math.max(remainingMs, 0) : remainingMs,
    levelEndsAt: c.runningSince && !isLast ? new Date(now.getTime() + remainingMs).toISOString() : null,
  };
}

export function startClock(clock, now) {
  const c = clock ?? { levelIndex: 0, levelElapsedMs: 0, runningSince: null };
  return { ...c, runningSince: now.toISOString() };
}

export function stopClock(clock, levels, now) {
  if (!clock) return clock;
  const c = normalizeClock(clock, levels, now);
  return { ...c, runningSince: null };
}

/** Bui correnti: livello del torneo o configurazione del cash game. */
export function currentBlinds(config, runtime, now) {
  if (config.mode === 'TOURNAMENT' && runtime.clock) {
    const info = clockInfo(runtime.clock, config.blindLevels, now);
    return {
      smallBlind: info.level.smallBlind,
      bigBlind: info.level.bigBlind,
      ante: info.level.ante,
      isBreak: !!info.level.isBreak,
      levelIndex: info.clock.levelIndex,
    };
  }
  return {
    smallBlind: config.smallBlind,
    bigBlind: config.bigBlind,
    ante: config.ante,
    isBreak: false,
    levelIndex: 0,
  };
}
