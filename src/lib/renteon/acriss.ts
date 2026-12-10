/** ACRISS (SIPP) car codes → CarRentDesk listing fields. https://www.acriss.org/car-codes/ */

export type ListingCategory = "economy" | "compact" | "midsize" | "suv" | "van" | "luxury" | "electric" | "cargo";
export type ListingFuel = "diesel" | "petrol" | "electric" | "hybrid" | "lpg";

export function acrissCategory(code: string): ListingCategory {
  const size = code.charAt(0).toUpperCase();
  const body = code.charAt(1).toUpperCase();
  const fuel = code.charAt(3).toUpperCase();
  if (body === "K") return "cargo";
  if (body === "V" || body === "M") return "van";
  if (body === "F" || body === "G") return "suv";
  if (fuel === "E" || fuel === "C") return "electric";
  if ("LWPUX".includes(size)) return "luxury";
  if ("MNEH".includes(size)) return "economy";
  if ("CD".includes(size)) return "compact";
  return "midsize";
}

export function acrissFuel(code: string): ListingFuel | null {
  switch (code.charAt(3).toUpperCase()) {
    case "D":
    case "Q":
      return "diesel";
    case "V":
    case "Z":
      return "petrol";
    case "E":
    case "C":
      return "electric";
    case "H":
    case "I":
      return "hybrid";
    case "L":
      return "lpg";
    default:
      return null;
  }
}

export function acrissAutomatic(code: string): boolean {
  return "ABD".includes(code.charAt(2).toUpperCase());
}

/**
 * "FORD FIESTA" + EDAR → { make: "Ford", model: "Fiesta Automatic or similar" }.
 * Renteon sends one representative model per category, often upper-case.
 */
export function listingName(modelName: string | null, code: string): { make: string; model: string } {
  const words = (modelName ?? "").trim().split(/\s+/).filter(Boolean).map(titleWord);
  const automatic = acrissAutomatic(code);
  if (words.length === 0) {
    return { make: "Car", model: `${acrissCategory(code)} ${automatic ? "automatic " : ""}or similar` };
  }
  const makeWords = TWO_WORD_MAKES.has(`${words[0]} ${words[1] ?? ""}`.toLowerCase()) ? 2 : 1;
  const make = words.slice(0, makeWords).join(" ");
  let model = words.slice(makeWords).join(" ") || make;
  if (automatic && !/automatic/i.test(model)) model = `${model} Automatic`;
  return { make, model: `${model} or similar` };
}

const TWO_WORD_MAKES = new Set(["range rover", "land rover", "alfa romeo", "aston martin", "mercedes benz"]);

const KEEP_UPPER = new Set(["VW", "BMW", "GTI", "TDI", "SUV", "GT", "Q3", "Q5", "Q7", "X1", "X3", "X5", "I10", "I20", "I30"]);

function titleWord(word: string): string {
  const upper = word.toUpperCase();
  return KEEP_UPPER.has(upper) ? upper : capitalize(word);
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}
