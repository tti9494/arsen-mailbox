import { expect, it } from "vitest";
import { compatible, findRelease, listing } from "../src/store-catalog";
import theme from "../store-config/theme-gureumsongi-study.json";

it("requires both host version and capabilities before acquiring or applying a release", () => {
  const minimum = theme.compatibility;
  expect(compatible(minimum, "2.10.1")).toBe(false);
  expect(compatible(minimum, "2.11.0")).toBe(true);
  expect(compatible({...minimum,required_capabilities:["future_screen"]}, "2.11.0")).toBe(false);
  expect(compatible({...minimum,max_mailbox_version:"2.11.0"}, "2.12.0")).toBe(false);
  expect(compatible(minimum,"bad")).toBe(false);
  expect(findRelease("unknown","1.0.1")).toBeUndefined();
  expect(listing().map(p => p.tier)).toEqual(["free"]);
});
