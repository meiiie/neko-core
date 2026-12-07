import { isText } from "../src/shared/wire.ts";

/** Enforce the same release identity for the package, binary, and (when tagged) release job. */
export function assertBuildVersion(binaryVersion: string, packageVersion: string, githubRef?: string): void {
  if (packageVersion !== binaryVersion) {
    throw new Error(`Version mismatch: package.json is ${packageVersion}, CLI is ${binaryVersion}. Align them before building.`);
  }
  if (isText(githubRef) && githubRef.startsWith("refs/tags/v") && githubRef !== `refs/tags/v${binaryVersion}`) {
    throw new Error(`Release tag ${githubRef.slice("refs/tags/".length)} does not match CLI version ${binaryVersion}.`);
  }
}
