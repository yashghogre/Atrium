import { z } from "zod";

/** Every Card may carry one of these work states, or none. */
export const CARD_STATUSES = ["todo", "in progress", "blocked", "done"] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];

export const cardStatusSchema = z.enum(CARD_STATUSES);

/** Free-form tags: trimmed, non-empty, 80 characters or fewer, exact duplicates dropped. */
export const tagsSchema = z
  .array(z.string())
  .max(100)
  .superRefine((rawTags, ctx) => {
    rawTags.forEach((raw, index) => {
      const tag = raw.trim();
      if (tag.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: "Tags must be non-empty strings.",
        });
      } else if (tag.length > 80) {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: "Tags must be 80 characters or fewer.",
        });
      }
    });
  })
  .transform((rawTags) => {
    const tags: string[] = [];
    for (const raw of rawTags) {
      const tag = raw.trim();
      if (tag && !tags.includes(tag)) tags.push(tag);
    }
    return tags;
  });

/** Source link paths or document references: trimmed, non-empty, exact duplicates dropped. */
export const sourcePathsSchema = z
  .array(z.string())
  .max(50)
  .superRefine((rawPaths, ctx) => {
    rawPaths.forEach((raw, index) => {
      const value = raw.trim();
      if (value.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: "Source paths must be non-empty strings.",
        });
      } else if (value.length > 500) {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: "Source paths must be 500 characters or fewer.",
        });
      }
    });
  })
  .transform((rawPaths) => {
    const paths: string[] = [];
    for (const raw of rawPaths) {
      const value = raw.trim();
      if (value && !paths.includes(value)) paths.push(value);
    }
    return paths;
  });

/** The commit a source link was verified at; null clears it. */
export const verifiedCommitSchema = z
  .string()
  .max(200)
  .refine((value) => value.trim().length > 0, {
    message: "verified_commit must not be empty; use null to clear it.",
  })
  .transform((value) => value.trim());
