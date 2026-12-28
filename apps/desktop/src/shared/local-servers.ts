export type LocalServerStatus =
  /** The user did not approve this version, or a connector moved to another URL. */
  | { readonly state: 'needs-approval' }
  | { readonly state: 'running' }
  /** The app ended the program at a limit, or its process died. The next call starts it again. */
  | { readonly state: 'stopped'; readonly reason: string }
  /**
   * The start failed. Calls fail with the reason until the server changes or the app starts again. An update can correct
   * a `program`. An import or a restore can correct the `data`.
   */
  | { readonly state: 'error'; readonly cause: 'program' | 'data'; readonly reason: string }

/** One server has a new state or a new version, or it is gone. */
export type LocalServerEvent = { readonly id: string } & (({ readonly version: string } & LocalServerStatus) | { readonly state: 'removed' })
