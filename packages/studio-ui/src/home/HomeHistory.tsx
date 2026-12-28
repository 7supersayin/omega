// Home reuses the existing per-agent conversation rail, including search and older conversations.
// ThreadsRail is loaded lazily so Home's initial bundle never carries the rail, filters, or thread rows.
import { Suspense, useEffect, useRef, type ReactElement, type RefObject } from "react"; import { lazyPart } from "../app/lazy-part.js";
import type { Navigate } from "../router/useRoute.js";
import { requestRailOpen } from "../threads/rail-open.js";

interface ListProps {
  readonly entryId: string;
  readonly asked: number;
  readonly navigate: Navigate;
  readonly box: RefObject<HTMLDivElement>;
}

/**
 * Opens the list. It stands beside the rail in the same lazy part, after it, so its effect runs once the rail's code has loaded and the
 * rail listens: an ask sent while the code still loads reaches nobody, and the first click on Show chats left the list closed.
 */
function OpenList({ asked, box }: Pick<ListProps, "asked" | "box">): null {
  useEffect(() => {
    requestRailOpen();
    box.current?.scrollIntoView?.({ block: "start" });
  }, [asked, box]);
  return null;
}

const LazyThreadsRail = lazyPart("The list of chats", () => import("../threads/ThreadsRail.js").then(({ ThreadsRail }) =>
  function HomeRail({ entryId, asked, navigate, box }: ListProps): ReactElement {
    return <>
      <ThreadsRail entryId={entryId} currentThreadId={undefined} currentRunId={undefined} refresh="home"
        stateless={false} navigate={navigate} onChange={() => undefined} />
      <OpenList asked={asked} box={box} />
    </>;
  }));

export function HomeHistory({ entryId, asked = 0, navigate }: {
  readonly entryId: string;
  /** Counts the clicks on a card's Show conversations: each one brings the list into view, even for the same agent. */
  readonly asked?: number;
  readonly navigate: Navigate;
}): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  // The list opens above the cards, so the page goes to its place at once, while its code still loads: a click lower down never seems
  // to do nothing.
  useEffect(() => { box.current?.scrollIntoView?.({ block: "start" }); }, [entryId, asked]);
  return (
    <div className="home-history" ref={box}>
      <Suspense fallback={<p className="muted" role="status">Loading chats…</p>}>
        <LazyThreadsRail key={entryId} entryId={entryId} asked={asked} navigate={navigate} box={box} />
      </Suspense>
    </div>
  );
}
