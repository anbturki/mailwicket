import { z } from "zod";
import { MESSAGE_LIMITS } from "../constants";

/** Names appear in paths, so they hold nothing a path would need escaped. */
export const nameSchema = z
  .string()
  .max(MESSAGE_LIMITS.nameLength)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/,
    "use letters, digits, dots, colons, hyphens and underscores",
  );

export const idSchema = z.uuid();
