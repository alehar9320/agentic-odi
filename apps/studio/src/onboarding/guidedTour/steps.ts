import type { GuidedTourStep } from "./types";

export const FIRST_RUN_TOUR_STEPS: readonly GuidedTourStep[] = [
  {
    id: "composer",
    target: '[data-tour="composer"]',
    title: "Start with a sentence",
    description:
      "Describe a customer problem, paste interview notes, or type / for commands.",
    side: "top",
    align: "center",
  },
  {
    id: "starters",
    target: '[data-tour="starters"]',
    title: "Or pick a starting point",
    description:
      "Click any suggestion to turn raw notes or churn into ranked opportunities.",
    side: "bottom",
    align: "center",
  },
  {
    id: "nav-toggle",
    target: '[data-tour="nav-toggle"]',
    title: "Your workspace drawer",
    description:
      "Open navigation anytime for threads, project context, and settings.",
    side: "bottom",
    align: "start",
  },
  {
    id: "views-menu",
    target: '[data-tour="views-menu"]',
    title: "Explore ODI views",
    description:
      "Jump to your Opportunity Landscape, Job Map, or Evidence as you work.",
    side: "bottom",
    align: "end",
  },
];
