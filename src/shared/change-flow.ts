/** The three record counts span every cycle. They do not establish current evidence or acceptance. */
export type ChangeFlow = {
  writerActive: boolean;
  hasCheckpoint: boolean;
  executionCount: number;
  evidenceCount: number;
  handoffCount: number;
  /** Count on the frozen baseline, or the saved draft until a baseline exists. */
  criterionCount: number;
  /** A saved draft revision newer than the current frozen specification. */
  draftAhead: boolean;
  /** Effective waivers in the accepted review, including preserved legacy decisions. */
  acceptedWaivers: number;
};
