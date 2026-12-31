export interface IMaintenanceJobData {
  schedulerId?: string
  /** Fixed ISO cutoff for incremental cleanup continuation rounds. */
  cutoffIso?: string
  /** Stable identifier of a cleanup round (used in deterministic jobIds without colons). */
  roundId?: string
  /** 1-based continuation sequence number within a round. */
  sequence?: number
}
