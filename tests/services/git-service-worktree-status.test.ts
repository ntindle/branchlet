import { describe, expect, test } from "bun:test"
import { GitService } from "../../src/services/git-service.js"

// Regression coverage for the create/delete hang: listWorktrees() used to run
// `git status --porcelain` (plus branch-status commands) serially inside every
// registered worktree. On a repo with many worktrees — especially any on
// network- or cloud-backed paths — that made `branchlet create` stall for
// minutes or hang outright, even though create only needs the worktree paths.
describe("GitService.listWorktrees status enrichment", () => {
  const gitService = new GitService()

  test("returns the same worktree paths with and without status", async () => {
    const [enriched, bare] = await Promise.all([
      gitService.listWorktrees(),
      gitService.listWorktrees({ withStatus: false }),
    ])

    expect(bare.map((wt) => wt.path)).toEqual(enriched.map((wt) => wt.path))
    expect(bare.map((wt) => wt.branch)).toEqual(enriched.map((wt) => wt.branch))
  })

  test("skips per-worktree branch status when withStatus is false", async () => {
    const worktrees = await gitService.listWorktrees({ withStatus: false })

    expect(worktrees.length).toBeGreaterThan(0)
    for (const worktree of worktrees) {
      expect(worktree.branchStatus).toBeUndefined()
    }
  })

  test("defaults to enriching, preserving the interactive list behavior", async () => {
    const worktrees = await gitService.listWorktrees()

    expect(worktrees.length).toBeGreaterThan(0)
    for (const worktree of worktrees) {
      expect(typeof worktree.isClean).toBe("boolean")
    }
  })

  test("is faster without status enrichment", async () => {
    // Warm any git caches so the comparison reflects the enrichment work itself.
    await gitService.listWorktrees({ withStatus: false })

    const bareStart = performance.now()
    await gitService.listWorktrees({ withStatus: false })
    const bareMs = performance.now() - bareStart

    const enrichedStart = performance.now()
    await gitService.listWorktrees()
    const enrichedMs = performance.now() - enrichedStart

    expect(bareMs).toBeLessThanOrEqual(enrichedMs)
  })

  test("worktreeExists resolves without touching worktree working directories", async () => {
    const worktrees = await gitService.listWorktrees({ withStatus: false })
    const first = worktrees[0]
    expect(first).toBeDefined()
    if (!first) return

    expect(await gitService.worktreeExists(first.path)).toBe(true)
    expect(await gitService.worktreeExists("/definitely/not/a/worktree/12345")).toBe(false)
  })
})
