import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acrissAutomatic, acrissCategory, acrissFuel, listingName } from "./acriss";
import { toOfficeLocal } from "./local-time";

describe("acrissCategory", () => {
  it("maps City Rent codes to listing categories", () => {
    assert.equal(acrissCategory("MDMR"), "economy");
    assert.equal(acrissCategory("EDAR"), "economy");
    assert.equal(acrissCategory("CDMR"), "compact");
    assert.equal(acrissCategory("IDMR"), "midsize");
    assert.equal(acrissCategory("SDMR"), "midsize");
    assert.equal(acrissCategory("FFAR"), "suv");
    assert.equal(acrissCategory("GFAR"), "suv");
    assert.equal(acrissCategory("OVMR"), "van");
    assert.equal(acrissCategory("LDAR"), "luxury");
    assert.equal(acrissCategory("CKMD"), "cargo");
    assert.equal(acrissCategory("CDAE"), "electric");
  });

  it("reads fuel and transmission", () => {
    assert.equal(acrissFuel("CDMV"), "petrol");
    assert.equal(acrissFuel("SDAD"), "diesel");
    assert.equal(acrissFuel("MDMR"), null);
    assert.equal(acrissAutomatic("CDAR"), true);
    assert.equal(acrissAutomatic("CDMR"), false);
  });
});

describe("listingName", () => {
  it("title-cases and marks automatics", () => {
    assert.deepEqual(listingName("FORD FIESTA", "EDMR"), { make: "Ford", model: "Fiesta or similar" });
    assert.deepEqual(listingName("Ford Fiesta Automatic", "EDAR"), { make: "Ford", model: "Fiesta Automatic or similar" });
    assert.deepEqual(listingName("OPEL CORSA", "CDAV"), { make: "Opel", model: "Corsa Automatic or similar" });
    assert.deepEqual(listingName("AUDI Q5", "FFAR"), { make: "Audi", model: "Q5 Automatic or similar" });
  });

  it("keeps two-word makes together", () => {
    assert.deepEqual(listingName("RANGE ROVER", "GFAR"), { make: "Range Rover", model: "Range Rover Automatic or similar" });
    assert.deepEqual(listingName("LAND ROVER DEFENDER", "FFAD"), { make: "Land Rover", model: "Defender Automatic or similar" });
  });
});

describe("toOfficeLocal", () => {
  it("converts UTC to office wall time across DST", () => {
    assert.equal(toOfficeLocal(new Date("2027-02-15T09:00:00Z"), "Europe/Tirane"), "2027-02-15T10:00:00");
    assert.equal(toOfficeLocal(new Date("2027-07-15T08:30:00Z"), "Europe/Tirane"), "2027-07-15T10:30:00");
  });
});
