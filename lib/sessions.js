'use strict';
// Every Claude Code CLI registers itself in <config dir>/sessions/<pid>.json (pid, cwd, startedAt,
// entrypoint). That folder belongs to one account (it is never linked), so a live entry there tells
// which account a running Claude Code panel really uses.
const fs = require('fs');
const path = require('path');
const { isInside } = require('./paths');

/** @param {number} pid */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
  }
}

// Every readable entry of the registry.
/** @param {string} configDir @returns {any[]} */
function readSessions(configDir) {
  const dir = path.join(configDir, 'sessions');
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (s && Number.isInteger(s.pid) && typeof s.startedAt === 'number') out.push(s);
    } catch {
      /* being written, or not an entry */
    }
  }
  return out;
}

/**
 * Pids of the live Claude Code panel (VS Code) sessions registered in a config folder.
 * @param {string} configDir
 * @param {{ folders?: string[], since?: number, alive?: (pid: number) => boolean }} [opts]
 *   folders: only sessions whose cwd is inside one of them (all when empty);
 *   since: only sessions started at or after this time (ms).
 * @returns {number[]}
 */
function panelSessions(configDir, { folders = [], since = 0, alive = isAlive } = {}) {
  const pids = [];
  for (const s of readSessions(configDir)) {
    if (s.entrypoint !== 'claude-vscode' || s.startedAt < since) continue;
    if (folders.length && (typeof s.cwd !== 'string' || !folders.some((f) => isInside(s.cwd, f)))) continue;
    if (alive(s.pid)) pids.push(s.pid);
  }
  return pids;
}

/**
 * When the running claude process that has this conversation open under `configDir` started (ms), or null
 * when none has.
 * @param {string} configDir @param {string} sessionId @param {(pid: number) => boolean} [alive]
 * @returns {number | null}
 */
function sessionStartedAt(configDir, sessionId, alive = isAlive) {
  const starts = readSessions(configDir)
    .filter((s) => s.sessionId === sessionId && alive(s.pid))
    .map((s) => s.startedAt);
  return starts.length ? Math.max(...starts) : null;
}

module.exports = { panelSessions, sessionStartedAt, isAlive };
