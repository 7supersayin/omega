// The line that says what a message goes out with where no picker is shown (Home), and the one that says that another model runs than the one
// chosen here (Home, Chat): see next-run.ts. It can look again, since one failed read is enough for it; and a model that cannot be used any
// more can be let go there, or the line would stay for good.
import type { ReactElement } from "react";
import { useConnection } from "../connection/ConnectionProvider.js";
import { readNextRun, useNextRun } from "./next-run.js";
import { useModelChoice } from "./useModelChoice.js";
import { usePresets } from "./usePresets.js";
import "./presets.css";

export function InsteadLine({
  entryId,
  instead,
}: {
  readonly entryId: string;
  readonly instead: string | undefined;
}): ReactElement {
  const { connection } = useConnection();
  const { choose, remembered } = useModelChoice(entryId);
  return (
    <p className="quiet next-run-line" role="status" data-testid="next-run">
      {instead}{" "}
      <button
        type="button"
        className="link-button"
        data-testid="next-run-again"
        onClick={() => void readNextRun(connection, entryId)}
      >
        Check again
      </button>{" "}
      {remembered !== "" && (
        <button
          type="button"
          className="link-button"
          data-testid="next-run-forget"
          onClick={() => choose(undefined)}
        >
          Forget {remembered}
        </button>
      )}
    </p>
  );
}

export function NextRunLine({ entryId }: { readonly entryId: string }): ReactElement | null {
  const next = useNextRun(entryId, usePresets(entryId), useModelChoice(entryId));
  if (next.unread) return null;
  if (next.away) return <InsteadLine entryId={entryId} instead={next.instead} />;
  if (next.instead === undefined && next.words === undefined) return null;
  return (
    <p className="quiet next-run-line" data-testid="next-run">
      {next.instead ?? `Goes out with ${next.words!}.`}
    </p>
  );
}
