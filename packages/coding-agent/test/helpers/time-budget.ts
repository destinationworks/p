import { createContext, runInContext } from "node:vm";

/**
 * Runs `operation` under a hard V8 deadline. Catastrophic regular-expression backtracking is interrupted with
 * `ERR_SCRIPT_EXECUTION_TIMEOUT` instead of hanging the suite, so a linear-time regression fails fast.
 */
export function runWithinTimeBudget<T>(operation: () => T, budgetMs = 2_000): T {
  return runInContext("operation()", createContext({ operation }), { timeout: budgetMs }) as T;
}
