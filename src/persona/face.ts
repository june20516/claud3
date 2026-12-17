import type { Intensity, MoodReading } from "./mood.js";
import type { Direction } from "./profile.js";

const CALM_FACE = "😐";
const FACES: Record<Direction, Record<Exclude<Intensity, "calm">, string>> = {
  hot: { normal: "😠", strong: "😤", extreme: "🤬" },
  cold: { normal: "😒", strong: "😞", extreme: "🫥" },
  elated: { normal: "🙂", strong: "😆", extreme: "🤪" },
  sunken: { normal: "😮‍💨", strong: "😩", extreme: "🫠" },
};

export function faceFor(reading: MoodReading): string {
  if (reading.direction === null || reading.intensity === "calm") {
    return CALM_FACE;
  }
  return FACES[reading.direction][reading.intensity];
}
