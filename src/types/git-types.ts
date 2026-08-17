export interface GitWorktree {
  path: string
  branch: string
  commit: string
  isMain: boolean
  isClean: boolean
  branchStatus?: BranchStatus
}

export interface BranchStatus {
  ahead: number
  behind: number
  upstreamBranch: string | null
}

export interface GitBranch {
  name: string
  commit: string
  lastUsed?: Date
  isCurrent: boolean
  isDefault: boolean
  isRemote: boolean
}

export interface GitRepository {
  path: string
  isGitRepo: boolean
  currentBranch: string
  defaultBranch: string
  worktrees: GitWorktree[]
  branches: GitBranch[]
}

export interface ListWorktreesOptions {
  /**
   * Enrich each worktree with `isClean` and `branchStatus`. Defaults to true.
   * Set false when only the worktree list itself is needed: enrichment runs
   * several git commands per worktree against its working directory, which is
   * slow on large setups and can stall on network- or cloud-backed paths.
   */
  withStatus?: boolean
}

export interface GitCommandResult {
  success: boolean
  stdout: string
  stderr: string
  exitCode: number
}

export interface WorktreeCreateOptions {
  name: string
  sourceBranch: string
  newBranch: string
  basePath: string
  isRemoteSource?: boolean
}

export interface WorktreeDeleteOptions {
  path: string
  force: boolean
}
