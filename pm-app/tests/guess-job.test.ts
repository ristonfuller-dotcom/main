import { describe, expect, it } from "vitest";
import { guessJob } from "@/lib/guess-job";

const jobs = [
  { id: "h", name: "Harbor View" },
  { id: "y", name: "Hyer Spur Bldg A" },
  { id: "b", name: "Building 12 Main" },
];

describe("guessJob", () => {
  it("finds a job from its first word", () => {
    expect(guessJob("Bills for hyer", jobs)?.id).toBe("y");
    expect(guessJob("Pay for harbor view water meters.", jobs)?.id).toBe("h");
  });
  it("skips when two jobs are named", () => {
    expect(guessJob("Pay charlie Harbor view and deposit hyer", jobs)).toBeNull();
  });
  it("skips when nothing matches or only part of a word", () => {
    expect(guessJob("Call the inspector", jobs)).toBeNull();
    expect(guessJob("harborside dock", jobs)).toBeNull();
    expect(guessJob("building permit", jobs)).toBeNull();
  });
  it("matches the full name", () => {
    expect(guessJob("building 12 main roof", jobs)?.id).toBe("b");
  });
});
