/** Does something later, once. Gives back what calls it off. Nothing here moves on the screen: motion.ts is for that. */
export function after(ms: number, work: () => void): () => void {
  const timer = setTimeout(work, ms);
  return () => clearTimeout(timer);
}

export const pause = (ms: number): Promise<void> =>
  new Promise((done) => {
    after(ms, done);
  });
