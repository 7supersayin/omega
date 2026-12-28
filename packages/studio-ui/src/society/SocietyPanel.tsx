// A member's panel (UX spec §4.15 "Society"): Member (its role in each society that formed with it, the task it
// holds now and the bids it made), Messages (the last 20, newest first) and Cost (what its work amounted to, from the
// society's events; a cost no event carried is "Cost not counted", never a zero). Under the tabs: every task of the
// member and, while the run is live, the buttons for the one chosen. It shows the member as of the scrubber's position, so dragging back shows what was known then.

import { useState, type ReactElement } from "react";
import type {
  SocietyBoardMember, SocietyBoardView, StudioSocietyControlAction, StudioSocietyControlStatus, StudioSocietyFold, StudioSocietyMemberFold
} from "@omega/studio-protocol/client";
import type { PanelTab, SocietyPanelTab } from "../router/routes.js";
import { PanelFrame } from "../run/PanelFrame.js";
import { PanelTabs, type PanelTabItem } from "../state/PanelTabs.js";
import { useOptionalConnection } from "../connection/ConnectionProvider.js";
import { memberSpend, societyMemberDetail, societySpendWords, type SocietyMemberTask } from "./society-model.js";
import { bidWords, boardMemberWord, memberStateWord, messageWords, nodeWord, roleWord } from "./society-words.js";

const TABS: readonly PanelTabItem[] = [{ id: "member", label: "Member" }, { id: "messages", label: "Messages" }, { id: "cost", label: "Cost" }];
const SOCIETY_TABS: ReadonlySet<PanelTab> = new Set(TABS.map((item) => item.id));
/** The Messages tab shows this many, newest first. */
export const SOCIETY_MESSAGES_SHOWN = 20;
/** The most tasks of a member the panel lists. */
export const SOCIETY_TASKS_SHOWN = 20;

export interface SocietyPanelProps {
  readonly memberId: string;
  readonly fold: StudioSocietyFold;
  readonly board?: SocietyBoardView;
  readonly boardMembers?: ReadonlyMap<string, SocietyBoardMember>;
  readonly position: number;
  readonly tab: PanelTab | undefined;
  readonly selectTab: (tab: PanelTab) => void;
  readonly close: () => void;
  readonly runId?: string;
}

export function SocietyPanel({ memberId, fold, board, boardMembers, position, tab, selectTab, close, runId }: SocietyPanelProps): ReactElement {
  const member = fold.members.find((item) => item.memberId === memberId);
  const boardMember = boardMembers?.get(memberId) ?? board?.needsYouRows.find((item) => item.id === memberId) ?? board?.rows.find((item) => item.id === memberId);
  const title = <><span className="panel-kicker">Member</span> {member?.name ?? memberId}</>;
  if (member === undefined) {
    return (
      <PanelFrame title={title} close={close} testId="society-panel">
        <p className="muted">This member is not in the society at event {position}.</p>
      </PanelFrame>
    );
  }
  const current = (tab !== undefined && SOCIETY_TABS.has(tab) ? tab : "member") as SocietyPanelTab;
  return (
    <PanelFrame title={title} close={close} testId="society-panel">
      <PanelTabs name="society" label="Member views" tabs={TABS} current={current} select={selectTab}>
        {current === "member" && <MemberTab member={member} fold={fold} />}
        {current === "messages" && <MessagesTab member={member} fold={fold} />}
        {current === "cost" && <CostTab member={member} boardMember={boardMember} ended={fold.ended} />}
      </PanelTabs>
      {/* Keyed by society and member, so a half-typed steer note never follows the screen to someone else. */}
      <SocietyControls key={JSON.stringify([fold.society, memberId])} {...(runId === undefined ? {} : { runId })} fold={fold} member={boardMember} />
    </PanelFrame>
  );
}

/**
 * A member's tasks and its buttons. A button names one task by its id, the id the run takes, and the society on screen,
 * because two societies of one run can share task ids. A member can work in several societies of the tree at once and a
 * pause covers one of them, so the buttons act on the task chosen here (at first the paused one, else the latest).
 */
function SocietyControls({ runId, fold, member }: {
  readonly runId?: string; readonly fold: StudioSocietyFold; readonly member: SocietyBoardMember | undefined;
}): ReactElement | null {
  const session = useOptionalConnection();
  const [note, setNote] = useState("");
  const [status, setStatus] = useState<string | undefined>();
  const [chosen, setChosen] = useState<string | undefined>();
  const detail = member === undefined ? undefined : societyMemberDetail(member);
  const tasks = detail?.tasks ?? [];
  const held = detail?.held === true && !fold.ended;
  const task = tasks.find((item) => taskKey(item) === chosen) ?? tasks.filter((item) => item.paused).at(-1) ?? tasks.at(-1);
  const taskId = task === undefined ? member?.taskId ?? null : task.taskId;
  const live = runId !== undefined && !fold.ended && session !== undefined;
  const send = async (action: StudioSocietyControlAction, target: string | null = taskId): Promise<void> => {
    if (!live) return;
    const swarm = action === "hold" || action === "release";
    if (!swarm && target === null) return;
    setStatus("Sending…");
    try {
      const request = { action, ...(note.trim() === "" ? {} : { note: note.trim() }) };
      const result = swarm || target === null
        ? await session.connection.api.societyControl(runId, request)
        : await session.connection.api.societyMemberControl(runId, target, fold.society === null ? request : { ...request, society: fold.society });
      setStatus(controlWords(action, result.status, held));
      if (action === "steer") setNote("");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Control refused");
    }
  };
  const choose = (item: SocietyMemberTask) => { setChosen(taskKey(item)); setStatus(undefined); };
  const shown = shownTasks(tasks);
  if (!live && tasks.length === 0) return null;
  return (
    <section className="society-controls" data-testid="society-controls" aria-label="Society controls">
      {tasks.length > 0 && <>
        <h3 className="society-subhead">Tasks</h3>
        <ul className="society-list" aria-label="Tasks of this member">
          {shown.map((item) => {
            const words = taskWords(item);
            const where = nodeWord(fold, item.nodeId);
            return (
              <li key={taskKey(item)} className="society-item" data-testid="society-task" data-task-id={item.taskId ?? ""} data-node-id={item.nodeId}
                data-state={item.state} data-paused={item.paused}>
                {live
                  ? <button type="button" className="society-row-button" data-testid="society-task-choose" aria-pressed={item === task} onClick={() => choose(item)}>{words}</button>
                  : <span>{words}</span>}
                <span className="muted"> · in {where} · {taskStateWords(item, fold.ended)}</span>
                {live && item.paused && item.taskId !== null && (
                  <button type="button" className="button" data-variant="secondary" data-testid="society-task-resume" aria-label={`Resume ${words} in ${where}`}
                    onClick={() => { choose(item); void send("resume", item.taskId); }}>Resume</button>
                )}
              </li>
            );
          })}
        </ul>
        {tasks.length > shown.length && <p className="muted">{shown.length} of {tasks.length} tasks: the open ones first, then the latest.</p>}
      </>}
      {live && <>
        <h3 className="society-subhead">Control</h3>
        {held && <p role="status" data-testid="society-held-note">This society is held: nobody gets a new task until Release swarm.</p>}
        {task !== undefined && <p className="muted" data-testid="society-control-target">Pause, Resume, Stop and Steer act on: {taskWords(task)}, in {nodeWord(fold, task.nodeId)}.</p>}
        <div className="society-control-buttons">
          <button type="button" className="button" data-variant="secondary" data-testid="society-pause" disabled={taskId === null} onClick={() => void send("pause")}>Pause</button>
          <button type="button" className="button" data-variant="secondary" data-testid="society-resume" disabled={taskId === null} onClick={() => void send("resume")}>Resume</button>
          <button type="button" className="button" data-variant="secondary" data-testid="society-stop" disabled={taskId === null} onClick={() => void send("stop")}>Stop</button>
          <button type="button" className="button" data-variant="secondary" data-testid="society-hold" onClick={() => void send("hold")}>Hold swarm</button>
          <button type="button" className="button" data-variant="secondary" data-testid="society-release" onClick={() => void send("release")}>Release swarm</button>
        </div>
        <label>Steer note<input value={note} onChange={(event) => setNote(event.target.value)} maxLength={2_000} /></label>
        <button type="button" className="button" data-variant="secondary" data-testid="society-steer" disabled={taskId === null || note.trim() === ""} onClick={() => void send("steer")}>Steer</button>
        {taskId === null && (
          <p className="muted" data-testid="society-control-reason">{task === undefined
            ? "This member has no task yet, so it cannot be paused, resumed, stopped or steered."
            : "This task has no control id, so it cannot be paused, resumed, stopped or steered."}</p>
        )}
        {status !== undefined && <p role="status" data-testid="society-control-status">{status}</p>}
      </>}
    </section>
  );
}

const taskKey = (task: SocietyMemberTask): string => JSON.stringify([task.nodeId, task.taskId ?? task.subtaskId ?? task.objective]);
const taskWords = (task: SocietyMemberTask): string => task.objective ?? task.subtaskId ?? "A task";
const isOpen = (task: SocietyMemberTask): boolean => task.paused || task.state === "running" || task.state === "stopping";

/** The open tasks, then the latest finished ones, as many as the panel lists. */
function shownTasks(tasks: readonly SocietyMemberTask[]): readonly SocietyMemberTask[] {
  return [...tasks.filter(isOpen), ...tasks.filter((task) => !isOpen(task)).reverse()].slice(0, SOCIETY_TASKS_SHOWN);
}

const TASK_STATES: Readonly<Record<SocietyMemberTask["state"], string>> = {
  running: "Running", done: "Done", failed: "Failed", stopping: "Stopping", stopped: "Stopped", abandoned: "Abandoned"
};

/** A pause waits for the end of a running task and holds back the member's next one in the same society. */
function taskStateWords(task: SocietyMemberTask, ended: boolean): string {
  const state = ended && (task.state === "running" || task.state === "stopping") ? "Not finished" : TASK_STATES[task.state];
  if (!task.paused || ended) return state;
  return task.state === "running" ? "Paused: this task ends, the next one waits for Resume" : `${state}, paused: the next task here waits for Resume`;
}

/** What a control did, in words: the answer is about the task or the swarm it was sent to, never about the member as a whole. */
function controlWords(action: StudioSocietyControlAction, status: StudioSocietyControlStatus, held: boolean): string {
  if (status === "not_running") {
    if (action === "hold" || action === "release") return "Nothing was done: no society of this run is running.";
    if (action === "resume") return "Not resumed: this task is not paused, or its society is not running any more.";
    return "Nothing was done: this task is not running any more.";
  }
  switch (action) {
    case "pause": return "Paused: a running task ends first, and the next one here waits for Resume.";
    case "resume": return held || status === "queued" ? "Resumed, but the society is held: the next task waits for Release swarm." : "Resumed.";
    case "stop": return "Stopping this member in this society.";
    case "steer": return status === "queued" ? "The note waits for the member's next step." : "The member has the note.";
    case "hold": return "Held: nobody gets a new task until Release swarm.";
    case "release": return "Released: waiting tasks go on, except those of a paused member.";
  }
}

function MemberTab({ member, fold }: { readonly member: StudioSocietyMemberFold; readonly fold: StudioSocietyFold }): ReactElement {
  return (
    <div className="inspect" data-testid="society-member-tab">
      <dl className="society-facts">
        <dt>Role</dt><dd data-testid="society-role">{member.role === null ? "None yet" : roleWord(member.role)}</dd>
        <dt>Now</dt>
        <dd data-testid="society-holding">
          {member.holding.length === 0 ? memberStateWord(member, fold.ended) : member.holding
            .map((held) => `Holds ${held.objective ?? held.subtaskId ?? "a task"} in ${nodeWord(fold, held.nodeId)}`).join(" · ")}
        </dd>
        {member.roles.length > 0 && (
          <><dt>Formed in</dt><dd>{member.roles.map((item) => `${roleWord(item.role)} in ${nodeWord(fold, item.nodeId)}`).join(" · ")}</dd></>
        )}
      </dl>
      <h3 className="society-subhead">Bids</h3>
      {member.bids.length === 0
        ? <p className="muted">No bids yet.</p>
        : (
          <ol className="society-list">
            {member.bids.map((bid) => (
              <li key={bid.frame} className="society-item" data-testid="society-bid" data-role={bid.role} data-outcome={bid.outcome}
                data-score={bid.fitScore ?? ""}>
                <span>{bidWords(bid)}</span>
                <span className="muted"> · {bid.nodeId === null ? "a forming society" : nodeWord(fold, bid.nodeId)}</span>
              </li>
            ))}
          </ol>
        )}
    </div>
  );
}

function MessagesTab({ member, fold }: { readonly member: StudioSocietyMemberFold; readonly fold: StudioSocietyFold }): ReactElement {
  const shown = member.messages.slice(-SOCIETY_MESSAGES_SHOWN).reverse();
  return (
    <div className="inspect" data-testid="society-messages">
      {shown.length === 0
        ? <p className="muted">No messages yet.</p>
        : (
          <ol className="society-list">
            {shown.map((message) => (
              <li key={`${message.frame}:${message.kind}`} className="society-item" data-testid="society-message" data-sequence={message.sequence}
                data-kind={message.kind}>
                <span className="society-message-text">{messageWords(fold, message, member.memberId)}</span>
                <span className="muted"> · {nodeWord(fold, message.nodeId)} · event {message.frame}</span>
              </li>
            ))}
          </ol>
        )}
      {member.messages.length > shown.length && <p className="muted">The last {shown.length} of {member.messages.length}.</p>}
    </div>
  );
}

function CostTab({ member, boardMember, ended }: { readonly member: StudioSocietyMemberFold; readonly boardMember: SocietyBoardMember | undefined; readonly ended: boolean }): ReactElement {
  const { given, completed, failed } = member.tasks;
  return (
    <div className="inspect" data-testid="society-cost">
      <dl className="society-facts">
        <dt>Tasks</dt><dd data-testid="society-tasks">{`${given} given · ${completed} done${failed > 0 ? ` · ${failed} failed` : ""}`}</dd>
        <dt>Output</dt><dd data-testid="society-output">{`${member.outputCharacters.toLocaleString("en-US")} characters`}</dd>
        <dt>Bids</dt><dd>{member.bids.length}</dd>
        {boardMember !== undefined && <>
          <dt>Status</dt><dd data-testid="society-member-status">{boardMemberWord(boardMember, member, ended)}</dd>
          <dt>Spend</dt><dd data-testid="society-member-spend">{societySpendWords(memberSpend(boardMember))}</dd>
          <dt>Placement</dt><dd>{boardMember.placement ?? "local"}</dd>
        </>}
      </dl>
      {boardMember === undefined
        ? <p className="muted">The society's events carry no token or spend figures, so none are shown.</p>
        : <p className="muted">What this member's model calls reported, by finished task. A call that reported nothing is not counted, and is not free.</p>}
    </div>
  );
}
