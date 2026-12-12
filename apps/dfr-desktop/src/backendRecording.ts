/**
 * The backend holds one recording at a time. Every task that loads a recording and reads from
 * it runs through here, one after another, so opening a file and measuring a comparison never
 * interleave and leave the backend on a different recording than the screen shows.
 */
let tail: Promise<unknown> = Promise.resolve();

export function withRecording<T>(task: () => Promise<T>): Promise<T> {
  const run = tail.then(task);
  tail = run.catch(() => undefined);
  return run;
}
