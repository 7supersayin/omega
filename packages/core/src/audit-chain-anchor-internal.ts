import { open } from "node:fs/promises";

/** Sync a directory after a durable rename. Windows does not permit opening directories for fsync. */
export async function syncDirectory(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  const dirHandle = await open(dir, "r");
  try {
    await dirHandle.sync();
  } finally {
    await dirHandle.close();
  }
}
