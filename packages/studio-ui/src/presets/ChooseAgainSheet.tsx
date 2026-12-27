// The sheet that a message opens once for each person who signs in, when a model or a preset had been chosen in this browser before such a
// choice named a person (choose-again.ts): one line says why, the two choices stand as the message would go out now, and nothing is sent
// before the person goes on with them. Cancel leaves the message where it was written, and the next one asks again.

import { useEffect, useRef, useState, type FormEvent, type ReactElement } from "react";
import { useModalFocus } from "../app/useModalFocus.js";
import { useConnection } from "../connection/ConnectionProvider.js";
import { isEchoModel } from "../story/echo-model.js";
import { assistantModel, assistantOption, implicitLabel } from "./assistant-words.js";
import { agentWithModel, type ChooseAgain } from "./choose-again.js";
import { readModels, useModelChoice } from "./useModelChoice.js";
import { usePresets } from "./usePresets.js";

export interface ChooseAgainSheetProps {
  readonly entryId: string;
  /** The name the page shows for the agent. */
  readonly label: string;
  readonly before: ChooseAgain;
  /** It goes under a sheet that is shown (useModalFocus). */
  readonly beneath: boolean;
  readonly go: () => void;
  readonly close: () => void;
}

export function ChooseAgainSheet({
  entryId,
  label,
  before,
  beneath,
  go,
  close,
}: ChooseAgainSheetProps): ReactElement {
  const { connection } = useConnection();
  const presets = usePresets(entryId),
    choice = useModelChoice(entryId);
  const { catalog, chosen } = presets,
    agent = agentWithModel(catalog);
  const [reading, setReading] = useState(false);
  /** The model picked here; it counts once it is on the list of what can run. */
  const [picked, setPicked] = useState<string>();
  const sheet = useRef<HTMLFormElement>(null);
  useModalFocus(sheet, close, "select", true, beneath);
  const unread = agent !== undefined && choice.models === undefined;
  useEffect(() => {
    if (unread) void readModels(connection, entryId);
  }, [connection, entryId, unread]);
  const extra = before.model;
  const models = [
    ...(choice.models ?? []),
    ...(extra === undefined || choice.models?.some((model) => model.id === extra.id) === true
      ? []
      : [extra]),
  ];
  const set = assistantModel(chosen, presets.version);
  const chooseModel = async (id: string) => {
    setPicked(id);
    choice.choose(id === "" ? undefined : id);
    if (id === "" || choice.models?.some((model) => model.id === id) === true) return;
    setReading(true);
    try {
      await readModels(connection, entryId);
    } finally {
      setReading(false);
    }
  };
  const loading = catalog === undefined || unread;
  const off =
    !reading && set === undefined && picked !== undefined && picked !== (choice.chosen ?? "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!loading && !reading && !off) go();
  };
  return (
    <div className="sheet-backdrop" data-testid="choose-again" onClick={close}>
      <form
        ref={sheet}
        className="sheet add-model choose-again"
        role="dialog"
        aria-modal="true"
        aria-labelledby="choose-again-title"
        aria-busy={loading || reading}
        onSubmit={submit}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="choose-again-title" className="add-model-title">
          Choose once more for {label}
        </h2>
        <p className="add-model-need" data-testid="choose-again-why">
          {connection.info?.caller?.kind === "user"
            ? "Everyone who signs in has their own choice now"
            : "Studio now keeps the choice for each access token"}
          , so what was chosen in this browser before is no longer used.
        </p>
        <p className="add-model-need" data-testid="choose-again-used">
          Until now messages here went out with {before.used}.
        </p>
        {catalog !== undefined && (catalog.presets.length > 0 || chosen !== null) && (
          <div className="add-model-row">
            <label className="preset-label" htmlFor="choose-again-preset">
              Agent
            </label>
            <select
              id="choose-again-preset"
              data-testid="choose-again-preset"
              value={chosen?.id ?? ""}
              onChange={(event) =>
                presets.choose(event.target.value === "" ? null : event.target.value)
              }
            >
              <option value="">
                {implicitLabel(
                  entryId,
                  !catalog.presets.some((preset) => preset.id === catalog.defaultPresetId),
                  label,
                )}
              </option>
              {catalog.presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {assistantOption(preset, chosen?.id === preset.id ? presets.version : null)}
                </option>
              ))}
            </select>
          </div>
        )}
        {agent !== undefined &&
          (set !== undefined ? (
            <p
              className="quiet"
              data-testid="choose-again-set"
            >{`${chosen?.name ?? label} answers with ${set}.`}</p>
          ) : (
            models.length > 0 && (
              <div className="add-model-row">
                <label className="preset-label" htmlFor="choose-again-model">
                  Model
                </label>
                <select
                  id="choose-again-model"
                  data-testid="choose-again-model"
                  value={picked ?? choice.chosen ?? ""}
                  onChange={(event) => void chooseModel(event.target.value)}
                >
                  <option value="">
                    {isEchoModel(agent.model)
                      ? "Default (echo — offline stub)"
                      : `Default (${agent.model})`}
                  </option>
                  {models.map((model) => (
                    <option key={model.id} value={model.id} title={model.id}>
                      {model.displayName}
                    </option>
                  ))}
                </select>
              </div>
            )
          ))}
        {loading && (
          <p className="muted" role="status">
            Loading…
          </p>
        )}
        {off && (
          <p className="form-problem" role="alert" data-testid="choose-again-off">
            That model cannot be used just now. Choose another one.
          </p>
        )}
        <p className="muted">Nothing has been sent yet.</p>
        <div className="add-model-actions">
          <button type="button" className="button" data-variant="secondary" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className="button"
            data-variant="primary"
            disabled={loading || reading || off}
            data-testid="choose-again-go"
          >
            Go on with these
          </button>
        </div>
      </form>
    </div>
  );
}
