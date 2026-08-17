import { spawn } from "node:child_process"
import type { GitCommandResult } from "../types/index.js"

/** Hard cap on a single git invocation, so one wedged repo cannot hang the CLI forever. */
export const GIT_COMMAND_TIMEOUT_MS = 30_000

/** Grace period for stdio to drain after the child exits, before we settle anyway. */
const STDIO_DRAIN_GRACE_MS = 250

export interface GitCommandOptions {
  /** Override the default timeout. Use 0 to disable the timeout entirely. */
  timeoutMs?: number
}

export async function executeGitCommand(
  args: string[],
  cwd?: string,
  options: GitCommandOptions = {}
): Promise<GitCommandResult> {
  const timeoutMs = options.timeoutMs ?? GIT_COMMAND_TIMEOUT_MS

  return new Promise((resolve) => {
    // stdin is closed rather than piped: with an open stdin pipe and no terminal,
    // git blocks forever on interactive prompts (credentials, rebase todo, etc.)
    // that nobody can answer.
    const child = spawn("git", args, {
      cwd: cwd || process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    })

    let stdout = ""
    let stderr = ""
    let settled = false
    let timeoutTimer: NodeJS.Timeout | undefined
    let drainTimer: NodeJS.Timeout | undefined

    const finish = (result: GitCommandResult) => {
      if (settled) return
      settled = true
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (drainTimer) clearTimeout(drainTimer)
      resolve(result)
    }

    const finishWithExitCode = (code: number | null) =>
      finish({
        success: code === 0,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        exitCode: code || 0,
      })

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        child.kill("SIGKILL")
        finish({
          success: false,
          stdout: stdout.trim(),
          stderr: `git ${args.join(" ")} timed out after ${timeoutMs}ms`,
          exitCode: 1,
        })
      }, timeoutMs)
      timeoutTimer.unref?.()
    }

    child.stdout?.on("data", (data) => {
      stdout += data.toString()
    })

    child.stderr?.on("data", (data) => {
      stderr += data.toString()
    })

    // "close" is the happy path: it guarantees stdout/stderr are fully drained.
    child.on("close", (code) => {
      finishWithExitCode(code)
    })

    // "exit" is the fallback. A detached grandchild — notably git's own
    // fsmonitor--daemon — inherits our stdout/stderr pipes and keeps them open
    // after git itself exits, so "close" may never fire. Give the pipes a brief
    // moment to drain, then settle with what we have.
    child.on("exit", (code) => {
      drainTimer = setTimeout(() => finishWithExitCode(code), STDIO_DRAIN_GRACE_MS)
      drainTimer.unref?.()
    })

    child.on("error", (error) => {
      finish({
        success: false,
        stdout: "",
        stderr: error.message,
        exitCode: 1,
      })
    })
  })
}

export async function isGitRepository(path?: string): Promise<boolean> {
  const result = await executeGitCommand(["rev-parse", "--git-dir"], path)
  return result.success
}

export async function getCurrentBranch(path?: string): Promise<string | null> {
  const result = await executeGitCommand(["symbolic-ref", "--short", "HEAD"], path)
  if (result.success) {
    return result.stdout
  }

  const fallbackResult = await executeGitCommand(["rev-parse", "--abbrev-ref", "HEAD"], path)
  return fallbackResult.success ? fallbackResult.stdout : null
}

export async function getDefaultBranch(path?: string): Promise<string> {
  const result = await executeGitCommand(["symbolic-ref", "refs/remotes/origin/HEAD"], path)
  if (result.success) {
    return result.stdout.replace("refs/remotes/origin/", "")
  }

  const commonDefaults = ["main", "master", "develop"]
  for (const branch of commonDefaults) {
    const checkResult = await executeGitCommand(
      ["show-ref", "--verify", `refs/heads/${branch}`],
      path
    )
    if (checkResult.success) {
      return branch
    }
  }

  return "main"
}

export async function getGitRoot(path?: string): Promise<string | null> {
  const result = await executeGitCommand(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    path
  )

  if (!result.success) {
    return null
  }

  const gitDir = result.stdout
  if (gitDir.endsWith("/.git")) {
    return gitDir.slice(0, -5) // removes "/.git"
  }

  const parentDir = gitDir.split("/").slice(0, -1).join("/")
  return parentDir || null
}
