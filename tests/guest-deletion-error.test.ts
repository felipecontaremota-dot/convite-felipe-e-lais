import { expect, it } from "vitest";
import { guestDeletionError } from "../src/lib/errors";
it("explains referential failure without exposing SQL, tables, names or contacts", () => {
  const message = guestDeletionError("23503")!;
  expect(message).toContain("vínculos");
  expect(message).not.toMatch(/thanks_context|foreign key|23503|@/);
});
it.each(["55P03", "40P01", "57014"])(
  "explains concurrent/busy deletion %s",
  (code) => {
    expect(guestDeletionError(code)).toContain("Aguarde");
  },
);
it("preserves existing authorization and unrelated error treatment", () => {
  expect(guestDeletionError("42501")).toBeNull();
  expect(guestDeletionError("unknown")).toBeNull();
});
