/** How long the page waits for a list that a start needs, before it goes on as when the list could not be read. */
export const READ_LIMIT_MS = 10_000;

/** Resolves when `read` does, but after the limit at the latest: `late` is called then. An answer that comes after that still counts. */
export async function inTime(read: Promise<void>, late: () => void): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      late();
      resolve();
    }, READ_LIMIT_MS);
  });
  try {
    await Promise.race([read, limit]);
  } finally {
    clearTimeout(timer);
  }
}
