// Runs named steps one after another and reports every failure, so one broken step doesn't hide the others.
let failed = 0;

export async function step(name: string, task: () => unknown): Promise<void> {
  try {
    await task();
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n${error instanceof Error ? error.message : String(error)}`);
  }
}

export function finish(suite: string): never {
  console.log(failed ? `${suite}: ${failed} steps failed.` : `${suite} tests passed.`);
  process.exit(failed ? 1 : 0);
}
