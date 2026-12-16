// Pokémon sprites, loaded at runtime from Pokémon Showdown's sprite server (none are kept in this repo).
// Showdown names files by its own ids: "rattata-alola", "rotom-wash", "darmanitan-galarzen", "charizard-megax".

import { species } from "./data/inclement.ts";

const BASE = "https://play.pokemonshowdown.com/sprites/gen5/";

const toId = (s: string) =>
  s
    .toLowerCase()
    .replace(/♀/g, "f")
    .replace(/♂/g, "m")
    .normalize("NFD")
    .replace(/[^a-z0-9]/g, "");

// Inclement's form names → Showdown's form ids, word by word (order: region first, then the rest).
const FORM_WORDS: Record<string, string> = { alolan: "alola", galarian: "galar", female: "f", male: "", mode: "", cloak: "", forme: "", form: "" };

function formId(form: string): string {
  const words = form.toLowerCase().split(/\s+/).map((w) => FORM_WORDS[w] ?? toId(w)).filter(Boolean);
  const region: string[] = words.filter((w) => w === "alola" || w === "galar");
  return [...region, ...words.filter((w) => !region.includes(w))].join("");
}

/** Sprite URLs to try in order: the form's own, then the base species'. */
export function spriteUrls(key: string): string[] {
  const sp = species[key];
  if (!sp) return [];
  const base = toId(sp.name);
  const form = sp.form ? formId(sp.form) : "";
  return form ? [`${BASE}${base}-${form}.png`, `${BASE}${base}.png`] : [`${BASE}${base}.png`];
}
