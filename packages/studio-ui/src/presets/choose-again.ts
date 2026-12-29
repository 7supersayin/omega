// A choice that names nobody: the model, the preset and its version were once kept in this browser for everybody who signed in here. Now each
// person has their own, and what stood there is given to nobody, because it can cost money and nobody can say whose it was. Without it the
// agent's own model or default preset would answer, which can cost more, so the first message of each person who would notice asks once
// (ChooseAgainSheet.tsx) and nothing is sent before the answer. Where the server names nobody (omega dev) nothing of this applies.
//
// Whether a message would go out differently is read off the page as it stands when it is sent: what the page has not read, or could not
// read, no message went out with before either. So no read comes between the message and the question, none that fails and none that hangs.
import type { StudioConfiguredModel, StudioPresetCatalog } from "@omega/studio-protocol/client";
import { assistantModel, ownLabel } from "./assistant-words.js";
import { keepModel, modelOfNobody } from "./useModelChoice.js";
import { catalogNow, keepPreset, presetNow, presetOfNobody } from "./usePresets.js";

/** The one agent of an entry whose model a run can take, as the model picker finds it. */
export function agentWithModel(
  catalog: StudioPresetCatalog | undefined,
): { readonly model: string | null } | undefined {
  const agents = catalog?.options.agents.filter((agent) => !agent.inline) ?? [];
  return new Set(agents.map((agent) => agent.agentId)).size === 1 ? agents[0] : undefined;
}

export interface ChooseAgain {
  /** What messages went out with until now, in words. */
  readonly used: string;
  /** The model that nobody's choice names: it is offered, never set. */
  readonly model: StudioConfiguredModel | undefined;
}

/** What this person's message would no longer go out with, because the choice of it names nobody; undefined when nothing would differ. */
export function hasToChoose(entryId: string, label: string): ChooseAgain | undefined {
  const catalog = catalogNow(entryId);
  if (catalog === undefined) return undefined;
  const [preset, version] = presetNow(entryId, catalog),
    [before, pinned] = presetOfNobody(entryId, catalog),
    model = modelOfNobody(entryId);
  const other = before?.id !== preset?.id || pinned !== version,
    ran = assistantModel(before, pinned) ?? model?.id;
  if (
    !other &&
    (model === undefined ||
      model.id === agentWithModel(catalog)?.model ||
      assistantModel(preset, version) !== undefined)
  )
    return undefined;
  const name =
    before === null
      ? ownLabel(entryId, label)
      : pinned === null
        ? before.name
        : `${before.name} v${pinned}`;
  return { used: other ? (ran === undefined ? name : `${name}, on ${ran}`) : ran!, model };
}

/** The answer: what the person did not touch stays as the sheet showed it, and it is not asked again. */
export function keepShown(entryId: string): void {
  keepModel(entryId);
  keepPreset(entryId);
}
