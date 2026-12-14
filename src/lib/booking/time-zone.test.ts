import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { timeZoneFor, zonedInstant, zonedTime, zonedYmd } from "./time-zone";
import { formatInstant, ymdToIso } from "./dates";

describe("zonedInstant", () => {
  it("reads the picked time as the office's wall clock", () => {
    assert.equal(zonedInstant("2026-12-15", "10:00", "Europe/Tirane")?.toISOString(), "2026-12-15T09:00:00.000Z");
    assert.equal(zonedInstant("2026-12-15", "10:00", "Europe/Riga")?.toISOString(), "2026-12-15T08:00:00.000Z");
    assert.equal(zonedInstant("2027-07-01", "10:00", "Europe/Tirane")?.toISOString(), "2027-07-01T08:00:00.000Z");
  });

  it("handles the summer-time switch days", () => {
    assert.equal(zonedInstant("2027-03-28", "10:00", "Europe/Tirane")?.toISOString(), "2027-03-28T08:00:00.000Z");
    assert.equal(zonedInstant("2027-10-31", "10:00", "Europe/Tirane")?.toISOString(), "2027-10-31T09:00:00.000Z");
  });

  it("rejects dates that don't exist", () => {
    assert.equal(zonedInstant("2027-02-30", "10:00", "Europe/Riga"), null);
    assert.equal(zonedInstant("2027-02-10", "25:00", "Europe/Riga"), null);
  });

  it("round-trips back to the same date and time", () => {
    const instant = new Date(ymdToIso("2027-07-01", "23:30", "Atlantic/Canary"));
    assert.equal(zonedYmd(instant, "Atlantic/Canary"), "2027-07-01");
    assert.equal(zonedTime(instant, "Atlantic/Canary"), "23:30");
    assert.equal(formatInstant(instant.toISOString(), "Atlantic/Canary"), "1 Jul 2027, 23:30");
  });
});

describe("timeZoneFor", () => {
  it("uses the country, with island cities on their own zone", () => {
    assert.equal(timeZoneFor("AL", "tirana"), "Europe/Tirane");
    assert.equal(timeZoneFor("es", "madrid"), "Europe/Madrid");
    assert.equal(timeZoneFor("ES", "tenerife"), "Atlantic/Canary");
    assert.equal(timeZoneFor("PT", "funchal"), "Atlantic/Madeira");
    assert.equal(timeZoneFor(null), "Europe/Riga");
  });
});
