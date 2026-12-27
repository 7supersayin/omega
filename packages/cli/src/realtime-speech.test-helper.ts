/** What the next voice says, and how its answer ends. Without words it goes on for ever. */
export const voice: { says: string | undefined; status: string } = {
  says: undefined,
  status: "completed",
};
/** The connections that were opened, in their order. */
export const sockets: RealtimeSpeechStub[] = [];

/** A stand-in for the runtime's `WebSocket` with OpenAI's Realtime API at the other end, as far as reading a text needs it. */
export class RealtimeSpeechStub extends EventTarget {
  readonly sent: {
    readonly type: string;
    readonly response?: { readonly instructions?: string };
  }[] = [];
  closed = false;
  constructor(readonly url: string) {
    super();
    sockets.push(this);
    queueMicrotask(() => this.tell({ type: "session.created" }));
  }
  private tell(event: object): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
  send(data: string): void {
    const event = JSON.parse(data) as (typeof this.sent)[number];
    this.sent.push(event);
    if (event.type === "session.update") this.tell({ type: "session.updated" });
    if (event.type !== "response.create") return;
    this.tell({ type: "response.output_audio.delta", delta: Buffer.alloc(480).toString("base64") });
    if (voice.says === undefined) return;
    this.tell({ type: "response.output_audio_transcript.done", transcript: voice.says });
    const usage = {
      input_tokens: 100,
      output_tokens: 60,
      output_token_details: { text_tokens: 10, audio_tokens: 50 },
    };
    this.tell({ type: "response.done", response: { status: voice.status, usage } });
  }
  close(): void {
    this.closed = true;
  }
}
