/** A spoken reply whose cost nobody knows is in no sum of the chat, so each sum of money says so. */
export interface MayMissVoice {
  readonly voiceNotCounted?: boolean | undefined;
}

export const withVoiceNote = (sum: string, { voiceNotCounted }: MayMissVoice): string =>
  voiceNotCounted === true ? `${sum}, voice not counted` : sum;
