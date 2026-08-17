import type {
  BranchStatus,
  GitBranch,
  GitRepository,
  GitWorktree,
  ListWorktreesOptions,
  WorktreeCreateOptions,
  WorktreeDeleteOptions,
} from "../types/index.js"
import {
  executeGitCommand,
  getCurrentBranch,
  getDefaultBranch,
  handleGitError,
  isGitRepository,
} from "../utils/index.js"

export class GitService {
  private gitRoot: string

  constructor(gitRoot?: string) {
    this.gitRoot = gitRoot || process.cwd()
  }

  async validateRepository(): Promise<boolean> {
    return await isGitRepository(this.gitRoot)
  }

  async getRepositoryInfo(options: ListWorktreesOptions = {}): Promise<GitRepository> {
    const [currentBranch, defaultBranch, worktrees, branches] = await Promise.all([
      this.getCurrentBranch(),
      this.getDefaultBranch(),
      this.listWorktrees(options),
      this.listBranches(),
    ])

    return {
      path: this.gitRoot,
      isGitRepo: true,
      currentBranch: currentBranch || "",
      defaultBranch,
      worktrees,
      branches,
    }
  }

  async getCurrentBranch(): Promise<string | null> {
    return await getCurrentBranch(this.gitRoot)
  }

  async getDefaultBranch(): Promise<string> {
    return await getDefaultBranch(this.gitRoot)
  }

  async listWorktrees(options: ListWorktreesOptions = {}): Promise<GitWorktree[]> {
    const { withStatus = true } = options
    const result = await executeGitCommand(["worktree", "list", "--porcelain"], this.gitRoot)

    if (!result.success) {
      throw handleGitError(result.stderr, "list worktrees")
    }

    const worktrees: GitWorktree[] = []
    const lines = result.stdout.split("\n")

    let currentWorktree: Partial<GitWorktree> = {}

    for (const line of lines) {
      if (line.startsWith("worktree ")) {
        if (currentWorktree.path) {
          worktrees.push(currentWorktree as GitWorktree)
        }
        currentWorktree = { path: line.substring(9) }
      } else if (line.startsWith("HEAD ")) {
        currentWorktree.commit = line.substring(5)
      } else if (line.startsWith("branch ")) {
        const branchRef = line.substring(7)
        currentWorktree.branch = branchRef.replace(/^refs\/heads\//, "")
      } else if (line === "bare") {
        currentWorktree.isMain = true
      } else if (line === "") {
        if (currentWorktree.path) {
          worktrees.push(currentWorktree as GitWorktree)
          currentWorktree = {}
        }
      }
    }

    if (currentWorktree.path) {
      worktrees.push(currentWorktree as GitWorktree)
    }

    if (worktrees.length > 0) {
      const firstWorktree = worktrees[0]
      if (firstWorktree) {
        const gitRoot = this.gitRoot
        if (firstWorktree.path === gitRoot || firstWorktree.path === gitRoot.replace(/\/$/, "")) {
          firstWorktree.isMain = true
        }
      }
    }

    // Status enrichment costs several git invocations per worktree and touches
    // every worktree's working directory, which is slow (and on network- or
    // cloud-backed paths, can stall). Callers that only need the worktree list
    // itself opt out via withStatus: false.
    await Promise.all(
      worktrees.map(async (worktree) => {
        const checkedOutBranch = worktree.branch
        if (!checkedOutBranch) {
          worktree.branch = "detached"
        }

        if (!withStatus) {
          worktree.isClean = true
          return
        }

        worktree.isClean = await this.isWorktreeClean(worktree.path)
        if (!checkedOutBranch) return

        const branchStatus = await this.getBranchStatus(checkedOutBranch)
        if (branchStatus) {
          worktree.branchStatus = branchStatus
        }
      })
    )

    return worktrees
  }

  async listBranches(includeRemote = false): Promise<GitBranch[]> {
    const currentBranch = await this.getCurrentBranch()
    const defaultBranch = await this.getDefaultBranch()

    const result = await executeGitCommand(
      [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname:short)|%(objectname:short)|%(committerdate:iso8601)",
        "refs/heads/",
      ],
      this.gitRoot
    )

    if (!result.success) {
      throw handleGitError(result.stderr, "list branches")
    }

    const branches: GitBranch[] = []
    const lines = result.stdout.split("\n").filter((line) => line.trim())

    for (const line of lines) {
      const [name, commit, dateStr] = line.split("|")
      if (name && commit && dateStr) {
        branches.push({
          name,
          commit,
          lastUsed: new Date(dateStr),
          isCurrent: name === currentBranch,
          isDefault: name === defaultBranch,
          isRemote: false,
        })
      }
    }

    const recentBranches = await this.getRecentBranches()
    const branchOrder = new Map(recentBranches.map((name, index) => [name, index]))

    branches.sort((a, b) => {
      const aOrder = branchOrder.get(a.name) ?? 999
      const bOrder = branchOrder.get(b.name) ?? 999
      return aOrder - bOrder
    })

    if (includeRemote) {
      const remoteBranches = await this.listRemoteBranches()
      const localNames = new Set(branches.map((b) => b.name))
      for (const remote of remoteBranches) {
        // Deduplicate: skip remote branches that have a local counterpart
        const shortName = remote.name.replace(/^[^/]+\//, "")
        if (!localNames.has(shortName)) {
          branches.push(remote)
        }
      }
    }

    return branches
  }

  async listRemoteBranches(): Promise<GitBranch[]> {
    const result = await executeGitCommand(
      [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname:short)|%(objectname:short)|%(committerdate:iso8601)",
        "refs/remotes/",
      ],
      this.gitRoot
    )

    if (!result.success) {
      return []
    }

    const branches: GitBranch[] = []
    const lines = result.stdout.split("\n").filter((line) => line.trim())

    for (const line of lines) {
      const [name, commit, dateStr] = line.split("|")
      if (name && commit && dateStr) {
        // Skip HEAD refs — refname:short collapses "origin/HEAD" to "origin",
        // so also skip names without a "/" (bare remote name = HEAD symref)
        if (name.endsWith("/HEAD") || !name.includes("/")) {
          continue
        }
        branches.push({
          name,
          commit,
          lastUsed: new Date(dateStr),
          isCurrent: false,
          isDefault: false,
          isRemote: true,
        })
      }
    }

    return branches
  }

  async getRecentBranches(): Promise<string[]> {
    const result = await executeGitCommand(
      ["reflog", "--pretty=format:%gs", "--grep-reflog=checkout: moving from", "-n", "20"],
      this.gitRoot
    )

    if (!result.success) {
      return []
    }

    const branches: string[] = []
    const seen = new Set<string>()

    for (const line of result.stdout.split("\n")) {
      const match = line.match(/checkout: moving from .+ to (.+)$/)
      if (match?.[1] && !seen.has(match[1])) {
        const branchName = match[1]
        if (!branchName.match(/^[a-f0-9]{40}$/)) {
          branches.push(branchName)
          seen.add(branchName)
        }
      }
    }

    return branches
  }

  async createWorktree(options: WorktreeCreateOptions): Promise<void> {
    const { name, sourceBranch, newBranch, basePath, isRemoteSource } = options
    const worktreePath = `${basePath}/${name}`

    const args = ["worktree", "add"]

    if (newBranch !== sourceBranch) {
      args.push("-b", newBranch)

      // When creating from a remote ref, --track ensures the new local branch
      // tracks the remote branch instead of ending up with a detached HEAD.
      if (isRemoteSource) {
        args.push("--track")
      }
    }

    args.push(worktreePath, sourceBranch)

    const result = await executeGitCommand(args, this.gitRoot)

    if (!result.success) {
      throw handleGitError(result.stderr, "create worktree")
    }
  }

  async deleteWorktree(options: WorktreeDeleteOptions): Promise<void> {
    const { path, force } = options

    const args = ["worktree", "remove"]

    if (force) {
      args.push("--force")
    }

    args.push(path)

    const result = await executeGitCommand(args, this.gitRoot)

    if (!result.success) {
      throw handleGitError(result.stderr, "delete worktree")
    }
  }

  async isWorktreeClean(worktreePath: string): Promise<boolean> {
    const statusResult = await executeGitCommand(["status", "--porcelain"], worktreePath)
    return statusResult.success && statusResult.stdout.trim() === ""
  }

  async fetchBranch(remoteName: string, branchName: string): Promise<void> {
    await executeGitCommand(
      ["fetch", remoteName, `${branchName}:refs/remotes/${remoteName}/${branchName}`],
      this.gitRoot
    )
  }

  async branchExists(branchName: string): Promise<boolean> {
    const result = await executeGitCommand(
      ["show-ref", "--verify", `refs/heads/${branchName}`],
      this.gitRoot
    )
    return result.success
  }

  async worktreeExists(worktreePath: string): Promise<boolean> {
    const worktrees = await this.listWorktrees({ withStatus: false })
    return worktrees.some((wt) => wt.path === worktreePath)
  }

  async getBranchStatus(branchName: string): Promise<BranchStatus | null> {
    try {
      // Try default branch first, then current branch as fallback
      const candidates = [await this.getDefaultBranch(), await this.getCurrentBranch()]

      for (const compareBranch of candidates) {
        if (!compareBranch || compareBranch === branchName) {
          continue
        }

        const result = await executeGitCommand(
          ["rev-list", "--left-right", "--count", `${compareBranch}...${branchName}`],
          this.gitRoot
        )

        if (result.success) {
          const [behind, ahead] = result.stdout.split("\t").map(Number)
          return {
            ahead: ahead || 0,
            behind: behind || 0,
            upstreamBranch: compareBranch,
          }
        }
      }

      return null
    } catch {
      return null
    }
  }

  async deleteBranch(branchName: string, force = false): Promise<void> {
    const currentBranch = await this.getCurrentBranch()
    const defaultBranch = await this.getDefaultBranch()

    if (branchName === currentBranch) {
      throw new Error(`Cannot delete current branch '${branchName}'`)
    }

    if (branchName === defaultBranch) {
      throw new Error(`Cannot delete default branch '${branchName}'`)
    }

    const args = ["branch", force ? "-D" : "-d", branchName]
    const result = await executeGitCommand(args, this.gitRoot)

    if (!result.success) {
      throw handleGitError(result.stderr, "delete branch")
    }
  }
}
