/**
 * Child process helpers. Each child runs in its own process group so a
 * timeout can stop it together with anything it started.
 */
import { spawn } from 'node:child_process';

const MAX_OUTPUT = 1024 * 1024; // 1 MiB per stream is far more than either CLI prints.

/**
 * The child gets the parent environment minus our own secrets, so the
 * webhook URL never reaches the CLIs or anything they start.
 * @param {NodeJS.ProcessEnv} env
 */
export function childEnv(env = process.env, extra = {}) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith('DISCORD_')) continue;
    out[k] = v;
  }
  return { ...out, NO_COLOR: '1', TERM: 'dumb', ...extra };
}

/** Send a signal to a child's whole process group, ignoring "already gone". */
export function killGroup(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try { child.kill(signal); } catch { /* already exited */ }
  }
}

/**
 * Spawn a child in a new process group.
 * @param {string} bin
 * @param {string[]} args
 * @param {import('node:child_process').SpawnOptions} opts
 */
export function spawnGroup(bin, args, opts = {}) {
  return spawn(bin, args, { ...opts, detached: true, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
}

/**
 * Run a command to completion.
 * @param {string} bin
 * @param {string[]} args
 * @param {{ timeoutMs: number, cwd?: string, env?: NodeJS.ProcessEnv, signal?: AbortSignal }} opts
 * @returns {Promise<{ code: number|null, signal: string|null, stdout: string, stderr: string, timedOut: boolean, error?: NodeJS.ErrnoException }>}
 */
export function runCommand(bin, args, opts) {
  return new Promise(resolve => {
    let child;
    try {
      child = spawnGroup(bin, args, { cwd: opts.cwd, env: opts.env ?? childEnv() });
    } catch (error) {
      resolve({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, error });
      return;
    }
    child.stdin.end();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const take = (buf, which) => {
      if (which === 'out') { if (stdout.length < MAX_OUTPUT) stdout += buf; }
      else if (stderr.length < MAX_OUTPUT) stderr += buf;
    };
    child.stdout.setEncoding('utf8').on('data', d => take(d, 'out'));
    child.stderr.setEncoding('utf8').on('data', d => take(d, 'err'));

    let killTimer;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child, 'SIGTERM');
      killTimer = setTimeout(() => killGroup(child, 'SIGKILL'), 2000);
      killTimer.unref();
    }, opts.timeoutMs);
    timer.unref();

    const onAbort = () => { killGroup(child, 'SIGTERM'); };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ stdout, stderr, timedOut, ...result });
    };
    child.on('error', error => finish({ code: null, signal: null, error }));
    child.on('close', (code, signal) => finish({ code, signal }));
  });
}
