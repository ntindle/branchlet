import { describe, expect, test } from "bun:test"
import { GIT_COMMAND_TIMEOUT_MS, executeGitCommand } from "../../src/utils/git-commands.js"

describe("executeGitCommand timeout", () => {
  test("exposes a default timeout", () => {
    expect(GIT_COMMAND_TIMEOUT_MS).toBeGreaterThan(0)
  })

  test("resolves normally well within the timeout", async () => {
    const result = await executeGitCommand(["--version"])

    expect(result.success).toBe(true)
    expect(result.stdout).toContain("git version")
  })

  test("gives up instead of hanging when git does not return in time", async () => {
    // `git help --all` is cheap, but a 1ms budget is unreachable, so this
    // exercises the timeout path deterministically without a wedged repo.
    const result = await executeGitCommand(["help", "--all"], undefined, { timeoutMs: 1 })

    expect(result.success).toBe(false)
    expect(result.stderr).toContain("timed out")
  })

  test("honors timeoutMs: 0 as no timeout", async () => {
    const result = await executeGitCommand(["--version"], undefined, { timeoutMs: 0 })

    expect(result.success).toBe(true)
    expect(result.stdout).toContain("git version")
  })

  test("does not block on commands that would read stdin", async () => {
    // stdin is closed, so git sees EOF rather than waiting for input forever.
    const result = await executeGitCommand(["hash-object", "--stdin"], undefined, {
      timeoutMs: 5_000,
    })

    expect(result.stderr).not.toContain("timed out")
  })
})
