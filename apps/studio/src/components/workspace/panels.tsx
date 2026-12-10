import { Suspense, lazy, type ComponentType, type ReactNode } from "react";

import type { WorkspacePanelId } from "../../types";
import {
  BellIcon,
  BoltIcon,
  CaptureIcon,
  ClusterIcon,
  CompassIcon,
  FileIcon,
  HistoryIcon,
  RouteIcon,
  SettingsIcon,
  SignalIcon,
  SparkIcon,
  TableIcon,
} from "../icons";

function lazyPanel(loader: () => Promise<ComponentType>) {
  const LazyComponent = lazy(async () => ({ default: await loader() }));
  return () => (
    <Suspense fallback={<div className="lens__loading" role="status">Loading view…</div>}>
      <LazyComponent />
    </Suspense>
  );
}

const BriefLens = lazyPanel(() => import("../brief/BriefLens").then((m) => m.BriefLens));
const Dashboard = lazyPanel(() => import("../canvas/Dashboard").then((m) => m.Dashboard));
const DirectCapture = lazyPanel(() =>
  import("../canvas/DirectCapture").then((m) => m.DirectCapture),
);
const EvidenceStream = lazyPanel(() =>
  import("../canvas/EvidenceStream").then((m) => m.EvidenceStream),
);
const JobMap = lazyPanel(() => import("../canvas/JobMap").then((m) => m.JobMap));
const MemoryPanel = lazyPanel(() => import("../canvas/MemoryPanel").then((m) => m.MemoryPanel));
const OpportunityLandscape = lazyPanel(() =>
  import("../canvas/OpportunityLandscape").then((m) => m.OpportunityLandscape),
);
const SchedulePanel = lazyPanel(() =>
  import("../canvas/SchedulePanel").then((m) => m.SchedulePanel),
);
const SegmentBoard = lazyPanel(() => import("../canvas/SegmentBoard").then((m) => m.SegmentBoard));
const CatchUpFeed = lazyPanel(() =>
  import("../notifications/CatchUpFeed").then((m) => m.CatchUpFeed),
);
const RecordsPanel = lazyPanel(() => import("../records/RecordsPanel").then((m) => m.RecordsPanel));
const StudyInspector = lazyPanel(() =>
  import("../studies/StudyInspector").then((m) => m.StudyInspector),
);
const SettingsPanel = lazyPanel(() => import("../SettingsPanel").then((m) => m.SettingsPanel));

export interface PanelTalk {
  label: string;
  /** Sent to the agent when the user leaves the lens. */
  intent: string;
}

/**
 * How a panel behaves as the right region's one detail (#740).
 *
 * `detail` is a lens on one thing the mainstage pointed at; `browse` is a list
 * the person is scanning. The distinction is framing, not navigation: both stay
 * panel content, and neither becomes a switcher.
 */
export type PanelMode = "detail" | "browse";

export interface PanelDefinition {
  id: WorkspacePanelId;
  /** Short label used by the rail and the lens header. */
  label: string;
  title: string;
  blurb: string;
  icon: ReactNode;
  render: () => ReactNode;
  /** The one sentence that takes the user back into the thread. */
  talk?: PanelTalk;
  /**
   * Where this detail sits in the job it belongs to, e.g. *Step 2 of 4 •
   * Locate*. Only set where a real step backs it; a panel with none omits the
   * line rather than inventing one.
   */
  contextLine?: string;
  /** Whether the lens reads as one detail or a browsable list. Defaults to `browse`. */
  mode?: PanelMode;
}

/**
 * Every entry is a lens on what the conversation has already produced. None of
 * them owns an input the agent could take more naturally as a message.
 */
export const WORKSPACE_PANELS: PanelDefinition[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    title: "Dashboard",
    blurb: "Where your attention should go: the headline numbers and how they moved.",
    icon: <TableIcon />,
    render: () => <Dashboard />,
    talk: {
      label: "Ask what to look at",
      intent: "Looking at my dashboard, where should my attention go next, and why?",
    },
  },
  {
    id: "studies",
    label: "Studies",
    title: "Study inspector",
    blurb: "One research wave: its status, dates, method notes, and the outcomes it measured.",
    icon: <HistoryIcon />,
    render: () => <StudyInspector />,
    mode: "detail",
    talk: {
      label: "Ask about this study",
      intent: "Looking at the study I have open, what did it measure and what evidence backs each outcome?",
    },
  },
  {
    id: "records",
    label: "Records",
    title: "Records",
    blurb: "Everything the store holds, with the ids and the values it returned.",
    icon: <TableIcon />,
    render: () => <RecordsPanel />,
    talk: {
      label: "Ask what's missing here",
      intent:
        "Here are the records I have stored. What is missing, duplicated, or inconsistent? Ask me before you change anything.",
    },
  },
  {
    id: "catchup",
    label: "What changed",
    title: "What changed",
    blurb: "What moved while you were away, and what each signal asks of you.",
    icon: <BellIcon />,
    render: () => <CatchUpFeed />,
    talk: {
      label: "Talk through what changed",
      intent: "What changed since I was last here, and what should I do about it?",
    },
  },
  {
    id: "landscape",
    label: "Where to focus",
    title: "Where to focus",
    blurb: "Every outcome scored. Anything above 10 is underserved.",
    icon: <CompassIcon />,
    render: () => <OpportunityLandscape />,
    talk: {
      label: "Ask which to chase",
      intent: "Looking at my landscape, which opportunity should I chase first, and why?",
    },
  },
  {
    id: "brief",
    label: "Decision brief",
    title: "Decision brief",
    blurb: "The document a review reads: the vision, the ranked bets, their evidence, the dissent.",
    icon: <FileIcon />,
    render: () => <BriefLens />,
    mode: "detail",
  },
  {
    id: "jobmap",
    label: "Steps in the job",
    title: "Steps in the job",
    blurb: "The eight phases of the job, in the order customers live them.",
    icon: <RouteIcon />,
    render: () => <JobMap />,
    talk: {
      label: "Walk me through the job",
      intent:
        "Walk me through the job step by step, and show me where the work breaks down today.",
    },
  },
  {
    id: "segments",
    label: "Who this is for",
    title: "Who this is for",
    blurb: "Who the scored outcomes point at, and the strategy that follows from it.",
    icon: <ClusterIcon />,
    render: () => <SegmentBoard />,
    talk: {
      label: "Ask who this is for",
      intent:
        "Who is this for, according to the outcomes I have scored? Then tell me what to do about it, and name the paths you rejected.",
    },
  },
  {
    id: "evidence",
    label: "What customers said",
    title: "What customers said",
    blurb: "What customers actually said, and what it does and does not prove.",
    icon: <SignalIcon />,
    render: () => <EvidenceStream />,
    talk: {
      label: "Weigh the evidence",
      intent:
        "What does the evidence I have actually support, and what is still a guess? Tell me what to go find next.",
    },
  },
  {
    id: "memory",
    label: "What I know",
    title: "What I've learned",
    blurb: "What I've picked up about you and the work, and what I'm still guessing.",
    icon: <SparkIcon />,
    render: () => <MemoryPanel />,
    talk: {
      label: "Correct what you know",
      intent:
        "Here's what you've learned about me and the work so far. Ask me what's wrong or missing, and update your notes.",
    },
  },
  {
    id: "schedule",
    label: "Schedule",
    title: "Cloud Agent Scheduling",
    blurb: "Schedule, trigger, and inspect background cloud agent tasks.",
    icon: <BoltIcon />,
    render: () => <SchedulePanel />,
  },
  {
    id: "capture",
    label: "Add what you heard",
    title: "Add what you heard",
    blurb: "The offline path. With a model, just tell the studio what you heard.",
    icon: <CaptureIcon />,
    render: () => <DirectCapture />,
    talk: {
      label: "Capture it in conversation",
      intent:
        "I heard something from a customer that I want to capture as an outcome. Ask me what they said.",
    },
  },
];

export const SETTINGS_PANEL: PanelDefinition = {
  id: "settings",
  label: "Settings",
  title: "Settings",
  blurb: "Point the studio at your model and your MCP bridge.",
  icon: <SettingsIcon />,
  render: () => <SettingsPanel />,
};

export function findPanel(id: WorkspacePanelId): PanelDefinition {
  if (id === "settings") {
    return SETTINGS_PANEL;
  }
  return WORKSPACE_PANELS.find((panel) => panel.id === id) ?? SETTINGS_PANEL;
}
