import { expect, test } from "vitest";
import { nameProblem } from "./add-database-dialog";

test("accepts a suffix of up to 30 letters, digits or underscores", () => {
  expect(nameProblem("shop", "test_2")).toBeUndefined();
  expect(nameProblem("shop", "a".repeat(30))).toBeUndefined();
  expect(nameProblem("shop", "a".repeat(31))).toBe("Use 1 to 30 letters, digits or _.");
  expect(nameProblem("shop", "")).toBe("Use 1 to 30 letters, digits or _.");
  expect(nameProblem("shop", "test-db")).toBe("Use 1 to 30 letters, digits or _.");
});

test("keeps the full name, prefix plus underscore plus suffix, within 40 characters", () => {
  const prefix = "p".repeat(20);
  expect(nameProblem(prefix, "a".repeat(19))).toBeUndefined();
  expect(nameProblem(prefix, "a".repeat(20))).toBe("The full name is at most 40 characters.");
});
