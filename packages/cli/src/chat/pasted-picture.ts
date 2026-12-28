/**
 * The file of a picture that somebody pasted from the clipboard (tui/clipboard.ts). It lies in a folder of its chat that only
 * its owner can open, and it stays for a day after the chat: a message that waits, one that was not sent and the messages that
 * Up brings back name it, also in the next chat.
 */
import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";

/** The folder of one chat, with the number of the program that made it. */
export const PICTURES_OF_A_CHAT = /^omega-paste-(\d+)-[A-Za-z0-9]{6}$/u;
/** Up to version 1.14 each picture lay beside the files of all other programs, and everybody on the computer could read it. */
export const PICTURE_OF_114 =
  /^omega-paste-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/u;

export const isPastedPicture = (file: string): boolean =>
  PICTURE_OF_114.test(basename(file)) ||
  (PICTURES_OF_A_CHAT.test(basename(dirname(file))) && /^picture-\d+\.png$/u.test(basename(file)));

/** What the person reads when a message names such a picture and it is not there any more. */
export function pastedPictureIsGone(file: string): string | undefined {
  return isPastedPicture(file) && !existsSync(file)
    ? "The picture you pasted is gone: it stays for a day after its chat. Paste it again."
    : undefined;
}
