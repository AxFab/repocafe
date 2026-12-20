// A counting semaphore in a dozen lines: createLimiter(n) returns run(fn), which calls fn() once
// fewer than n calls are in flight and resolves/rejects with its result. Used to cap how many
// `git` processes a scan starts at once (see git-scanner.js) — without it, a scan of 200 repos
// forks well over a thousand processes in the same tick.
//
// Never acquire inside a function that is already holding a slot of the same limiter: with every
// slot taken by such callers, nothing would ever release. git-scanner.js only wraps leaf calls
// (one git process each), so that can't happen there.

export function createLimiter(max) {
  if (!Number.isInteger(max) || max < 1) throw new Error('createLimiter: max must be a positive integer');
  let active = 0;
  const queue = [];
  const stats = { peak: 0, started: 0 };

  function next() {
    if (active >= max || queue.length === 0) return;
    const { fn, resolve, reject } = queue.shift();
    active++;
    stats.started++;
    if (active > stats.peak) stats.peak = active;
    // The slot is released before the caller's promise settles, so by the time a caller sees
    // its result the next queued task has already been started.
    const release = () => {
      active--;
      next();
    };
    Promise.resolve()
      .then(fn)
      .then(
        (value) => {
          release();
          resolve(value);
        },
        (err) => {
          release();
          reject(err);
        }
      );
  }

  function run(fn) {
    return new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
  }

  run.stats = stats;
  run.max = max;
  run.active = () => active;
  run.pending = () => queue.length;
  return run;
}
