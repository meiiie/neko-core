import { expect, test } from "bun:test";
import packageInfo from "../package.json";
import { VERSION } from "../src/shared/version.ts";
import { assertBuildVersion } from "../scripts/release-version.ts";

test("the checked-in package and binary carry the same release identity", () => {
  expect(() => assertBuildVersion(VERSION, packageInfo.version)).not.toThrow();
});

test("a mismatched package or release tag cannot build, but ordinary branches can", () => {
  expect(() => assertBuildVersion("1.9.7", "1.9.6")).toThrow("Version mismatch");
  expect(() => assertBuildVersion("1.9.7", "1.9.7", "refs/tags/v1.9.6")).toThrow("does not match");
  expect(() => assertBuildVersion("1.9.7", "1.9.7", "refs/tags/v1.9.7")).not.toThrow();
  expect(() => assertBuildVersion("1.9.7", "1.9.7", "refs/heads/main")).not.toThrow();
});
